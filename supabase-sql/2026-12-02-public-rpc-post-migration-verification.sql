-- READ ONLY. Run after all eight migrations, before the matching app is used.
-- Returns metadata and aggregate counts only, never learner names/slugs/tokens.
with expected(signature,result_type,service_access,table_name) as (values
 ('public.get_public_organisation_by_slug(text)','TABLE(id uuid, name text, public_slug text)',true,'organisations'),
 ('public.verify_certificate(uuid)','TABLE(learner_name text, course_name text, issue_date date, expiry_date date, status text, certificate_number text)',false,'certificates')
), functions as (
 select e.*,p.oid,p.proowner,p.prosecdef,p.proconfig,p.proacl,p.prosrc from expected e
 left join pg_proc p on p.oid=to_regprocedure(e.signature)
), checks as (
 select case when oid is not null and prosecdef and pg_get_userbyid(proowner)='postgres'
   and 'search_path=pg_catalog, pg_temp'=any(proconfig) and pg_get_function_result(oid)=result_type
   and position('public.'||table_name in prosrc)>0 then 'PASS' else 'FAIL' end as status,
   'function configuration' as check_type,signature as object_name,
   jsonb_build_object('owner',pg_get_userbyid(proowner),'security_definer',prosecdef,'settings',proconfig,'result',pg_get_function_result(oid)) as detail
 from functions
 union all
 select case when oid is not null and has_function_privilege('anon',oid,'EXECUTE') and has_function_privilege('authenticated',oid,'EXECUTE')
   and has_function_privilege('service_role',oid,'EXECUTE')=service_access
   and not exists(select 1 from aclexplode(coalesce(proacl,acldefault('f',proowner))) acl left join pg_roles r on r.oid=acl.grantee
     where acl.grantee<>proowner and (acl.grantee=0 or r.rolname not in('anon','authenticated') and not(service_access and r.rolname='service_role') or acl.is_grantable))
   then 'PASS' else 'FAIL' end,'function ACL',signature,
   jsonb_build_object('anon_execute',has_function_privilege('anon',oid,'EXECUTE'),'authenticated_execute',has_function_privilege('authenticated',oid,'EXECUTE'),
     'service_execute',has_function_privilege('service_role',oid,'EXECUTE'),'expected_service_execute',service_access,'public_execute_expected',false)
 from functions
 union all
 select case when exists(select 1 from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attname=e.column_name
   where i.indrelid=to_regclass('public.'||e.table_name) and i.indisunique and i.indisvalid and i.indisready
   and i.indnkeyatts=1 and i.indkey[0]=a.attnum and i.indexprs is null
   and (i.indpred is null or pg_get_expr(i.indpred,i.indrelid) in('('||e.column_name||' IS NOT NULL)',e.column_name||' IS NOT NULL')
     or e.column_name='public_slug' and pg_get_expr(i.indpred,i.indrelid) in
       ('((public_slug IS NOT NULL) AND (btrim(public_slug) <> ''''::text))','((public_slug IS NOT NULL) AND (pg_catalog.btrim(public_slug) <> ''''::text))')))
   then 'PASS' else 'FAIL' end,'unique lookup index',e.table_name||'.'||e.column_name,jsonb_build_object('global_unique_required',true)
 from (values('organisations','public_slug'),('organisations','public_request_slug'),('certificates','verification_id')) e(table_name,column_name)
 union all
 select case when a.atttypid='uuid'::regtype and position('gen_random_uuid()' in pg_get_expr(d.adbin,d.adrelid))>0 then 'PASS' else 'FAIL' end,
 'token default','certificates.verification_id',jsonb_build_object('type',format_type(a.atttypid,a.atttypmod),'default',pg_get_expr(d.adbin,d.adrelid))
 from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
 where a.attrelid='public.certificates'::regclass and a.attname='verification_id' and not a.attisdropped
 union all
 select case when count(*)=0 then 'PASS' else 'FAIL' end,'integrity','missing verification tokens',jsonb_build_object('rows',count(*)) from public.certificates where verification_id is null
 union all
 select case when count(*)=0 then 'PASS' else 'FAIL' end,'integrity','duplicate verification tokens',jsonb_build_object('groups',count(*))
 from (select verification_id from public.certificates where verification_id is not null group by verification_id having count(*)>1) d
 union all
 select case when count(*)=0 then 'PASS' else 'FAIL' end,'integrity','cross-organisation slug alias collisions',jsonb_build_object('pairs',count(*),'lookup_behaviour','Ambiguous aliases return no organisation')
 from public.organisations a join public.organisations b on a.id<>b.id and a.public_slug=b.public_request_slug where nullif(pg_catalog.btrim(a.public_slug),'') is not null
 union all
 select 'PASS','compatibility','independent slug fields',jsonb_build_object('different_or_missing_slug_rows',count(*),'supported',true,'slug_copy_required',false)
 from public.organisations where nullif(public_slug,'') is distinct from nullif(public_request_slug,'')
 union all
 select case when count(*)=0 then 'PASS' else 'FAIL' end,'migration safety','organisation automatic emails disabled',jsonb_build_object('enabled_organisations',count(*))
 from public.organisations where automatic_emails_enabled is true
)
select * from checks order by status,check_type,object_name;
