-- REVIEW / ISOLATED TEST ONLY. Never execute automatically against production.
-- Requires BOTH Phase 1 migrations and existing booking sessions/pricing schema.
begin;
alter table public.bookings add column if not exists course_template_id uuid;
do $$ begin
  if (select atttypid <> 'uuid'::regtype from pg_attribute where attrelid = 'public.bookings'::regclass
      and attname = 'course_template_id' and not attisdropped) then
    raise exception 'bookings.course_template_id is not UUID; review its live type and values before any conversion';
  end if;
end $$;
alter table public.bookings add column if not exists billing_review_required boolean not null default false;
alter table public.bookings alter column price drop not null;
-- The application course price is default_price; there need not be a price column.
alter table public.course_templates alter column default_price drop not null;
alter table public.booking_delegates alter column unit_price drop not null;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.bookings'::regclass and conname = 'whiteleaf_booking_course_template') then
    alter table public.bookings add constraint whiteleaf_booking_course_template
      foreign key (organisation_id, course_template_id) references public.course_templates(organisation_id,id)
      deferrable initially deferred;
  end if;
end $$;

create table if not exists public.historical_invoices (
  id uuid primary key default gen_random_uuid(), organisation_id uuid not null references public.organisations(id),
  source_id text not null, source_number text not null, invoice_date date,
  tax_point_date date, date_finalised timestamp without time zone,
  source_date_basis text not null default 'invoice_date' check (source_date_basis in ('invoice_date','tax_point')),
  reference_date date generated always as (coalesce(invoice_date,tax_point_date)) stored,
  client_id uuid, client_name text, source_account_id text, source_status text, payment_status text not null default 'unknown' check (payment_status = 'unknown'),
  gross_total numeric, net_total numeric, tax_total numeric, po_number text, billing_contact text, billing_email text,
  created_at timestamptz not null default now(),
  unique (organisation_id,id), unique (organisation_id,source_id), unique (organisation_id,source_number),
  foreign key (organisation_id,client_id) references public.clients(organisation_id,id)
);
-- Compatible when the earlier pending table definition was rehearsed locally.
alter table public.historical_invoices alter column invoice_date drop not null;
alter table public.historical_invoices add column if not exists tax_point_date date;
alter table public.historical_invoices add column if not exists date_finalised timestamp without time zone;
alter table public.historical_invoices add column if not exists source_date_basis text not null default 'invoice_date' check (source_date_basis in ('invoice_date','tax_point'));
alter table public.historical_invoices add column if not exists reference_date date generated always as (coalesce(invoice_date,tax_point_date)) stored;
create table if not exists public.migration_records (
  id uuid primary key default gen_random_uuid(), organisation_id uuid not null references public.organisations(id),
  source_system text not null default 'administrate' check (source_system = 'administrate'),
  kind text not null check (kind in ('clients','delegates','trainers','courses','bookings','registrations','historical_invoices')),
  source_key text not null check (length(source_key) between 1 and 512), source_aliases text[] not null default '{}', destination_id uuid not null,
  source_fingerprint text not null, payload_hash text not null, created_at timestamptz not null default now(),
  unique (organisation_id,source_system,kind,source_key)
);
alter table public.migration_records add column if not exists source_aliases text[] not null default '{}';
create table if not exists public.migration_batches (
  id uuid primary key default gen_random_uuid(), organisation_id uuid not null references public.organisations(id),
  request_id uuid not null, kind text not null, request_fingerprint text not null, result jsonb not null,
  created_at timestamptz not null default now(), unique(organisation_id,request_id)
);
do $$ declare name text; begin
  foreach name in array array['historical_invoices','migration_records','migration_batches'] loop
    execute format('alter table public.%I enable row level security', name);
    execute format('revoke all on public.%I from public, anon, authenticated', name);
    execute format('grant select on public.%I to authenticated', name);
    execute format('create policy whiteleaf_migration_read on public.%I for select to authenticated using (organisation_id = (select public.whiteleaf_current_organisation_id()))', name);
  end loop;
end $$;

