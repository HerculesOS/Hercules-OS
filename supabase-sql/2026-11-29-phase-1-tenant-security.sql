-- Whiteleaf Phase 1 companion. REVIEW ONLY; do not execute automatically.
-- Run AFTER 2026-11-29-phase-1-email-security.sql, in a maintenance window.
-- Run the companion tenant audit BEFORE and AFTER. Keep Vercel cron disabled.
-- No customer rows are deleted, moved or automatically assigned to an org.
-- RLS policies on ALL 15 known application tables are deliberately replaced.
-- Unexpected signup triggers, unresolved legacy rows or bad links abort ALL work.
begin;
set local lock_timeout = '10s';
lock table auth.users in share row exclusive mode;

create temporary table wl_tenant_tables (name text primary key) on commit drop;
insert into wl_tenant_tables values
  ('profiles'), ('organisations'), ('clients'), ('delegates'), ('bookings'),
  ('booking_sessions'), ('booking_delegates'), ('invoices'), ('certificates'),
  ('trainers'), ('course_templates'), ('certificate_templates'),
  ('email_templates'), ('joining_instruction_templates'), ('training_requests');

do $$
declare
  item record;
  bad_count bigint;
  other_triggers text;
begin
  if not exists (select 1 from pg_attribute where attrelid = to_regclass('public.organisations')
    and attname = 'automatic_emails_enabled' and not attisdropped) then
    raise exception 'Run the reviewed Phase 1 email-security migration first';
  end if;
  if to_regclass('public.email_deliveries') is null then
    raise exception 'Phase 1 server-only email delivery ledger is missing';
  end if;
  if exists (select 1 from public.organisations where automatic_emails_enabled) then
    raise exception 'Automatic emails must remain disabled for ALL organisations';
  end if;
  for item in select name from wl_tenant_tables order by name loop
    if not exists (select 1 from pg_class where oid = to_regclass('public.' || item.name)
      and relkind in ('r','p')) then
      raise exception 'Missing required application table: %', item.name;
    end if;
    execute format('lock table public.%I in share row exclusive mode', item.name);
    if item.name <> 'organisations' then
      if not exists (select 1 from pg_attribute where attrelid = to_regclass('public.' || item.name)
        and attname = 'organisation_id' and atttypid = 'uuid'::regtype and not attisdropped) then
        raise exception 'Missing/invalid %.organisation_id', item.name;
      end if;
      execute format('select count(*) from public.%I x left join public.organisations o
        on o.id = x.organisation_id where x.organisation_id is null or o.id is null', item.name)
        into bad_count;
      if bad_count > 0 then
        raise exception '% has % unscoped/orphan rows. Review legacy ownership explicitly; no automatic reassignment.', item.name, bad_count;
      end if;
    end if;
  end loop;
  if exists (select 1 from auth.users u left join public.profiles p on p.id = u.id
    where p.id is null) then
    raise exception 'Existing auth users lack profiles. Provision/review these accounts before tightening registration; no implicit new workspace is assigned.';
  end if;
  if exists (select 1 from public.profiles p left join auth.users u on u.id = p.id where u.id is null) then
    raise exception 'Profiles without auth users require review before tenant policies change';
  end if;
  if exists (
    select 1 from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    where c.relnamespace = 'public'::regnamespace and a.attnum > 0 and not a.attisdropped
      and a.attnotnull and not a.atthasdef and a.attidentity = '' and a.attgenerated = ''
      and ((c.relname = 'organisations' and a.attname not in ('id','name','automatic_emails_enabled'))
        or (c.relname = 'profiles' and a.attname not in ('id','organisation_id','full_name','role'))
        or (c.relname = 'trainers' and a.attname not in ('organisation_id','user_id','name','email','notes')))
  ) then
    raise exception 'Signup target tables have additional required columns without defaults; review the tenant audit before adding the signup trigger';
  end if;
  select string_agg(tgname, ', ') into other_triggers from pg_trigger
  where tgrelid = 'auth.users'::regclass and not tgisinternal and tgenabled <> 'D'
    and (tgtype::integer & 4) = 4 and tgname <> 'whiteleaf_account_on_signup';
  if other_triggers is not null then
    raise exception 'Review existing auth.users INSERT triggers before adding atomic signup: %', other_triggers;
  end if;
  for item in select unnest(array['verify_certificate','get_public_organisation_by_slug']) name loop
    if not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = item.name and p.pronargs = 1
        and p.prosecdef
        and has_function_privilege('anon', p.oid, 'EXECUTE')
        and has_function_privilege('authenticated', p.oid, 'EXECUTE')
    ) then
      raise exception 'Review public RPC %: a narrow SECURITY DEFINER implementation with anon/authenticated EXECUTE is required before table access is tightened', item.name;
    end if;
  end loop;
