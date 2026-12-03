-- READ ONLY. Run only after all five pending migrations have succeeded.
with checks as (
 select case when count(*)=0 then 'PASS' else 'FAIL' end status,'automation disabled' check_name,count(*)::text detail
 from public.organisations where automatic_emails_enabled is distinct from false
 union all
 select case when c.relrowsecurity then 'PASS' else 'FAIL' end,'RLS: '||c.relname,c.relrowsecurity::text
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname in ('historical_invoices','migration_records','migration_batches')
 union all
 select case when has_table_privilege(r.role,'public.'||t.tab,'TRUNCATE') or has_table_privilege(r.role,'public.'||t.tab,'TRIGGER') then 'FAIL' else 'PASS' end,
 'dangerous grants: '||r.role||' / '||t.tab,'TRUNCATE/TRIGGER must be false'
 from (values('anon'),('authenticated')) r(role) cross join (values('historical_invoices'),('migration_records'),('migration_batches')) t(tab)
 union all
 select case when has_function_privilege('authenticated',p.oid,'EXECUTE') and not has_function_privilege('anon',p.oid,'EXECUTE') then 'PASS' else 'FAIL' end,
 'RPC grants: '||p.proname,pg_get_function_identity_arguments(p.oid)
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('whiteleaf_import_batch','whiteleaf_next_invoice_number')
 union all
 select case when count(*)=0 then 'PASS' else 'FAIL' end,'historical client organisation',count(*)::text
 from public.historical_invoices h join public.clients c on c.id=h.client_id where h.organisation_id<>c.organisation_id
 union all
 select case when count(*)=0 then 'PASS' else 'FAIL' end,'historical payment unknown',count(*)::text from public.historical_invoices where payment_status<>'unknown'
 union all
 select 'REVIEW','record counts',json_build_object('historical_invoices',(select count(*) from public.historical_invoices),'source_mappings',(select count(*) from public.migration_records),'batches',(select count(*) from public.migration_batches))::text
)
select * from checks order by status,check_name;