-- Resolve ONLY a source mapping whose destination is still in the caller's org.
create or replace function public.whiteleaf_migration_destination(p_org uuid, p_kind text, p_key text)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare result uuid; table_name text; valid boolean; matches integer;
begin
  table_name := case p_kind when 'courses' then 'course_templates' when 'registrations' then 'booking_delegates'
    when 'clients' then 'clients' when 'delegates' then 'delegates' when 'trainers' then 'trainers'
    when 'bookings' then 'bookings' when 'historical_invoices' then 'historical_invoices' end;
  if table_name is null then raise exception 'INVALID_SOURCE_KIND'; end if;
  select count(*),min(destination_id::text)::uuid into matches,result from public.migration_records
    where organisation_id=p_org and source_system='administrate' and kind=p_kind and (source_key=p_key or p_key=any(source_aliases));
  if matches>1 then raise exception 'AMBIGUOUS_SOURCE_MAPPING'; end if;
  if result is not null then
    execute format('select exists(select 1 from public.%I where id=$1 and organisation_id=$2)',table_name) into valid using result,p_org;
    if not valid then raise exception 'DESTINATION_MISSING_OR_WRONG_ORGANISATION'; end if;
  end if;
  return result;
end $$;
revoke all on function public.whiteleaf_migration_destination(uuid,text,text) from public,anon,authenticated;

