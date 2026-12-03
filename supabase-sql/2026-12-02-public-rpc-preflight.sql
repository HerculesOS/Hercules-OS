-- READ ONLY, one result table. Definitions and metadata only; no tokens/customer rows.
with functions as (
 select r.signature,p.* from (values('public.get_public_organisation_by_slug(text)'),('public.verify_certificate(uuid)')) r(signature)
 left join pg_proc p on p.oid=to_regprocedure(r.signature)
), checks as (
 select case when oid is null then 'FAIL' else 'REVIEW' end as status,'function definition' as check_type,signature as object_name,
 jsonb_build_object('definition',pg_get_functiondef(oid),'owner',pg_get_userbyid(proowner),'settings',proconfig,
   'result',pg_get_function_result(oid),'security_definer',prosecdef) as detail from functions
 union all
 select 'REVIEW','function grant',f.signature,jsonb_build_object('role',coalesce(r.rolname,'PUBLIC'),'privilege',x.privilege_type,'grant_option',x.is_grantable)
 from functions f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) x left join pg_roles r on r.oid=x.grantee
 union all
 select case when c.column_name is null then 'FAIL' when c.data_type=e.expected_type then 'PASS' else 'FAIL' end,
 'column',e.table_name||'.'||e.column_name,jsonb_build_object('type',c.data_type,'default',c.column_default,'nullable',c.is_nullable)
 from (values('organisations','public_slug','text'),('organisations','public_request_slug','text'),('certificates','verification_id','uuid')) e(table_name,column_name,expected_type)
 left join information_schema.columns c on c.table_schema='public' and c.table_name=e.table_name and c.column_name=e.column_name
 union all
 select case when count(*)=0 then 'PASS' else 'FAIL' end,'integrity','duplicate nonblank public_slug',jsonb_build_object('groups',count(*))
 from (select to_jsonb(o)->>'public_slug' from public.organisations o where nullif(pg_catalog.btrim(to_jsonb(o)->>'public_slug'),'') is not null group by to_jsonb(o)->>'public_slug' having count(*)>1) d
 union all
 select case when count(*)=0 then 'PASS' else 'FAIL' end,'integrity','duplicate verification tokens',jsonb_build_object('groups',count(*))
 from (select verification_id from public.certificates where verification_id is not null group by verification_id having count(*)>1) d
 union all
 select 'PASS','compatibility','public_slug versus public_request_slug',jsonb_build_object('different_or_missing_slug_rows',count(*),'action','Both aliases are supported after migration 8; no copying or equality requirement. Cross-organisation ambiguity fails closed.')
 from public.organisations o where nullif(to_jsonb(o)->>'public_slug','') is distinct from nullif(to_jsonb(o)->>'public_request_slug','')
 union all
 select case when count(*)=0 then 'PASS' else 'FAIL' end,'integrity','cross-organisation slug alias collisions',jsonb_build_object('pairs',count(*),'action','Resolve explicitly before publishing these URLs; lookup/submission returns no match when ambiguous')
 from public.organisations a join public.organisations b on a.id<>b.id and a.public_slug=b.public_request_slug
 where nullif(pg_catalog.btrim(a.public_slug),'') is not null
 union all
 select case when count(*)=0 then 'PASS' else 'REVIEW' end,'integrity','missing verification tokens',jsonb_build_object('rows',count(*),'action','Existing tokens are not backfilled by hardening')
 from public.certificates where verification_id is null
 union all
 select 'REVIEW','lookup index',tablename,jsonb_build_object('index',indexname,'definition',indexdef)
 from pg_indexes where schemaname='public' and tablename in('organisations','certificates')
)
select * from checks order by check_type,object_name;
