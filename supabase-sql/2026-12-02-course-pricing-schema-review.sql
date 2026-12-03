-- READ ONLY: metadata only, no customer rows or prices returned.
select 'column' as check_type,c.column_name as object_name,
  jsonb_build_object('type',c.data_type,'udt',c.udt_name,'nullable',c.is_nullable,
    'default',c.column_default,'precision',c.numeric_precision,'scale',c.numeric_scale) as detail
from information_schema.columns c where c.table_schema='public' and c.table_name='course_templates'
union all
select 'constraint',con.conname,jsonb_build_object('definition',pg_get_constraintdef(con.oid),'validated',con.convalidated)
from pg_constraint con where con.conrelid=to_regclass('public.course_templates')
union all
select 'index',indexname,jsonb_build_object('definition',indexdef)
from pg_indexes where schemaname='public' and tablename='course_templates'
union all
select 'table','public.course_templates',jsonb_build_object('exists',to_regclass('public.course_templates') is not null,
 'rls',c.relrowsecurity)
from (values(1)) dummy(n) left join pg_class c on c.oid=to_regclass('public.course_templates')
order by check_type,object_name;
