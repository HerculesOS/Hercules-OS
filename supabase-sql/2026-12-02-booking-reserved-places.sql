-- REVIEW / ISOLATED TEST ONLY. Run after the five pending Whiteleaf migrations.
begin;
alter table public.booking_delegates alter column delegate_id drop not null;
alter table public.booking_delegates add column if not exists client_id uuid;
alter table public.booking_delegates add column if not exists source_registration_id text;
alter table public.booking_delegates add column if not exists pending_email text;
alter table public.booking_delegates add constraint whiteleaf_place_client foreign key(organisation_id,client_id) references public.clients(organisation_id,id) deferrable initially deferred;
create unique index whiteleaf_place_source_registration on public.booking_delegates(organisation_id,source_registration_id) where source_registration_id is not null;

create or replace function public.whiteleaf_protect_secured_invoice_lines()
returns trigger language plpgsql security definer set search_path='' as $$
declare old_invoice_id uuid; new_invoice_id uuid; locked_invoice public.invoices;
begin
  if tg_op<>'INSERT' then old_invoice_id:=old.invoice_id; end if;
  if tg_op<>'DELETE' then new_invoice_id:=new.invoice_id; end if;
  if tg_op='UPDATE' and old.source_registration_id is not null and new.source_registration_id is distinct from old.source_registration_id then raise exception 'Original source registration ID cannot be changed'; end if;
  if new_invoice_id is not null and not exists(
    select 1 from public.invoices i join public.bookings b on b.id=new.booking_id
    left join public.delegates d on d.id=new.delegate_id
    where i.id=new_invoice_id and i.booking_id=new.booking_id and i.organisation_id=new.organisation_id
      and b.organisation_id=i.organisation_id and (new.delegate_id is null or d.organisation_id=i.organisation_id)
  ) then raise exception 'Invoice line must match the invoice booking and organisation'; end if;
  if tg_op='UPDATE' and
    row(new.invoice_id,new.unit_price,new.invoice_line_description,new.booking_id,new.organisation_id,new.client_id)
      is not distinct from row(old.invoice_id,old.unit_price,old.invoice_line_description,old.booking_id,old.organisation_id,old.client_id)
    and (new.delegate_id is not distinct from old.delegate_id or (old.delegate_id is null and new.delegate_id is not null)) then
    return new; -- Naming a reserved place leaves its secured invoice snapshot untouched.
  end if;
  for locked_invoice in select * from public.invoices where id in(old_invoice_id,new_invoice_id) order by id for update loop
    if locked_invoice.secured_at is not null or locked_invoice.status='paid' then raise exception 'Secured invoice lines cannot be changed'; end if;
  end loop;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
revoke all on function public.whiteleaf_protect_secured_invoice_lines() from public,anon,authenticated;

