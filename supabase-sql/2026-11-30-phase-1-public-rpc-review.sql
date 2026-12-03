-- READ ONLY. Return definitions and effective grants in ONE result table.
-- Required before go-live: review public RPC result fields and body predicates.
-- Also includes other executable SECURITY DEFINER RPCs, which can bypass RLS.
select
  case when p.oid is null then 'FAIL' else 'REVIEW' end as status,
  n.nspname as schema_name,
  coalesce(p.oid::regprocedure::text, required.name || ' (MISSING)') as function_name,
  pg_get_userbyid(p.proowner) as owner,
  p.prosecdef as security_definer,
  p.proconfig as function_settings,
  pg_get_function_result(p.oid) as result_type,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
  pg_get_functiondef(p.oid) as definition
from (values ('verify_certificate'), ('get_public_organisation_by_slug')) required(name)
left join pg_namespace n on n.nspname = 'public'
left join pg_proc p on p.pronamespace = n.oid and p.proname = required.name
union all
select 'REVIEW', n.nspname, p.oid::regprocedure::text,
  pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig,
  pg_get_function_result(p.oid),
  has_function_privilege('anon', p.oid, 'EXECUTE'),
  has_function_privilege('authenticated', p.oid, 'EXECUTE'),
  pg_get_functiondef(p.oid)
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prosecdef
  and p.proname not in ('verify_certificate', 'get_public_organisation_by_slug')
  and (has_function_privilege('anon', p.oid, 'EXECUTE')
    or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
order by function_name;