end;
$$;

-- Walk ALL reachable parent roles, including NOINHERIT roles usable via SET ROLE.
-- Do not change the role graph or weaken privileged service roles to fix an
-- unsafe membership; abort and have an administrator review it instead.
create temporary table wl_ordinary_role_tree on commit drop as
with recursive reachable(role_oid) as (
  select oid from pg_roles where rolname in ('anon','authenticated')
  union
  select m.roleid from pg_auth_members m join reachable r on m.member = r.role_oid
)
select distinct p.oid role_oid, p.rolname from reachable r join pg_roles p on p.oid = r.role_oid;

do $$
declare
  item record;
  role_item record;
begin
  if exists (select 1 from wl_ordinary_role_tree rt join pg_roles r on r.oid = rt.role_oid
    where r.rolsuper or r.rolbypassrls
      or r.rolname in ('postgres','supabase_admin','supabase_auth_admin','service_role')) then
    raise exception 'An ordinary role can assume a privileged role. Review pg_auth_members before proceeding';
  end if;
  for item in select name from wl_tenant_tables union all select 'email_deliveries' loop
    if exists (select 1 from pg_class c join wl_ordinary_role_tree r on r.role_oid = c.relowner
      where c.oid = to_regclass('public.' || item.name)) then
      raise exception 'Ordinary role owns %. Ownership must be reviewed before privilege revocation', item.name;
    end if;
    execute format('revoke truncate, trigger on table public.%I from public cascade', item.name);
    for role_item in select rolname from wl_ordinary_role_tree loop
      execute format('revoke truncate, trigger on table public.%I from %I cascade', item.name, role_item.rolname);
    end loop;
  end loop;
end;
$$;

-- Trusted membership lookup avoids policy recursion. No caller-supplied org ID.
create or replace function public.whiteleaf_current_organisation_id()
returns uuid language sql stable security definer set search_path = ''
as $$ select p.organisation_id from public.profiles p where p.id = auth.uid() $$;
revoke all on function public.whiteleaf_current_organisation_id() from public, anon, authenticated;
grant execute on function public.whiteleaf_current_organisation_id() to authenticated;

-- SECURITY INVOKER is intentional: direct browser writes run as authenticated,
-- while the trusted signup function runs as its administrative owner.
create or replace function public.whiteleaf_protect_profile_membership()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if current_user in ('postgres','supabase_admin','supabase_auth_admin','service_role') then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op <> 'UPDATE' then
    raise exception 'Profile creation/deletion requires the trusted account workflow' using errcode = '42501';
  end if;
  if auth.uid() is null or old.id <> auth.uid() then
    raise exception 'Profile is not authorised' using errcode = '42501';
  end if;
  if (to_jsonb(new) - array['full_name','updated_at']) is distinct from
     (to_jsonb(old) - array['full_name','updated_at']) then
    raise exception 'Profile identity, organisation and privileges cannot be self-assigned' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.whiteleaf_protect_profile_membership() from public, anon, authenticated;
drop trigger if exists whiteleaf_protect_profile_membership on public.profiles;
create trigger whiteleaf_protect_profile_membership before insert or update or delete
  on public.profiles for each row execute function public.whiteleaf_protect_profile_membership();

