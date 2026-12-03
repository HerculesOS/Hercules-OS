-- REVIEW ONLY. Migration 8, after the seven pending Whiteleaf migrations.
-- Based on the production bodies/ACLs confirmed by the owner on 2 December 2026.
-- Preserve signatures, result fields and owners; no row backfills or slug copying.
begin;
do $$ begin
  if to_regprocedure('public.get_public_organisation_by_slug(text)') is null
    or to_regprocedure('public.verify_certificate(uuid)') is null then
    raise exception 'Both existing public RPC signatures must be reviewed before hardening';
  end if;
  if exists(select 1 from public.organisations where public_slug is not null and pg_catalog.btrim(public_slug)<>'' group by public_slug having count(*)>1)
    or exists(select 1 from public.organisations where public_request_slug is not null and pg_catalog.btrim(public_request_slug)<>'' group by public_request_slug having count(*)>1)
    or exists(select 1 from public.certificates where verification_id is not null group by verification_id having count(*)>1) then
    raise exception 'Duplicate public lookup keys require explicit review; no records were changed';
  end if;
end $$;

-- Reuse an existing global unique verification-token index, including the
-- already-reported partial index. A tenant-scoped or status-only index is not enough.
do $$ declare target record; has_index boolean; begin
  for target in select * from (values
    ('organisations','public_slug','whiteleaf_public_slug_lookup_unique'),
    ('organisations','public_request_slug','whiteleaf_request_slug_lookup_unique'),
    ('certificates','verification_id','whiteleaf_verification_lookup_unique')) t(table_name,column_name,index_name)
  loop
    select exists(select 1 from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attname=target.column_name
      where i.indrelid=to_regclass('public.'||target.table_name) and i.indisunique and i.indisvalid and i.indisready
      and i.indnkeyatts=1 and i.indkey[0]=a.attnum and i.indexprs is null
      and (i.indpred is null or pg_get_expr(i.indpred,i.indrelid) in
        ('('||target.column_name||' IS NOT NULL)',target.column_name||' IS NOT NULL')
        or (target.column_name='public_slug' and pg_get_expr(i.indpred,i.indrelid) in
          ('((public_slug IS NOT NULL) AND (btrim(public_slug) <> ''''::text))',
           '((public_slug IS NOT NULL) AND (pg_catalog.btrim(public_slug) <> ''''::text))')))) into has_index;
    if not has_index then
      if to_regclass('public.'||target.index_name) is not null then raise exception 'Named public lookup index already exists with an unexpected definition'; end if;
      if target.column_name='public_slug' then
        execute format('create unique index %I on public.%I (%I) where %I is not null and pg_catalog.btrim(%I) <> %L',target.index_name,target.table_name,target.column_name,target.column_name,target.column_name,'');
      else
        execute format('create unique index %I on public.%I (%I) where %I is not null',target.index_name,target.table_name,target.column_name,target.column_name);
      end if;
    end if;
  end loop;
end $$;

-- Only future inserts that omit a token use this default. No existing token,
-- certificate status, owner or certificate details are rewritten.
alter table public.certificates alter column verification_id set default pg_catalog.gen_random_uuid();

create or replace function public.get_public_organisation_by_slug(p_slug text)
returns table(id uuid,name text,public_slug text)
language sql stable security definer set search_path=pg_catalog,pg_temp
as $$
  -- Fresh signup/settings publish public_request_slug; public_slug URLs remain
  -- valid. Never choose an arbitrary organisation on a cross-column collision.
  with matches as (
    select o.id,o.name,o.public_slug from public.organisations o
    where (o.public_slug=p_slug or o.public_request_slug=p_slug)
      and p_slug is not null and pg_catalog.btrim(p_slug)<>''
  )
  select m.id,m.name,m.public_slug from matches m
  where (select pg_catalog.count(*) from matches)=1
  limit 1
$$;

create or replace function public.verify_certificate(v_verification_id uuid)
returns table(learner_name text,course_name text,issue_date date,expiry_date date,status text,certificate_number text)
language sql stable security definer set search_path=pg_catalog,pg_temp
as $$
  select c.learner_name,c.course_name,c.issue_date,c.expiry_date,c.status,c.certificate_number
  from public.certificates c where c.verification_id=v_verification_id and v_verification_id is not null
  limit 1
$$;

-- Remove existing direct grants, including PUBLIC and service roles, without
-- changing either function's existing owner or the database role membership graph.
do $$ declare fn regprocedure; privilege record; begin
  foreach fn in array array['public.get_public_organisation_by_slug(text)'::regprocedure,'public.verify_certificate(uuid)'::regprocedure] loop
    for privilege in select distinct x.grantee,r.rolname from pg_proc p
      cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) x
      left join pg_roles r on r.oid=x.grantee where p.oid=fn and x.grantee<>p.proowner
    loop
      execute format('revoke all privileges on function %s from %s',fn,
        case when privilege.grantee=0 then 'PUBLIC' else quote_ident(privilege.rolname) end);
    end loop;
  end loop;
end $$;
grant execute on function public.get_public_organisation_by_slug(text),public.verify_certificate(uuid) to anon,authenticated;
-- Required only by the allowlisted enquiry API's server-side service client.
grant execute on function public.get_public_organisation_by_slug(text) to service_role;
notify pgrst,'reload schema';
commit;
