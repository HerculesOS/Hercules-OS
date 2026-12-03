-- READ ONLY. Run after BOTH Phase 1 migrations, before unblocking production.
with checks(status, area, details) as (
  select case when count(*) = 0 then 'PASS' else 'FAIL' end, 'Automation disabled',
    count(*)::text || ' organisations opted in; must be zero during migration'
  from public.organisations where automatic_emails_enabled
  union all
  select case when count(*) = 0 then 'PASS' else 'FAIL' end, 'Secured snapshots',
    count(*)::text || ' secured/paid invoices without a matching v2 snapshot'
  from public.invoices i where (i.secured_at is not null or i.status = 'paid') and
    (i.secured_snapshot is null or i.secured_snapshot->>'version' is distinct from '2'
      or i.secured_snapshot->'invoice'->>'id' is distinct from i.id::text
      or i.secured_snapshot->'invoice'->>'organisation_id' is distinct from i.organisation_id::text)
  union all
  select case when c.relrowsecurity then 'PASS' else 'FAIL' end,
    'Delivery ledger RLS', 'email_deliveries must remain server-only'
  from pg_class c where c.oid = 'public.email_deliveries'::regclass
  union all
  select case when not has_table_privilege(r, 'public.email_deliveries', 'SELECT,INSERT,UPDATE,DELETE') then 'PASS' else 'FAIL' end,
    'Delivery ledger grants: ' || r, 'Ordinary roles must have no delivery access'
  from unnest(array['anon','authenticated']) r
  union all
  select case when exists (select 1 from pg_constraint where conrelid = 'public.booking_sessions'::regclass
    and conname = 'wl_link_booking_sessions_booking_id_23a82d3c' and convalidated) then 'PASS' else 'FAIL' end,
    'PostgREST relationship', 'Explicit session relationship used by application queries must exist and be validated'
  union all
  select case when count(*) = 0 then 'PASS' else 'FAIL' end, 'Public request table policies',
    'Only organisation-member table policies should remain; public form writes go through the allowlisted API'
  from pg_policies where schemaname = 'public' and tablename = 'training_requests'
    and (policyname <> 'whiteleaf_organisation_access' or 'anon' = any(roles) or 'public' = any(roles))
  union all
  select 'REVIEW', 'Existing public slugs',
    count(*)::text || ' existing nonblank slugs are duplicated (exact match). Resolve before accepting enquiries.'
  from (select public_request_slug from public.organisations where nullif(btrim(public_request_slug), '') is not null
    group by public_request_slug having count(*) > 1) duplicates
  union all
  select 'REVIEW', 'Signup / public RPCs',
    'Run the tenant-security audit and public-rpc-review query; exercise signup and isolation with two test accounts.'
)
select * from checks order by status, area;