-- Signup is one transaction with auth.users: org + profile + owner trainer.
-- Never read raw_user_meta_data for organisation, role or ownership.
create or replace function public.whiteleaf_account_on_signup()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  new_organisation_id uuid := gen_random_uuid();
begin
  insert into public.organisations (id, name, public_request_slug, automatic_emails_enabled)
  values (new_organisation_id, 'My Training Company', 'training-' || replace(new_organisation_id::text, '-', ''), false);
  insert into public.profiles (id, organisation_id, full_name, role)
  values (new.id, new_organisation_id, coalesce(new.email, 'Account owner'), 'owner');
  insert into public.trainers (organisation_id, user_id, name, email, notes)
  values (new_organisation_id, new.id, coalesce(new.email, 'Account owner'), new.email, 'Account owner');
  insert into public.joining_instruction_templates
    (organisation_id, user_id, name, subject, body, is_default)
  values (new_organisation_id, new.id, 'Default joining instructions',
    'Joining instructions for {{course_name}} on {{booking_date}}',
    E'Hello {{delegate_name}},\n\nWe are looking forward to welcoming you to {{course_name}} on {{booking_date}}.\n\nCourse time: {{booking_start_time}} to {{booking_end_time}}\nVenue: {{booking_location}}\nTrainer: {{trainer_name}}\n\nPlease arrive a few minutes before the course start time. Bring any identification, paperwork or course-specific items agreed with your organiser.\n\nIf you have any questions, contact {{organisation_name}}.\n{{organisation_email}}\n{{organisation_phone}}\n\nKind regards,\n{{organisation_name}}', true);
  return new;
end;
$$;
revoke all on function public.whiteleaf_account_on_signup() from public, anon, authenticated;
drop trigger if exists whiteleaf_account_on_signup on auth.users;
create trigger whiteleaf_account_on_signup after insert on auth.users
  for each row execute function public.whiteleaf_account_on_signup();

-- Public enquiries now use the allowlisted server endpoint. Anonymous direct
-- table writes are NOT permitted, even if the caller knows another org's ID.

do $$
declare
  item record;
  old_policy record;
