-- ONE read-only statement; Supabase returns ONE result table.
-- Catalog inspection only: no customer rows, writes, RPCs or email sends.
-- Intended BEFORE Phase 1 migration. Proposed objects may legitimately be absent.
-- PASS verifies the named metadata check only; it is not a blanket security proof.
with required(table_name, column_names, expected_kind) as (values
  ('profiles', array['id','organisation_id'], 'uuid'),
  ('organisations', array['id'], 'uuid'),
  ('organisations', array['name','email','phone'], 'text'),
  ('clients', array['id','organisation_id'], 'uuid'),
  ('clients', array['company','name','email','phone','address'], 'text'),
  ('delegates', array['id','organisation_id','client_id'], 'uuid'),
  ('delegates', array['full_name','email','phone'], 'text'),
  ('bookings', array['id','organisation_id'], 'uuid'),
  ('bookings', array['course_name','course_delivery_type','client_name','location'], 'text'),
  ('bookings', array['date','end_date'], 'date'),
  ('bookings', array['start_time','end_time'], 'time'),
  ('booking_sessions', array['booking_id','organisation_id'], 'uuid'),
  ('booking_sessions', array['session_date'], 'date'),
  ('booking_sessions', array['start_time','end_time'], 'time'),
  ('booking_sessions', array['sort_order'], 'numeric'),
  ('booking_delegates', array['id','organisation_id','booking_id','delegate_id','invoice_id'], 'uuid'),
  ('booking_delegates', array['invoice_line_description'], 'text'),
  ('booking_delegates', array['unit_price'], 'numeric'),
  ('invoices', array['id','organisation_id','booking_id','client_id','delegate_id'], 'uuid'),
  ('invoices', array['invoice_number','invoice_target_type','recipient_name','recipient_email','client_name','po_number','status'], 'text'),
  ('invoices', array['amount','vat_rate','vat_amount','total_amount'], 'numeric'),
  ('invoices', array['due_date'], 'date'),
  ('invoices', array['created_at','secured_at','paid_at','sent_at'], 'timestamp')
), tables as (
  select distinct table_name, to_regclass('public.' || table_name) table_oid from required
), columns_to_check as (
  select table_name, unnest(column_names) column_name, expected_kind from required
), column_metadata as (
  select r.*, a.attnum, a.attnotnull,
    pg_catalog.format_type(a.atttypid, a.atttypmod) actual_type,
    t.typname, t.typcategory, t.typtype, t.oid type_oid
  from columns_to_check r join tables tb using (table_name)
  left join pg_catalog.pg_attribute a on a.attrelid = tb.table_oid
    and a.attname = r.column_name and a.attnum > 0 and not a.attisdropped
  left join pg_catalog.pg_type t on t.oid = a.atttypid
), constraints_to_check as (
  select tb.table_name, con.* from tables tb
  join pg_catalog.pg_constraint con on con.conrelid = tb.table_oid
), policies as (
  select p.* from pg_catalog.pg_policies p join tables tb on tb.table_name = p.tablename
  where p.schemaname = 'public'
), triggers_to_check as (
  select tb.table_name, tg.*, p.prosecdef, p.proconfig,
    pg_catalog.pg_get_userbyid(p.proowner) function_owner
  from tables tb join pg_catalog.pg_trigger tg on tg.tgrelid = tb.table_oid
  join pg_catalog.pg_proc p on p.oid = tg.tgfoid where not tg.tgisinternal
), app_roles as (
  select role_name, to_regrole(role_name) role_oid
  from (values ('anon'), ('authenticated'), ('service_role')) names(role_name)
), effective_grants as (
  select tb.table_name, r.role_name, priv.privilege,
    case when tb.table_oid is not null and r.role_oid is not null then
      pg_catalog.has_table_privilege(r.role_oid, tb.table_oid, priv.privilege)
    else false end granted
  from tables tb cross join app_roles r
  cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'),
    ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) priv(privilege)
), planned_columns(table_name, column_name, expected_type) as (values
  ('organisations', 'automatic_emails_enabled', 'boolean'),
  ('invoices', 'secured_snapshot', 'jsonb')
), planned_triggers(table_name, trigger_name) as (values
  ('organisations', 'whiteleaf_protect_automation_opt_in'),
  ('invoices', 'whiteleaf_protect_secured_invoice'),
  ('booking_delegates', 'whiteleaf_protect_secured_invoice_lines')
), checks(area, object_name, check_name, status, details) as (
  select 'SCHEMA', 'public', 'Schema exists',
    case when to_regnamespace('public') is null then 'FAIL' else 'PASS' end,
    'Required application schema.'
  union all
  select 'TABLE', 'public.' || tb.table_name, 'Required base table exists',
    case when c.relkind in ('r','p') then 'PASS' else 'FAIL' end,
    coalesce('Relation kind: ' || c.relkind::text, 'Missing required base table.')
  from tables tb left join pg_catalog.pg_class c on c.oid = tb.table_oid
  union all
  select 'COLUMN', 'public.' || table_name || '.' || column_name, 'Required column and type',
    case when attnum is null then 'FAIL'
      when (expected_kind = 'uuid' and typname = 'uuid')
        or (expected_kind = 'text' and (typcategory = 'S' or typtype = 'e'))
        or (expected_kind = 'numeric' and typcategory = 'N')
        or (expected_kind = 'date' and typname = 'date')
        or (expected_kind = 'time' and typname = 'time')
        or (expected_kind = 'timestamp' and typname in ('timestamp','timestamptz'))
      then 'PASS' else 'FAIL' end,
    'Expected ' || expected_kind || '; actual ' || coalesce(actual_type, 'MISSING')
      || '; NOT NULL=' || coalesce(attnotnull::text, 'unknown')
  from column_metadata
  union all
  select 'KEY', 'public.' || tb.table_name || '.id', 'Unique non-null record identity',
    case when cm.attnotnull and exists (
      select 1 from pg_catalog.pg_index ix where ix.indrelid = tb.table_oid
        and ix.indisunique and ix.indisvalid and ix.indisready
        and ix.indpred is null and ix.indexprs is null
        and ix.indnkeyatts = 1 and ix.indkey[0] = cm.attnum
    ) then 'PASS' else 'FAIL' end,
    'Application assumes id uniquely identifies one record.'
  from tables tb join column_metadata cm on cm.table_name = tb.table_name and cm.column_name = 'id'
  union all
  select 'STATUS', 'public.invoices.status', 'Supports draft/sent/paid',
    case when cm.attnum is null then 'FAIL'
      when cm.typtype = 'e' then case when (
        select count(*) from pg_catalog.pg_enum e where e.enumtypid = cm.type_oid
          and e.enumlabel in ('draft','sent','paid')
      ) = 3 then 'PASS' else 'FAIL' end else 'REVIEW' end,
    case when cm.typtype = 'e' then 'Enum values: ' || coalesce((
      select string_agg(e.enumlabel, ', ' order by e.enumsortorder)
      from pg_catalog.pg_enum e where e.enumtypid = cm.type_oid
    ), 'none') else 'Review status CHECK constraints below. Type alone does not establish permitted states.' end
  from column_metadata cm where cm.table_name = 'invoices' and cm.column_name = 'status'
  union all
  select 'CONSTRAINT', 'public.' || table_name || '.' || conname, 'Constraint definition',
    'REVIEW', 'Validated=' || convalidated::text || '; ' || pg_catalog.pg_get_constraintdef(oid)
  from constraints_to_check
  union all
  select 'INDEX', 'public.' || tb.table_name || '.' || idx.relname,
    'Unique index definition',
    case when ix.indisvalid and ix.indisready then 'REVIEW' else 'FAIL' end,
    pg_catalog.pg_get_indexdef(ix.indexrelid)
      || '; valid=' || ix.indisvalid::text || '; ready=' || ix.indisready::text
      || '. Includes standalone unique indexes not listed as constraints.'
  from tables tb join pg_catalog.pg_index ix on ix.indrelid = tb.table_oid
  join pg_catalog.pg_class idx on idx.oid = ix.indexrelid
  where ix.indisunique
  union all
  select 'CONSTRAINT', 'public.' || tb.table_name, 'Constraint inventory',
    'REVIEW', 'Constraints found: ' || count(con.oid)::text
      || '. Review foreign keys, delete cascades, status checks and existing invoice uniqueness.'
  from tables tb left join constraints_to_check con on con.table_name = tb.table_name
  group by tb.table_name
  union all
  select 'RLS', 'public.' || tb.table_name, 'Row-level security enabled',
    case when c.relrowsecurity then 'PASS' else 'FAIL' end,
    'Enabled=' || coalesce(c.relrowsecurity::text, 'unknown')
      || '; FORCE RLS=' || coalesce(c.relforcerowsecurity::text, 'unknown')
      || '. Enabled does not prove policy correctness; service_role bypasses RLS.'
  from tables tb left join pg_catalog.pg_class c on c.oid = tb.table_oid
  union all
  select 'POLICY', 'public.' || tablename || '.' || policyname, 'Policy definition', 'REVIEW',
    jsonb_build_object('roles', roles, 'command', cmd, 'mode', permissive,
      'using', qual, 'with_check', with_check)::text
  from policies
  union all
  select 'POLICY', 'public.' || tb.table_name, 'Policy inventory', 'REVIEW',
    'Policies found: ' || count(p.policyname)::text
      || '. Check own-organisation access AND protection of profiles.organisation_id. No policies means RLS denies ordinary users.'
  from tables tb left join policies p on p.tablename = tb.table_name group by tb.table_name
  union all
  select 'ROLE', role_name, 'Supabase database role exists',
    case when role_oid is null then 'FAIL' else 'PASS' end, 'Required Supabase role.'
  from app_roles
  union all
  select 'SCHEMA GRANT', r.role_name || ': public', 'Effective USAGE privilege',
    case when r.role_oid is not null and to_regnamespace('public') is not null
      and pg_catalog.has_schema_privilege(r.role_oid, 'public', 'USAGE') then 'PASS' else 'FAIL' end,
    'USAGE permits object lookup, not table access.'
  from app_roles r
  union all
  select 'TABLE GRANT', 'public.' || table_name || ': ' || role_name,
    'Effective ' || privilege,
    case when granted and role_name <> 'service_role' and privilege in ('TRUNCATE','TRIGGER') then 'FAIL'
      when granted then 'REVIEW' else 'PASS' end,
    case when granted then 'Granted (including inherited/PUBLIC grants). '
      || case when role_name <> 'service_role' and privilege = 'TRUNCATE' then 'TRUNCATE is not governed by RLS.'
        when role_name <> 'service_role' and privilege = 'TRIGGER' then 'Ordinary users should not create table triggers.'
        else 'Review together with RLS; a grant alone does not establish access to rows.' end
      else 'No table-wide grant for this operation. PASS means absent grant only; check any column grants and required app access.' end
  from effective_grants
  union all
  select 'COLUMN GRANT', 'public.' || cp.table_name || '.' || cp.column_name || ': ' || cp.grantee,
    'Column privilege ' || cp.privilege_type, 'REVIEW',
    'Explicit/visible column privilege. A table-wide grant can still confer access; the automation flag needs its trigger guard.'
  from information_schema.column_privileges cp
  join planned_columns pc on pc.table_name = cp.table_name and pc.column_name = cp.column_name
  where cp.table_schema = 'public' and cp.grantee in ('PUBLIC','anon','authenticated','service_role')
  union all
  select 'TRIGGER', 'public.' || table_name || '.' || tgname, 'Existing trigger definition', 'REVIEW',
    pg_catalog.pg_get_triggerdef(oid) || '; enabled=' || tgenabled::text
      || '; SECURITY DEFINER=' || prosecdef::text || '; owner=' || function_owner
      || '; function settings=' || coalesce(proconfig::text, '{}')
  from triggers_to_check
  union all
  select 'TRIGGER', 'public.' || tb.table_name, 'Existing trigger inventory',
    case when count(tg.oid) = 0 then 'PASS' else 'REVIEW' end,
    'User triggers found: ' || count(tg.oid)::text
      || '. Zero means no existing trigger conflict detected, not that production safeguards exist.'
  from tables tb left join triggers_to_check tg on tg.table_name = tb.table_name group by tb.table_name
  union all
  select 'PLANNED OBJECT', 'public.' || pc.table_name || '.' || pc.column_name,
    'Phase 1 column (not required yet)',
    case when a.attnum is null then 'PASS'
      when pg_catalog.format_type(a.atttypid, a.atttypmod) <> pc.expected_type then 'FAIL'
      else 'REVIEW' end,
    case when a.attnum is null then 'Absent as expected before the pending migration.'
      else 'Already exists: type=' || pg_catalog.format_type(a.atttypid, a.atttypmod)
        || '; NOT NULL=' || a.attnotnull::text || '; default='
        || coalesce(pg_catalog.pg_get_expr(ad.adbin, ad.adrelid), 'none')
        || '. Investigate prior changes. Automation must default FALSE and be server-controlled.' end
  from planned_columns pc
  left join pg_catalog.pg_attribute a on a.attrelid = to_regclass('public.' || pc.table_name)
    and a.attname = pc.column_name and a.attnum > 0 and not a.attisdropped
  left join pg_catalog.pg_attrdef ad on ad.adrelid = a.attrelid and ad.adnum = a.attnum
  union all
  select 'PLANNED OBJECT', 'public.' || pt.table_name || '.' || pt.trigger_name,
    'Phase 1 trigger (not required yet)',
    case when tg.oid is null then 'PASS' else 'REVIEW' end,
    case when tg.oid is null then 'Absent as expected before the pending migration.'
      else 'Already exists; review its definition and enabled state above before replacing it.' end
  from planned_triggers pt left join triggers_to_check tg
    on tg.table_name = pt.table_name and tg.tgname = pt.trigger_name
  union all
  select 'PLANNED OBJECT', 'public.email_deliveries', 'Phase 1 ledger (not required yet)',
    case when to_regclass('public.email_deliveries') is null then 'PASS' else 'REVIEW' end,
    case when to_regclass('public.email_deliveries') is null then 'Absent as expected before the pending migration.'
      else 'Already exists; inspect its schema, RLS and grants separately before applying CREATE TABLE IF NOT EXISTS.' end
  union all
  select 'MANUAL VERIFICATION', 'Tenant isolation', 'Restricted-account runtime verification', 'REVIEW',
    'Catalog checks cannot prove tenant isolation. Test with authenticated users from different organisations after review.'
)
select status, area, object_name, check_name, details
from checks
order by case status when 'FAIL' then 0 when 'REVIEW' then 1 else 2 end,
         area, object_name, check_name;