create or replace function public.whiteleaf_import_batch(p_kind text,p_rows jsonb,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  org uuid; item jsonb; d jsonb; prior public.migration_records; destination uuid; client uuid; trainer uuid; course uuid;
  booking uuid; delegate uuid; current_hash text; outcomes jsonb := '[]'; outcome text; existing_count integer;
  day jsonb; order_number integer; message text; old_result jsonb; days_created integer; aliases text[];
begin
  if auth.uid() is null then raise exception 'AUTHENTICATION_REQUIRED' using errcode='42501'; end if;
  select organisation_id into org from public.profiles where id=auth.uid();
  if org is null then raise exception 'WORKSPACE_REQUIRED' using errcode='42501'; end if;
  if p_kind is null or p_kind not in ('clients','delegates','trainers','courses','bookings','registrations','historical_invoices')
    or jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) > 250 or p_request_id is null then
    raise exception 'INVALID_BATCH';
  end if;
  -- Serialise imports and invoice number reservations for this organisation.
  perform pg_advisory_xact_lock(hashtextextended(org::text || ':administrate-import',0));
  select result into old_result from public.migration_batches where organisation_id=org and request_id=p_request_id;
  if found then
    if not exists(select 1 from public.migration_batches where organisation_id=org and request_id=p_request_id and request_fingerprint=md5(p_kind || p_rows::text)) then raise exception 'BATCH_REQUEST_REUSED_DIFFERENT_PAYLOAD'; end if;
    return old_result;
  end if;
  for item in select * from jsonb_array_elements(p_rows) loop
    begin
      destination := null; client := null; trainer := null; course := null; booking := null; delegate := null; days_created := 0; outcome := 'created';
      d := item->'data'; current_hash := md5(d::text);
      if item ? 'aliases' and (jsonb_typeof(item->'aliases') is distinct from 'array' or jsonb_array_length(item->'aliases')>4) then raise exception 'INVALID_SOURCE_ALIASES'; end if;
      select coalesce(array_agg(distinct alias),'{}'::text[]) into aliases from jsonb_array_elements_text(coalesce(item->'aliases','[]'::jsonb)) alias;
      if exists(select 1 from unnest(aliases) alias where nullif(btrim(alias),'') is null or length(alias)>512) then raise exception 'INVALID_SOURCE_ALIASES'; end if;
      if nullif(btrim(item->>'key'),'') is null or length(item->>'key') > 512 or
        coalesce(item->>'fingerprint','') !~ '^[a-f0-9]{64}$' or jsonb_typeof(d) is distinct from 'object' then raise exception 'INVALID_SOURCE_ROW'; end if;
      select count(*) into existing_count from public.migration_records where organisation_id=org and source_system='administrate' and kind=p_kind and (source_key=item->>'key' or source_aliases && aliases or source_key=any(aliases) or item->>'key'=any(source_aliases));
      if existing_count>1 then raise exception 'CONFLICTING_SOURCE_IDENTITIES'; end if;
      select * into prior from public.migration_records where organisation_id=org and source_system='administrate' and kind=p_kind and (source_key=item->>'key' or source_aliases && aliases or source_key=any(aliases) or item->>'key'=any(source_aliases));
      if found then
        if prior.payload_hash <> current_hash then raise exception 'SOURCE_CHANGED_REVIEW'; end if;
        destination := public.whiteleaf_migration_destination(org,p_kind,prior.source_key); outcome := 'already_imported';
        update public.migration_records set source_aliases=array(select distinct alias from unnest(prior.source_aliases || aliases || array[item->>'key']) alias) where id=prior.id;
      else
        if nullif(d->>'client_key','') is not null then
          client := public.whiteleaf_migration_destination(org,'clients',d->>'client_key');
          if client is null then raise exception 'CLIENT_DEPENDENCY_NOT_IMPORTED'; end if;
        end if;
        if p_kind='clients' then
          if nullif(btrim(d->>'company'),'') is null then raise exception 'CLIENT_NAME_REQUIRED'; end if;
          select count(*),min(id::text)::uuid into existing_count,destination from public.clients
            where organisation_id=org and lower(btrim(coalesce(company,name)))=lower(btrim(d->>'company'))
              and coalesce(btrim(email),'')=coalesce(btrim(d->>'email'),'') and coalesce(btrim(address),'')=coalesce(btrim(d->>'address'),'')
              and coalesce(btrim(phone),'')=coalesce(btrim(d->>'phone'),'')
              and not exists(select 1 from public.migration_records m where m.organisation_id=org and m.kind='clients' and m.destination_id=clients.id);
          if existing_count > 1 then raise exception 'EXISTING_CLIENT_AMBIGUOUS'; end if;
          if destination is null then
            insert into public.clients(organisation_id,user_id,company,name,email,phone,address,notes)
              values(org,auth.uid(),d->>'company',coalesce(nullif(btrim(d->>'name'),''),d->>'company'),nullif(d->>'email',''),d->>'phone',d->>'address',d->>'notes') returning id into destination;
          else outcome := 'matched'; end if;
        elsif p_kind='delegates' then
          if nullif(btrim(d->>'full_name'),'') is null then raise exception 'DELEGATE_NAME_REQUIRED'; end if;
          select count(*),min(id::text)::uuid into existing_count,destination from public.delegates
            where organisation_id=org and lower(btrim(full_name))=lower(btrim(d->>'full_name')) and client_id is not distinct from client
              and lower(btrim(coalesce(email,'')))=lower(btrim(coalesce(d->>'email',''))) and coalesce(btrim(phone),'')=coalesce(btrim(d->>'phone'),'')
              and not exists(select 1 from public.migration_records m where m.organisation_id=org and m.kind='delegates' and m.destination_id=delegates.id);
          if existing_count > 1 then raise exception 'EXISTING_DELEGATE_AMBIGUOUS'; end if;
          if destination is null then
            insert into public.delegates(organisation_id,client_id,full_name,email,phone,notes)
              values(org,client,d->>'full_name',nullif(d->>'email',''),d->>'phone',d->>'notes') returning id into destination;
          else outcome := 'matched'; end if;
        elsif p_kind='trainers' then
          if nullif(btrim(d->>'name'),'') is null then raise exception 'TRAINER_NAME_REQUIRED'; end if;
          select count(*),min(id::text)::uuid into existing_count,destination from public.trainers where organisation_id=org and lower(btrim(name))=lower(btrim(d->>'name'))
            and not exists(select 1 from public.migration_records m where m.organisation_id=org and m.kind='trainers' and m.destination_id=trainers.id);
          if existing_count > 1 then raise exception 'EXISTING_TRAINER_AMBIGUOUS'; end if;
          if destination is null then insert into public.trainers(organisation_id,user_id,name,email,phone,notes,source_status,catalogue_status)
            values(org,auth.uid(),d->>'name',nullif(d->>'email',''),d->>'phone',d->>'notes',d->>'source_status',coalesce(d->>'catalogue_status','unknown')) returning id into destination;
          elsif d ? 'catalogue_status' then raise exception 'EXISTING_TRAINER_REQUIRES_REVIEW';
          else outcome := 'matched'; end if;
        elsif p_kind='courses' then
          if nullif(btrim(d->>'name'),'') is null then raise exception 'COURSE_NAME_REQUIRED'; end if;
          select count(*),min(id::text)::uuid into existing_count,destination from public.course_templates where organisation_id=org and name=d->>'name' and coalesce(code,'')=coalesce(d->>'code','')
            and not exists(select 1 from public.migration_records m where m.organisation_id=org and m.kind='courses' and m.destination_id=course_templates.id);
          if existing_count > 1 then raise exception 'EXISTING_COURSE_AMBIGUOUS'; end if;
          if (d->>'certificate_validity_years')::integer not between 1 and 20 or (d->>'capacity')::integer<0 or (d->>'default_price')::numeric<0 or d->>'default_price' in('NaN','Infinity','-Infinity') then raise exception 'INVALID_COURSE_DEFAULT'; end if;
          if destination is null then insert into public.course_templates(organisation_id,name,code,duration_days,default_price,default_start_time,default_end_time,certificate_validity_years,timezone,capacity,source_status,catalogue_status,notes,certificate_text_1,certificate_text_2)
            values(org,d->>'name',d->>'code',greatest(1,(d->>'duration_days')::integer),(d->>'default_price')::numeric,
              nullif(d->>'default_start_time','')::time,nullif(d->>'default_end_time','')::time,(d->>'certificate_validity_years')::integer,
              coalesce(d->>'timezone','Europe/London'),(d->>'capacity')::integer,d->>'source_status',coalesce(d->>'catalogue_status','unknown'),d->>'notes',d->>'certificate_text_1',d->>'certificate_text_2') returning id into destination;
          elsif d ? 'catalogue_status' then raise exception 'EXISTING_COURSE_REQUIRES_REVIEW';
          else outcome := 'matched'; end if;
        elsif p_kind='bookings' then
          if d->>'course_delivery_type' not in ('private','public') or nullif(btrim(d->>'course_name'),'') is null then raise exception 'INVALID_BOOKING'; end if;
          if d->>'course_delivery_type'='private' and client is null then raise exception 'PRIVATE_CLIENT_REQUIRED'; end if;
          if jsonb_typeof(d->'sessions') is distinct from 'array' or jsonb_array_length(d->'sessions') not between 1 and 366 then raise exception 'COURSE_DAYS_REQUIRED'; end if;
          if exists(select 1 from jsonb_array_elements(d->'sessions') s where nullif(s->>'session_date','') is null or nullif(s->>'start_time','') is null or nullif(s->>'end_time','') is null) then raise exception 'INVALID_SESSION_DATE_OR_TIME'; end if;
          select jsonb_set(d,'{sessions}',jsonb_agg(s order by s->>'session_date',s->>'start_time')) into d from jsonb_array_elements(d->'sessions') s;
          if exists(select 1 from public.bookings where organisation_id=org and course_name=d->>'course_name' and date=(d->'sessions'->0->>'session_date')::date and client_id is not distinct from client and coalesce(location,'')=coalesce(d->>'location','')) then raise exception 'EXISTING_BOOKING_REQUIRES_REVIEW'; end if;
          if nullif(d->>'trainer_key','') is not null then trainer:=public.whiteleaf_migration_destination(org,'trainers',d->>'trainer_key'); end if;
          course:=public.whiteleaf_migration_destination(org,'courses',d->>'course_key');
          if course is null or (nullif(d->>'trainer_key','') is not null and trainer is null) then raise exception 'BOOKING_DEPENDENCY_NOT_IMPORTED'; end if;
          insert into public.bookings(organisation_id,user_id,course_name,course_delivery_type,client_id,client_name,trainer_id,course_template_id,date,end_date,start_time,end_time,location,price,notes,status,billing_review_required)
            values(org,auth.uid(),d->>'course_name',d->>'course_delivery_type',client,d->>'client_name',trainer,course,
              (d->'sessions'->0->>'session_date')::date,(d->'sessions'->(jsonb_array_length(d->'sessions')-1)->>'session_date')::date,
              (d->'sessions'->0->>'start_time')::time,(d->'sessions'->(jsonb_array_length(d->'sessions')-1)->>'end_time')::time,
              d->>'location',null,d->>'notes',case when d->>'status'='cancelled' then 'cancelled' else 'scheduled' end,true) returning id into destination;
          order_number:=0;
          for day in select * from jsonb_array_elements(d->'sessions') order by value->>'session_date',value->>'start_time' loop
            order_number:=order_number+1;
            if (day->>'start_time')::time >= (day->>'end_time')::time then raise exception 'INVALID_SESSION_TIME'; end if;
            insert into public.booking_sessions(organisation_id,booking_id,session_date,start_time,end_time,sort_order)
              values(org,destination,(day->>'session_date')::date,(day->>'start_time')::time,(day->>'end_time')::time,order_number);
          end loop;
          days_created:=order_number;
        elsif p_kind='registrations' then
          booking:=public.whiteleaf_migration_destination(org,'bookings',d->>'booking_key');
          delegate:=public.whiteleaf_migration_destination(org,'delegates',d->>'delegate_key');
          if booking is null or (delegate is null and coalesce((d->>'is_unnamed')::boolean,false) is not true) then raise exception 'REGISTRATION_DEPENDENCY_NOT_IMPORTED'; end if;
          if not exists(select 1 from public.migration_records where organisation_id=org and kind='bookings' and (source_key=d->>'booking_key' or source_aliases @> array[d->>'booking_key']) and source_fingerprint=d->>'booking_fingerprint') then raise exception 'BOOKING_SOURCE_CHANGED_REVIEW'; end if;
          select count(*),min(id::text)::uuid into existing_count,destination from public.booking_delegates where organisation_id=org and booking_id=booking and delegate_id=delegate and delegate is not null;
          if existing_count > 1 then raise exception 'EXISTING_REGISTRATION_AMBIGUOUS'; end if;
          if (d->>'unit_price')::numeric<0 or d->>'unit_price' in('NaN','Infinity','-Infinity') then raise exception 'INVALID_REGISTRATION_PRICE'; end if;
          if destination is null then insert into public.booking_delegates(organisation_id,booking_id,delegate_id,client_id,source_registration_id,pending_email,booker_name,booker_email,booker_phone,attendance_status,result_status,unit_price)
            values(org,booking,delegate,client,case when delegate is null then d->>'source_registration_id' else null end,d->>'pending_email',d->>'booker_name',d->>'booker_email',d->>'booker_phone','not_marked','not_assessed',(d->>'unit_price')::numeric) returning id into destination;
          else outcome:='matched'; end if;
        elsif p_kind='historical_invoices' then
          if nullif(d->>'source_id','') is null or nullif(d->>'source_number','') is null then raise exception 'INVOICE_SOURCE_REQUIRED'; end if;
          if coalesce(nullif(d->>'invoice_date',''),nullif(d->>'tax_point_date','')) is null then raise exception 'INVOICE_REFERENCE_DATE_REQUIRED'; end if;
          if (coalesce(d->>'source_date_basis','invoice_date')='invoice_date' and nullif(d->>'invoice_date','') is null)
            or (d->>'source_date_basis'='tax_point' and nullif(d->>'tax_point_date','') is null) then raise exception 'INVOICE_DATE_BASIS_MISMATCH'; end if;
          insert into public.historical_invoices(organisation_id,source_id,source_number,invoice_date,tax_point_date,date_finalised,source_date_basis,client_id,client_name,source_account_id,source_status,gross_total,net_total,tax_total,po_number,billing_contact,billing_email)
            values(org,d->>'source_id',d->>'source_number',nullif(d->>'invoice_date','')::date,nullif(d->>'tax_point_date','')::date,nullif(d->>'date_finalised','')::timestamp,coalesce(d->>'source_date_basis','invoice_date'),client,d->>'client_name',d->>'source_account_id',d->>'source_status',
              (d->>'gross_total')::numeric,(d->>'net_total')::numeric,(d->>'tax_total')::numeric,d->>'po_number',d->>'billing_contact',d->>'billing_email') returning id into destination;
        end if;
        insert into public.migration_records(organisation_id,kind,source_key,source_aliases,destination_id,source_fingerprint,payload_hash)
          values(org,p_kind,item->>'key',aliases,destination,item->>'fingerprint',current_hash);
      end if;
      outcomes:=outcomes || jsonb_build_array(jsonb_build_object('key',item->>'key','row',item->'row','status',outcome,'destination_id',destination,'sessions_created',days_created));
    exception when others then
      -- The row's subtransaction rolls back parent/session writes too. Never
      -- remove any record created by a previous successful row/batch.
      message:=case when sqlerrm ~ '^[A-Z_]+$' then sqlerrm else 'DATABASE_VALIDATION_FAILED' end;
      outcomes:=outcomes || jsonb_build_array(jsonb_build_object('key',item->>'key','row',item->'row','status','error','code',message,'sqlstate',sqlstate));
    end;
  end loop;
  insert into public.migration_batches(organisation_id,request_id,kind,request_fingerprint,result) values(org,p_request_id,p_kind,md5(p_kind || p_rows::text),outcomes);
  return outcomes;