begin
  for item in select name from wl_tenant_tables loop
    -- Permissive policies OR together, so adding a stricter policy is not enough.
    for old_policy in select polname from pg_policy where polrelid = to_regclass('public.' || item.name) loop
      execute format('drop policy %I on public.%I', old_policy.polname, item.name);
    end loop;
    execute format('alter table public.%I enable row level security', item.name);
    execute format('revoke all on table public.%I from public, anon', item.name);
    if item.name = 'profiles' then
      execute 'revoke insert, delete on public.profiles from authenticated';
      execute 'grant select, update on public.profiles to authenticated';
      execute 'create policy whiteleaf_profile_read on public.profiles for select to authenticated using (id = (select auth.uid()))';
      execute 'create policy whiteleaf_profile_edit on public.profiles for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()))';
    elsif item.name = 'organisations' then
      execute 'revoke insert, delete on public.organisations from authenticated';
      execute 'grant select, update on public.organisations to authenticated';
      execute 'create policy whiteleaf_org_read on public.organisations for select to authenticated using (id = (select public.whiteleaf_current_organisation_id()))';
      execute 'create policy whiteleaf_org_edit on public.organisations for update to authenticated using (id = (select public.whiteleaf_current_organisation_id())) with check (id = (select public.whiteleaf_current_organisation_id()))';
    else
      execute format('grant select, insert, update, delete on public.%I to authenticated', item.name);
      execute format('create policy whiteleaf_organisation_access on public.%I for all to authenticated
        using (organisation_id = (select public.whiteleaf_current_organisation_id()))
        with check (organisation_id = (select public.whiteleaf_current_organisation_id()))', item.name);
    end if;
  end loop;
end;
$$;

revoke insert on public.training_requests from public, anon;

-- Required known relationships + optional historical/model extensions.
create temporary table wl_tenant_links (
  child_table text, child_column text, parent_table text, required boolean,
  primary key (child_table, child_column, parent_table)
) on commit drop;
insert into wl_tenant_links values
  ('delegates','client_id','clients',true), ('delegates','booking_id','bookings',true),
  ('bookings','client_id','clients',true), ('bookings','trainer_id','trainers',true),
  ('bookings','certificate_template_id','certificate_templates',true),
  ('bookings','joining_instruction_template_id','joining_instruction_templates',true),
  ('bookings','course_template_id','course_templates',false),
  ('booking_sessions','booking_id','bookings',true),
  ('booking_delegates','booking_id','bookings',true), ('booking_delegates','delegate_id','delegates',true),
  ('booking_delegates','invoice_id','invoices',true), ('booking_delegates','client_id','clients',false),
  ('invoices','booking_id','bookings',true), ('invoices','client_id','clients',true), ('invoices','delegate_id','delegates',true),
  ('certificates','booking_id','bookings',true), ('certificates','delegate_id','delegates',true),
  ('certificates','certificate_template_id','certificate_templates',true), ('certificates','client_id','clients',false),
  ('certificate_templates','course_template_id','course_templates',true),
  ('joining_instruction_templates','course_template_id','course_templates',false),
  ('training_requests','booking_id','bookings',false), ('training_requests','client_id','clients',false);

-- Include any additional existing single-column relationship between known
-- tenant tables. user_id is creator metadata, never an access/membership grant.
insert into wl_tenant_links
select child.relname, ca.attname, parent.relname, true
from pg_constraint fk
join pg_class child on child.oid = fk.conrelid
join pg_class parent on parent.oid = fk.confrelid
join pg_attribute ca on ca.attrelid = child.oid and ca.attnum = fk.conkey[1]
join pg_attribute pa on pa.attrelid = parent.oid and pa.attnum = fk.confkey[1]
join wl_tenant_tables ct on ct.name = child.relname
join wl_tenant_tables pt on pt.name = parent.relname
where fk.contype = 'f' and child.relnamespace = 'public'::regnamespace
  and parent.relnamespace = 'public'::regnamespace
  and array_length(fk.conkey,1) = 1 and pa.attname = 'id'
  and ca.attname not in ('organisation_id','user_id')
  and child.relname <> 'organisations' and parent.relname <> 'organisations'
on conflict do nothing;

do $$
declare
  item record;
  constraint_name text;
begin
  for item in select name from wl_tenant_tables where name <> 'organisations' loop
    execute format('alter table public.%I alter column organisation_id set not null', item.name);
    execute format('create unique index if not exists %I on public.%I (organisation_id, id)',
      'wl_tenant_key_' || item.name, item.name);
    constraint_name := 'wl_org_' || item.name;
    if not exists (select 1 from pg_constraint where conrelid = to_regclass('public.' || item.name)
      and conname = constraint_name) then
      execute format('alter table public.%I add constraint %I foreign key (organisation_id)
        references public.organisations(id) deferrable initially deferred not valid', item.name, constraint_name);
    end if;
    execute format('alter table public.%I validate constraint %I', item.name, constraint_name);
  end loop;
  for item in select * from wl_tenant_links loop
    if not exists (select 1 from pg_attribute where attrelid = to_regclass('public.' || item.child_table)
      and attname = item.child_column and not attisdropped) then
      if item.required then raise exception 'Missing %.%', item.child_table, item.child_column; end if;
      continue;
    end if;
    constraint_name := 'wl_link_' || substr(item.child_table,1,18) || '_'
      || substr(item.child_column,1,16) || '_' || substr(md5(item.child_table || '.' || item.child_column || '.' || item.parent_table),1,8);
    if not exists (select 1 from pg_constraint where conrelid = to_regclass('public.' || item.child_table)
      and conname = constraint_name) then
      -- Keep original CASCADE/SET NULL FKs. The extra NO ACTION check is deferred
      -- so those original delete actions can finish before tenant validation.
      execute format('alter table public.%I add constraint %I foreign key (organisation_id, %I)
        references public.%I (organisation_id, id) deferrable initially deferred not valid',
        item.child_table, constraint_name, item.child_column, item.parent_table);
    end if;
    execute format('alter table public.%I validate constraint %I', item.child_table, constraint_name);
  end loop;
end;
$$;

-- Fail closed if any inherited role still has the prohibited privileges.
do $$
declare item record; role_item record;
begin
  for item in select name from wl_tenant_tables union all select 'email_deliveries' loop
    for role_item in select * from wl_ordinary_role_tree loop
      if has_table_privilege(role_item.role_oid, to_regclass('public.' || item.name), 'TRUNCATE')
        or has_table_privilege(role_item.role_oid, to_regclass('public.' || item.name), 'TRIGGER') then
        raise exception 'Unsafe privileges remain on % through role %', item.name, role_item.rolname;
      end if;
    end loop;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
commit;
