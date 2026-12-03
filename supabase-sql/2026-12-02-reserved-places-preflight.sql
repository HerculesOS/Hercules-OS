-- READ ONLY; review against the actual database before the reserved-place DDL.
select 'REVIEW' as status,'booking_delegates key constraints' as check_name,
  pg_get_constraintdef(oid) as detail from pg_constraint
where conrelid='public.booking_delegates'::regclass and contype in ('p','u','f')
union all
select case when exists(select 1 from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=any(c.conkey)
  where c.conrelid='public.booking_delegates'::regclass and c.contype='p' and a.attname='delegate_id') then 'FAIL' else 'PASS' end,
  'delegate_id is not a primary-key column','Cannot drop NOT NULL if a live primary key requires it; review schema rather than remove that key blindly'
union all
select case when column_name='client_id' and data_type<>'uuid' then 'FAIL' else 'REVIEW' end,
  'booking_delegates.'||column_name,data_type||'; nullable='||is_nullable
from information_schema.columns where table_schema='public' and table_name='booking_delegates'
  and column_name in ('id','delegate_id','client_id','invoice_id','unit_price','source_registration_id')
union all
select case when data_type in('numeric','real','double precision') then 'PASS' else 'FAIL' end,
  'booking_delegates.unit_price supports unknown prices',
  data_type||'; nullable='||is_nullable||'; migration 3 drops NOT NULL only; NULL means unknown, no price backfill or zero default is introduced'
from information_schema.columns where table_schema='public' and table_name='booking_delegates' and column_name='unit_price'
union all
select case when exists(select 1 from pg_constraint where conrelid='public.booking_delegates'::regclass and contype='u'
  and pg_get_constraintdef(oid)='UNIQUE (booking_id, delegate_id)') then 'PASS' else 'REVIEW' end,
  'named delegate uniqueness retains NULL-distinct reserved places',
  'Preserve UNIQUE (booking_id, delegate_id); multiple unnamed NULL delegate IDs must remain distinct. Review any NULLS NOT DISTINCT variant';
