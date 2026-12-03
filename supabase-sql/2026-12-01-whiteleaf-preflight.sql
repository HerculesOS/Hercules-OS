-- READ ONLY. Run alongside the Phase 1 preflight; do not apply DDL here.
with required(table_name,column_name,allowed_types) as (values
 ('bookings','organisation_id',array['uuid']),('bookings','id',array['uuid']),
 ('bookings','price',array['numeric','double precision','real']),
 ('booking_sessions','session_date',array['date']),('booking_sessions','booking_id',array['uuid']),
 ('booking_delegates','delegate_id',array['uuid']),('booking_delegates','unit_price',array['numeric','double precision','real']),
 ('clients','name',array['text','character varying']),('clients','company',array['text','character varying']),
 ('delegates','full_name',array['text','character varying']),('course_templates','default_price',array['numeric','double precision','real']),
 ('certificate_templates','validity_years',array['integer','numeric','double precision']),
 ('certificates','expiry_date',array['date']),('invoices','invoice_number',array['text','character varying'])
), checks as (
 select case when c.column_name is null then 'FAIL' when c.data_type=any(r.allowed_types) then 'PASS' else 'FAIL' end status,
   'column' check_type,r.table_name||'.'||r.column_name object_name,
   coalesce(c.data_type,'MISSING') detail
 from required r left join information_schema.columns c on c.table_schema='public' and c.table_name=r.table_name and c.column_name=r.column_name
 union all
 select case when c.column_name is null or c.data_type='uuid' then 'PASS' else 'FAIL' end,
   'course relationship','bookings.course_template_id',coalesce(c.data_type,'Absent: migration creates UUID column')
 from (values(1)) dummy(n) left join information_schema.columns c on c.table_schema='public' and c.table_name='bookings' and c.column_name='course_template_id'
 union all
 select case when to_regclass('public.'||name) is null then 'PASS' else 'REVIEW' end,
   'new table',name,case when to_regclass('public.'||name) is null then 'Not yet applied (expected)' else 'Already exists: inspect before running migration' end
 from (values('historical_invoices'),('migration_records'),('migration_batches')) names(name)
 union all
 select 'REVIEW','existing index',tablename,indexdef from pg_indexes
 where schemaname='public' and tablename in ('clients','delegates','bookings','booking_sessions','booking_delegates','invoices','certificates')
)
select * from checks order by status,check_type,object_name;
