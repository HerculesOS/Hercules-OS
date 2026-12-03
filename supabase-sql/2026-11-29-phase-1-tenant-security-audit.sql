-- ONE read-only SELECT, usable BEFORE and AFTER the tenant companion migration.
-- Catalog metadata plus fixed SELECT count queries; no writes/customer content.
-- REVIEW policy/RPC definitions is intentional: metadata is not an isolation test.
with recursive
scope(name) as (values
  ('profiles'), ('organisations'), ('clients'), ('delegates'), ('bookings'),
  ('booking_sessions'), ('booking_delegates'), ('invoices'), ('certificates'),
  ('trainers'), ('course_templates'), ('certificate_templates'), ('email_templates'),
  ('joining_instruction_templates'), ('training_requests')
), phase as (
  select to_regprocedure('public.whiteleaf_account_on_signup()') is not null installed
), tables as (
  select s.name, c.oid, c.relrowsecurity, c.relowner,
    exists (select 1 from pg_attribute a where a.attrelid = c.oid
      and a.attname = 'organisation_id' and a.atttypid = 'uuid'::regtype and not a.attisdropped) has_org,
    exists (select 1 from pg_attribute a where a.attrelid = c.oid
      and a.attname = 'id' and a.atttypid = 'uuid'::regtype and not a.attisdropped) has_id
  from scope s left join pg_class c on c.oid = to_regclass('public.' || s.name) and c.relkind in ('r','p')
), reachable(root_role, role_oid) as (
  select rolname::text, oid from pg_roles where rolname in ('anon','authenticated')
  union
  select r.root_role, m.roleid from pg_auth_members m join reachable r on r.role_oid = m.member
), roles as (
  select r.*, p.rolname, p.rolsuper, p.rolbypassrls from reachable r join pg_roles p on p.oid = r.role_oid
), grants as (
  select t.name, r.root_role, r.rolname, r.role_oid, t.relowner, p.privilege,
    case when t.oid is not null then has_table_privilege(r.role_oid, t.oid, p.privilege) else false end allowed
  from (select name, oid, relowner from tables union all
    select 'email_deliveries', to_regclass('public.email_deliveries'),
      (select relowner from pg_class where oid = to_regclass('public.email_deliveries'))) t
  cross join roles r cross join (values ('TRUNCATE'), ('TRIGGER')) p(privilege)
), known_links(child_table, child_column, parent_table, required) as (values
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
  ('training_requests','booking_id','bookings',false), ('training_requests','client_id','clients',false)
), discovered_links as (
  select child.relname::text child_table, ca.attname::text child_column, parent.relname::text parent_table, true required
  from pg_constraint fk join pg_class child on child.oid = fk.conrelid
  join pg_class parent on parent.oid = fk.confrelid
  join pg_attribute ca on ca.attrelid = child.oid and ca.attnum = fk.conkey[1]
  join pg_attribute pa on pa.attrelid = parent.oid and pa.attnum = fk.confkey[1]
  join scope cs on cs.name = child.relname join scope ps on ps.name = parent.relname
  where fk.contype = 'f' and child.relnamespace = 'public'::regnamespace
    and parent.relnamespace = 'public'::regnamespace and array_length(fk.conkey,1) = 1
    and pa.attname = 'id' and ca.attname not in ('organisation_id','user_id')
    and child.relname <> 'organisations' and parent.relname <> 'organisations'
), links as (
  select child_table, child_column, parent_table, bool_or(required) required
  from (select * from known_links union all select * from discovered_links) l
  group by child_table, child_column, parent_table
), link_metadata as (
  select l.*, c.has_org and p.has_org and p.has_id and a.atttypid = 'uuid'::regtype ready,
    a.attnum, c.oid child_oid
  from links l left join tables c on c.name = l.child_table left join tables p on p.name = l.parent_table
  left join pg_attribute a on a.attrelid = c.oid and a.attname = l.child_column and not a.attisdropped
), link_counts as (
  select l.*, case when ready then
    ((xpath('//n/text()', query_to_xml(format(
      'select count(*) as n from public.%I c left join public.%I p on p.id = c.%I
       where c.%I is not null and (p.id is null or c.organisation_id is distinct from p.organisation_id)',
      child_table, parent_table, child_column, child_column), false, false, '')))[1]::text)::bigint
    else null end bad_rows
  from link_metadata l
), orphan_counts as (
  select t.*, case when has_org then
    ((xpath('//n/text()', query_to_xml(format(
      'select count(*) as n from public.%I x left join public.organisations o on o.id = x.organisation_id
       where x.organisation_id is null or o.id is null', name), false, false, '')))[1]::text)::bigint
    else null end bad_rows
  from tables t where name <> 'organisations'
), creator_counts as (
  select t.name, case when t.has_org and exists (
    select 1 from pg_attribute a where a.attrelid = t.oid and a.attname = 'user_id'
      and a.atttypid = 'uuid'::regtype and not a.attisdropped
  ) then
    ((xpath('//n/text()', query_to_xml(format(
      'select count(*) as n from public.%I x left join public.profiles p on p.id = x.user_id
       where x.user_id is not null and p.organisation_id is distinct from x.organisation_id', t.name),
       false, false, '')))[1]::text)::bigint
    else null end creator_mismatches
  from tables t where t.name <> 'organisations'
), checks(status, area, object_name, details) as (
  select case when oid is not null and has_id and (name = 'organisations' or has_org) then 'PASS' else 'FAIL' end,
    'TABLE', 'public.' || name, 'Existing base table with UUID id and organisation_id (except root organisations).'
  from tables
  union all
  select case when a.attnum is not null then 'PASS' else 'FAIL' end,
    'SIGNUP COLUMN', 'public.' || req.table_name || '.' || req.column_name,
    'Required by the atomic signup workflow; type=' || coalesce(format_type(a.atttypid,a.atttypmod), 'MISSING')
  from (values ('profiles','full_name'), ('profiles','role'), ('organisations','public_request_slug'),
    ('trainers','user_id'), ('trainers','name'), ('trainers','email'), ('trainers','notes')) req(table_name,column_name)
  left join pg_attribute a on a.attrelid = to_regclass('public.' || req.table_name)
    and a.attname = req.column_name and not a.attisdropped
  union all
  select 'FAIL', 'SIGNUP REQUIRED DEFAULT', 'public.' || c.relname || '.' || a.attname,
    'Required column without a default is not supplied by the proposed signup trigger; review before migration.'
  from pg_attribute a join pg_class c on c.oid = a.attrelid
  where c.relnamespace = 'public'::regnamespace and a.attnum > 0 and not a.attisdropped
    and a.attnotnull and not a.atthasdef and a.attidentity = '' and a.attgenerated = ''
    and ((c.relname = 'organisations' and a.attname not in ('id','name','automatic_emails_enabled'))
      or (c.relname = 'profiles' and a.attname not in ('id','organisation_id','full_name','role'))
      or (c.relname = 'trainers' and a.attname not in ('organisation_id','user_id','name','email','notes')))
  union all
  select case when relrowsecurity then 'PASS' else 'FAIL' end, 'RLS', 'public.' || name,
    'Enabled=' || coalesce(relrowsecurity::text, 'unknown') || '. Policies still require review.' from tables
  union all
  select case when rolsuper or rolbypassrls or rolname in ('postgres','supabase_admin','supabase_auth_admin','service_role')
    then 'FAIL' else 'PASS' end, 'ROLE INHERITANCE', root_role || ' -> ' || rolname,
    'Includes SET ROLE paths; superuser=' || rolsuper::text || '; BYPASSRLS=' || rolbypassrls::text from roles
  union all
  select case when allowed or role_oid = relowner then 'FAIL' else 'PASS' end, 'DANGEROUS GRANT',
    'public.' || name || ': ' || root_role || ' via ' || rolname || ' / ' || privilege,
    'Effective privilege=' || allowed::text || '; role owns table=' || coalesce((role_oid = relowner)::text, 'false') from grants
  union all
  select case when bad_rows = 0 then 'PASS' else 'FAIL' end, 'LEGACY OWNERSHIP', 'public.' || name,
    'Unscoped/orphan organisation rows=' || coalesce(bad_rows::text, 'unknown') || '. Never auto-reassign.' from orphan_counts
  union all
  select case when creator_mismatches = 0 then 'PASS' else 'REVIEW' end,
    'LEGACY CREATOR', 'public.' || name,
    'Creator/profile organisation mismatches=' || creator_mismatches::text
      || '. user_id will no longer grant access. Confirm organisation_id is authoritative; no automatic reassignment.'
  from creator_counts where creator_mismatches is not null
  union all
  select case when not coalesce(ready,false) then case when required then 'FAIL' else 'REVIEW' end
    when bad_rows = 0 then 'PASS' else 'FAIL' end,
    'RELATIONSHIP', child_table || '.' || child_column || ' -> ' || parent_table,
    case when not coalesce(ready,false) then 'Missing or incompatible relationship columns; optional absence is not a blocker.'
      else 'Cross-organisation/orphan links=' || bad_rows::text end from link_counts
  union all
  select case when con.convalidated then 'PASS' else 'FAIL' end, 'TENANT CONSTRAINT',
    n.nspname || '.' || c.relname || '.' || con.conname, pg_get_constraintdef(con.oid)
  from pg_constraint con join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and (con.conname like 'wl_link_%' or con.conname like 'wl_org_%')
  union all
  select case when ph.installed and exists (
    select 1 from pg_constraint con where con.conrelid = l.child_oid and con.convalidated
      and con.conname = 'wl_link_' || substr(l.child_table,1,18) || '_' || substr(l.child_column,1,16)
        || '_' || substr(md5(l.child_table || '.' || l.child_column || '.' || l.parent_table),1,8)
  ) then 'PASS' when ph.installed then 'FAIL' else 'REVIEW' end,
    'TENANT CONSTRAINT COVERAGE', l.child_table || '.' || l.child_column,
    'Validated composite FK required after migration; not yet expected before it.'
  from link_metadata l cross join phase ph where l.ready
  union all
  select 'REVIEW', 'POLICY', p.tablename || '.' || p.policyname,
    jsonb_build_object('roles',p.roles,'command',p.cmd,'using',p.qual,'with_check',p.with_check)::text
  from pg_policies p join scope s on s.name = p.tablename where p.schemaname = 'public'
  union all
  select case when exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t.name
    and p.policyname not in ('whiteleaf_profile_read','whiteleaf_profile_edit','whiteleaf_org_read','whiteleaf_org_edit',
      'whiteleaf_organisation_access')) then
      case when ph.installed then 'FAIL' else 'REVIEW' end
    when ph.installed then 'PASS' else 'REVIEW' end,
    'POLICY REPLACEMENT', t.name,
      'After migration only the reviewed Whiteleaf policies should remain; public enquiries use the allowlisted server endpoint.'
  from tables t cross join phase ph
  union all
  select case when exists (select 1 from pg_policies p where p.schemaname = 'public'
    and p.tablename = t.name and p.policyname = expected.policy_name)
    then 'PASS' when ph.installed then 'FAIL' else 'REVIEW' end,
    'REQUIRED POLICY', t.name || '.' || expected.policy_name,
    'Policy must exist after migration. Review its full definition in the POLICY rows.'
  from tables t cross join phase ph cross join lateral unnest(
    case t.name when 'profiles' then array['whiteleaf_profile_read','whiteleaf_profile_edit']
      when 'organisations' then array['whiteleaf_org_read','whiteleaf_org_edit']
      when 'training_requests' then array['whiteleaf_organisation_access']
      else array['whiteleaf_organisation_access'] end
  ) expected(policy_name)
  union all
  select case when tg.tgname = 'whiteleaf_account_on_signup' and tg.tgenabled <> 'D' then 'PASS' else 'REVIEW' end,
    'AUTH SIGNUP TRIGGER', tg.tgname, pg_get_triggerdef(tg.oid)
  from pg_trigger tg where tg.tgrelid = to_regclass('auth.users') and not tg.tgisinternal
    and (tg.tgtype::integer & 4) = 4
  union all
  select case when tg.tgenabled <> 'D' then 'PASS' when ph.installed then 'FAIL' else 'REVIEW' end,
    'PROFILE GUARD', 'whiteleaf_protect_profile_membership',
    'Ordinary INSERT/DELETE blocked; UPDATE can change full_name/updated_at only.'
  from phase ph left join pg_trigger tg on tg.tgrelid = to_regclass('public.profiles')
    and tg.tgname = 'whiteleaf_protect_profile_membership' and not tg.tgisinternal
  union all
  select case when not ph.installed then 'REVIEW' when exists (
    select 1 from pg_trigger tg where tg.tgrelid = to_regclass('auth.users') and tg.tgname = 'whiteleaf_account_on_signup'
      and tg.tgenabled <> 'D' and not tg.tgisinternal
  ) then 'PASS' else 'FAIL' end, 'ATOMIC SIGNUP', 'auth.users',
    'New org/profile/trainer must be created by trusted trigger, never caller metadata.' from phase ph
  union all
  select 'REVIEW', 'EXPOSED PRIVILEGED RPC', p.oid::regprocedure::text,
    jsonb_build_object('result',pg_get_function_result(p.oid),'owner',pg_get_userbyid(p.proowner),
      'function_settings',p.proconfig,'anon_execute',has_function_privilege('anon',p.oid,'EXECUTE'),
      'authenticated_execute',has_function_privilege('authenticated',p.oid,'EXECUTE'))::text
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef
    and (has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE'))
  union all
  select 'REVIEW', 'UNREVIEWED TENANT TABLE', 'public.' || c.relname,
    'Additional table outside the 15 repository tables; inspect policies, grants, relationships and RPC exposure.'
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid and a.attname = 'organisation_id' and not a.attisdropped
  where n.nspname = 'public' and c.relkind in ('r','p') and c.relname <> 'email_deliveries'
    and not exists (select 1 from scope s where s.name = c.relname)
  union all
  select case when count(*) = 0 then 'PASS' else 'FAIL' end, 'EXISTING ACCOUNTS', 'Auth users without profiles',
    'Count=' || count(*)::text || '. Resolve explicitly before migration; existing users are not auto-assigned new workspaces.'
  from auth.users u left join public.profiles p on p.id = u.id where p.id is null
  union all
  select case when count(*) = 0 then 'PASS' else 'FAIL' end, 'EXISTING ACCOUNTS', 'Profiles without auth users',
    'Count=' || count(*)::text || '. Review stale membership records; no automatic deletion.'
  from public.profiles p left join auth.users u on u.id = p.id where u.id is null
  union all
  select case when count(*) = 0 then 'PASS' else 'FAIL' end, 'AUTOMATION', 'Organisations opted in',
    'Enabled count=' || count(*)::text || '. Must remain zero during migration.'
  from public.organisations o where coalesce((to_jsonb(o)->>'automatic_emails_enabled')::boolean, false)
  union all
  select 'REVIEW', 'LIVE VERIFICATION', 'Two-organisation tests',
    'Catalog checks do not prove RLS behaviour. Verify with restricted users in Whiteleaf and the separate test workspace; never use a service-role client for isolation tests.'
)
select status, area, object_name, details from checks
order by case status when 'FAIL' then 0 when 'REVIEW' then 1 else 2 end, area, object_name;
