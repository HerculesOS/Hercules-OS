-- READ ONLY: run this BEFORE the companion Phase 1 migration.
-- No application functions are called, no rows changed and no emails sent.
-- Review ALL result sets. Missing/type-review fields or integrity counts > 0
-- must be investigated before running the migration. This is not an RLS proof;
-- cross-organisation tests using real restricted accounts are still required.
begin transaction read only;

-- 1. Required existing columns. Proposed new columns are intentionally omitted.
-- Text may be varchar/text or enum (statuses); numeric may be numeric/float/int.
with required(table_name, columns, expected_kind) as (values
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
), expanded as (
  select table_name, unnest(columns) column_name, expected_kind from required
)
select r.table_name, r.column_name, r.expected_kind,
       pg_catalog.format_type(a.atttypid, a.atttypmod) actual_type,
       case when a.attname is null then 'MISSING - STOP'
         when (r.expected_kind = 'uuid' and t.typname = 'uuid')
           or (r.expected_kind = 'text' and (t.typcategory = 'S' or t.typtype = 'e'))
           or (r.expected_kind = 'numeric' and t.typcategory = 'N')
           or (r.expected_kind = 'date' and t.typname = 'date')
           or (r.expected_kind = 'time' and t.typname = 'time')
           or (r.expected_kind = 'timestamp' and t.typname in ('timestamp','timestamptz'))
         then 'OK' else 'TYPE REVIEW - STOP' end result
from expanded r
left join pg_catalog.pg_class c on c.oid = to_regclass('public.' || r.table_name)
left join pg_catalog.pg_attribute a
  on a.attrelid = c.oid and a.attname = r.column_name and a.attnum > 0 and not a.attisdropped
left join pg_catalog.pg_type t on t.oid = a.atttypid
order by r.table_name, r.column_name;

-- 2. Existing status/check/FK constraints, including cascading delete behaviour.
select c.relname table_name, con.conname,
       pg_catalog.pg_get_constraintdef(con.oid) definition
from pg_catalog.pg_constraint con
join pg_catalog.pg_class c on c.oid = con.conrelid
join pg_catalog.pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('invoices','booking_delegates','booking_sessions','profiles','organisations')
order by c.relname, con.conname;

-- If status is an enum, confirm draft/sent/paid are all supported.
select t.typname status_enum_type, e.enumlabel allowed_status
from pg_catalog.pg_attribute a
join pg_catalog.pg_type t on t.oid = a.atttypid
join pg_catalog.pg_enum e on e.enumtypid = t.oid
where a.attrelid = to_regclass('public.invoices') and a.attname = 'status'
order by e.enumsortorder;

-- Existing/proposed control columns: no row contents or credentials returned.
select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns where table_schema = 'public' and (
  (table_name = 'organisations' and column_name = 'automatic_emails_enabled')
  or (table_name = 'invoices' and column_name = 'secured_snapshot')
);

-- 3. RLS and policy/grant review. A table-level UPDATE grant can override the
-- intent of column-level REVOKE; the migration uses a trigger for the flag.
select c.relname table_name, c.relrowsecurity rls_enabled, c.relforcerowsecurity force_rls
from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in (
  'profiles','organisations','invoices','booking_delegates','bookings','clients','delegates'
);
select tablename, policyname, roles, cmd, qual, with_check
from pg_catalog.pg_policies
where schemaname = 'public' and tablename in (
  'profiles','organisations','invoices','booking_delegates','bookings','clients','delegates'
)
order by tablename, policyname;
select table_name, grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'public' and grantee in ('anon','authenticated','service_role','PUBLIC')
  and table_name in ('organisations','profiles','invoices','booking_delegates')
order by table_name, grantee, privilege_type;
select event_object_table, trigger_name, action_timing, event_manipulation, action_statement
from information_schema.triggers
where event_object_schema = 'public'
  and event_object_table in ('organisations','invoices','booking_delegates')
order by event_object_table, trigger_name;

-- The remaining queries require the base tables above to exist. JSON access
-- avoids errors on missing optional columns; result set 1 flags required ones.
-- 4. Stored statuses and paid invoices that need a retained lock timestamp.
select to_jsonb(i)->>'status' status, count(*) invoice_count,
  count(*) filter (where to_jsonb(i)->>'secured_at' is null) without_lock_timestamp
from public.invoices i group by to_jsonb(i)->>'status' order by status;

-- 5. Integrity counts only, without personal names/contact values.
with i as (select to_jsonb(x) j from public.invoices x),
     b as (select to_jsonb(x) j from public.bookings x),
     d as (select to_jsonb(x) j from public.delegates x),
     c as (select to_jsonb(x) j from public.clients x),
     o as (select to_jsonb(x) j from public.organisations x),
     bd as (select to_jsonb(x) j from public.booking_delegates x),
     s as (select to_jsonb(x) j from public.booking_sessions x)
select 'invoice missing organisation' issue, count(*) affected_rows from i
  left join o on o.j->>'id' = i.j->>'organisation_id' where o.j is null
union all
select 'invoice booking missing or wrong organisation', count(*) from i
  left join b on b.j->>'id' = i.j->>'booking_id'
  where i.j->>'booking_id' is not null and
    (b.j is null or b.j->>'organisation_id' is distinct from i.j->>'organisation_id')
union all
select 'invoice client missing or wrong organisation', count(*) from i
  left join c on c.j->>'id' = i.j->>'client_id'
  where i.j->>'client_id' is not null and
    (c.j is null or c.j->>'organisation_id' is distinct from i.j->>'organisation_id')
union all
select 'invoice delegate missing or wrong organisation', count(*) from i
  left join d on d.j->>'id' = i.j->>'delegate_id'
  where i.j->>'delegate_id' is not null and
    (d.j is null or d.j->>'organisation_id' is distinct from i.j->>'organisation_id')
union all
select 'invoice line missing invoice or wrong booking/organisation/delegate', count(*) from bd
  left join i on i.j->>'id' = bd.j->>'invoice_id'
  left join b on b.j->>'id' = bd.j->>'booking_id'
  left join d on d.j->>'id' = bd.j->>'delegate_id'
  where bd.j->>'invoice_id' is not null and (
    i.j is null or b.j is null or d.j is null
    or bd.j->>'booking_id' is distinct from i.j->>'booking_id'
    or bd.j->>'organisation_id' is distinct from i.j->>'organisation_id'
    or b.j->>'organisation_id' is distinct from i.j->>'organisation_id'
    or d.j->>'organisation_id' is distinct from i.j->>'organisation_id')
union all
select 'session missing booking or wrong organisation', count(*) from s
  left join b on b.j->>'id' = s.j->>'booking_id'
  where b.j is null or s.j->>'organisation_id' is distinct from b.j->>'organisation_id'
union all
select 'invoiced booking has missing/reversed legacy dates', count(*) from b
  where exists (select 1 from i where i.j->>'booking_id' = b.j->>'id')
    and (b.j->>'date' is null or b.j->>'end_date' < b.j->>'date');

commit;