end $$;
revoke all on function public.whiteleaf_import_batch(text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.whiteleaf_import_batch(text,jsonb,uuid) to authenticated;

-- Historical references never enter live invoice totals, overdue or send flows.
-- Reserve their original numbers against future live invoices, in both directions.
create or replace function public.whiteleaf_invoice_number_reservation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.organisation_id::text || ':invoice-number',0));
  if tg_table_name='invoices' then
    if exists(select 1 from public.historical_invoices where organisation_id=new.organisation_id and source_number=new.invoice_number) then
      raise exception 'Invoice number reserved by historical invoice' using errcode='23505'; end if;
  else
    if exists(select 1 from public.invoices where organisation_id=new.organisation_id and invoice_number=new.source_number) then
      raise exception 'Historical number already used by a live invoice; reconcile first' using errcode='23505'; end if;
  end if;
  return new;
end $$;
revoke all on function public.whiteleaf_invoice_number_reservation() from public,anon,authenticated;
create trigger whiteleaf_invoice_number_reservation before insert or update of invoice_number,organisation_id on public.invoices
  for each row execute function public.whiteleaf_invoice_number_reservation();
create trigger whiteleaf_historical_number_reservation before insert or update of source_number,organisation_id on public.historical_invoices
  for each row execute function public.whiteleaf_invoice_number_reservation();
create index if not exists historical_invoices_org_reference_date on public.historical_invoices(organisation_id,reference_date desc,id);
create or replace function public.whiteleaf_next_invoice_number()
returns text language plpgsql security invoker set search_path='' as $$
declare org uuid; highest bigint;
begin
  org:=public.whiteleaf_current_organisation_id();
  if org is null then raise exception 'AUTHENTICATION_REQUIRED' using errcode='42501'; end if;
  select coalesce(max(regexp_replace(number,'^INV-','')::bigint),0) into highest from (
    select invoice_number number from public.invoices where organisation_id=org
    union all select source_number from public.historical_invoices where organisation_id=org
  ) numbers where number ~ '^(INV-)?[0-9]{1,14}$';
  return 'INV-' || case when highest+1 < 10000 then lpad((highest+1)::text,4,'0') else (highest+1)::text end;
end $$;
revoke all on function public.whiteleaf_next_invoice_number() from public,anon,authenticated;
grant execute on function public.whiteleaf_next_invoice_number() to authenticated;
create index if not exists booking_delegates_org_booking on public.booking_delegates(organisation_id,booking_id,delegate_id);
notify pgrst,'reload schema';
commit;