create or replace function public.reserve_booking_places(p_booking_id uuid,p_count integer,p_request_id uuid,
  p_client_id uuid default null,p_booker_name text default null,p_booker_email text default null,p_booker_phone text default null,p_unit_price numeric default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid; b public.bookings; c uuid; fingerprint text; cached public.migration_batches; result jsonb;
begin
  org:=public.whiteleaf_current_organisation_id();
  if auth.uid() is null or org is null then raise exception 'AUTHENTICATION_REQUIRED'; end if;
  if p_count is null or p_count<1 or p_count>500 or p_request_id is null then raise exception 'Choose between 1 and 500 places'; end if;
  if p_unit_price<0 or p_unit_price::text in('NaN','Infinity','-Infinity') then raise exception 'Invalid place price'; end if;
  if nullif(btrim(p_booker_email),'') is not null and p_booker_email !~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$' then raise exception 'Invalid booker email'; end if;
  select * into b from public.bookings where id=p_booking_id and organisation_id=org for update;
  if not found then raise exception 'BOOKING_NOT_AUTHORISED' using errcode='42501'; end if;
  if b.course_delivery_type<>'public' and b.client_id is null then raise exception 'Private bookings require a client'; end if;
  c:=coalesce(p_client_id,case when b.course_delivery_type<>'public' then b.client_id end);
  if b.course_delivery_type<>'public' and c is distinct from b.client_id then raise exception 'Private booking places must retain the booking client'; end if;
  if c is not null and not exists(select 1 from public.clients where id=c and organisation_id=org) then raise exception 'CLIENT_NOT_AUTHORISED'; end if;
  fingerprint:=md5(jsonb_build_array(p_booking_id,p_count,c,p_booker_name,p_booker_email,p_booker_phone,p_unit_price)::text);
  perform pg_advisory_xact_lock(hashtextextended(org::text||p_request_id::text,0));
  select * into cached from public.migration_batches where organisation_id=org and request_id=p_request_id;
  if found then
    if cached.kind<>'booking_places' or cached.request_fingerprint<>fingerprint then raise exception 'REQUEST_REUSED_DIFFERENT_PAYLOAD'; end if;
    return cached.result;
  end if;
  with places as (
    insert into public.booking_delegates(organisation_id,booking_id,delegate_id,client_id,booker_name,booker_email,booker_phone,unit_price)
    select org,b.id,null,c,nullif(btrim(p_booker_name),''),nullif(btrim(p_booker_email),''),nullif(btrim(p_booker_phone),''),p_unit_price from generate_series(1,p_count)
    returning id
  ) select jsonb_agg(id) into result from places;
  insert into public.migration_batches(organisation_id,request_id,kind,request_fingerprint,result) values(org,p_request_id,'booking_places',fingerprint,result);
  return result;
end $$;

create or replace function public.assign_booking_place(p_place_id uuid,p_delegate_id uuid default null,p_full_name text default null,p_email text default null,p_phone text default null)
returns public.booking_delegates language plpgsql security definer set search_path='' as $$
declare org uuid; place public.booking_delegates; person public.delegates; person_id uuid; matches integer;
begin
  org:=public.whiteleaf_current_organisation_id();
  if auth.uid() is null or org is null then raise exception 'AUTHENTICATION_REQUIRED'; end if;
  select * into place from public.booking_delegates where id=p_place_id and organisation_id=org for update;
  if not found then raise exception 'PLACE_NOT_AUTHORISED' using errcode='42501'; end if;
  if p_delegate_id is not null then
    select * into person from public.delegates where id=p_delegate_id and organisation_id=org;
    if not found then raise exception 'DELEGATE_NOT_AUTHORISED'; end if;
    if nullif(btrim(person.full_name),'') is null or regexp_replace(lower(btrim(person.full_name)),'[[:space:]]+',' ','g')='unnamed delegate' then raise exception 'Choose a delegate with their actual name'; end if;
    person_id:=person.id;
  else
    if nullif(btrim(p_full_name),'') is null or regexp_replace(lower(btrim(p_full_name)),'[[:space:]]+',' ','g')='unnamed delegate' then raise exception 'Enter the actual delegate name'; end if;
    if nullif(btrim(p_email),'') is not null and p_email !~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$' then raise exception 'Invalid delegate email'; end if;
    perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(org,place.client_id,lower(btrim(p_full_name)),lower(coalesce(p_email,'')),coalesce(p_phone,''))::text,0));
    select count(*),min(id::text)::uuid into matches,person_id from public.delegates
      where organisation_id=org and lower(btrim(full_name))=lower(btrim(p_full_name)) and client_id is not distinct from place.client_id
      and lower(coalesce(email,''))=lower(coalesce(nullif(btrim(p_email),''),'')) and coalesce(phone,'')=coalesce(nullif(btrim(p_phone),''),'');
    if matches>1 then raise exception 'Choose the correct existing delegate'; end if;
    if matches=1 and place.delegate_id is null then raise exception 'A matching delegate already exists; select the correct existing delegate explicitly'; end if;
    if person_id is null then
      if place.delegate_id is not null then raise exception 'Place already named; refresh before editing'; end if;
      insert into public.delegates(organisation_id,client_id,full_name,email,phone)
        values(org,place.client_id,btrim(p_full_name),nullif(btrim(p_email),''),nullif(btrim(p_phone),'')) returning id into person_id;
    end if;
  end if;
  if place.delegate_id is not null then
    if place.delegate_id=person_id then return place; end if;
    raise exception 'Place already named; refresh before editing';
  end if;
  if exists(select 1 from public.booking_delegates where booking_id=place.booking_id and delegate_id=person_id) then raise exception 'Delegate already has a place on this booking'; end if;
  update public.booking_delegates set delegate_id=person_id,pending_email=null where id=place.id and organisation_id=org returning * into place;
  return place;
end $$;
revoke all on function public.reserve_booking_places(uuid,integer,uuid,uuid,text,text,text,numeric) from public,anon,authenticated;
revoke all on function public.assign_booking_place(uuid,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.reserve_booking_places(uuid,integer,uuid,uuid,text,text,text,numeric) to authenticated;
grant execute on function public.assign_booking_place(uuid,uuid,text,text,text) to authenticated;

create function public.whiteleaf_require_named_certificate() returns trigger language plpgsql set search_path='' as $$
begin
  if new.booking_id is not null and new.delegate_id is null then raise exception 'A certificate requires a named delegate'; end if;
  return new;
end $$;
revoke all on function public.whiteleaf_require_named_certificate() from public,anon,authenticated;
create trigger whiteleaf_require_named_certificate before insert or update of delegate_id,booking_id on public.certificates for each row execute function public.whiteleaf_require_named_certificate();
create function public.whiteleaf_no_placeholder_contact() returns trigger language plpgsql set search_path='' as $$
begin
  if regexp_replace(lower(btrim(new.full_name)),'[[:space:]]+',' ','g')='unnamed delegate' then
    raise exception 'Use a reserved booking place instead of an Unnamed Delegate contact';
  end if;
  return new;
end $$;
revoke all on function public.whiteleaf_no_placeholder_contact() from public,anon,authenticated;
create trigger whiteleaf_no_placeholder_contact before insert or update of full_name on public.delegates for each row execute function public.whiteleaf_no_placeholder_contact();
notify pgrst,'reload schema';
commit;
