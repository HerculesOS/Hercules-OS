import assert from 'node:assert/strict'
import {before,after,describe,it} from 'node:test'
import fs from 'node:fs/promises'
import {isolatedDatabase,admin,signIn} from './support/isolatedDatabase.mjs'
import {loadTs} from './support/phaseOneHarness.mjs'

describe('public RPC hardening against confirmed production bodies',()=>{
 let db,org,certificate,token,originals
 before(async()=>{
  db=await isolatedDatabase({publicRpcHardening:false})
  org=(await db.query("insert into public.organisations(name,public_slug,public_request_slug,email) values('Synthetic Public Provider','synthetic-legacy','synthetic-public','private@example.test') returning id")).rows[0].id
  const cert=(await db.query("insert into public.certificates(organisation_id,learner_name,course_name,issue_date,expiry_date,certificate_number) values($1,'Synthetic Public Learner','Synthetic Course','2026-12-02','2029-12-02','SAMPLE-PUBLIC-001') returning id,verification_id",[org])).rows[0]
  certificate=cert.id;token=cert.verification_id
  originals=(await db.query("select proname,prosrc,proconfig,pg_get_userbyid(proowner) owner,exists(select 1 from aclexplode(proacl) acl where acl.grantee=0 and acl.privilege_type='EXECUTE') public_execute from pg_proc where oid in('public.get_public_organisation_by_slug(text)'::regprocedure,'public.verify_certificate(uuid)'::regprocedure)")).rows
  await db.exec('create unique index if not exists certificates_verification_id_unique on public.certificates(verification_id) where verification_id is not null')
  await db.exec(await fs.readFile('supabase-sql/2026-12-02-public-rpc-hardening.sql','utf8'))
 })
 after(async()=>{if(db)await db.close()})
 it('starts from the exact confirmed production bodies, postgres ownership and unsafe PUBLIC grants',()=>{
  const normal=(sql)=>sql.replace(/\s+/g,' ').trim()
  assert.equal(normal(originals.find(row=>row.proname==='get_public_organisation_by_slug').prosrc),'SELECT organisations.id, organisations.name, organisations.public_slug FROM organisations WHERE organisations.public_slug = p_slug LIMIT 1;')
  assert.equal(normal(originals.find(row=>row.proname==='verify_certificate').prosrc),'SELECT certificates.learner_name, certificates.course_name, certificates.issue_date, certificates.expiry_date, certificates.status, certificates.certificate_number FROM certificates WHERE certificates.verification_id = v_verification_id LIMIT 1;')
  assert.ok(originals.every(row=>row.owner==='postgres'&&row.public_execute))
  assert.equal(originals.find(row=>row.proname==='verify_certificate').proconfig,null)
  assert.deepEqual(originals.find(row=>row.proname==='get_public_organisation_by_slug').proconfig,['search_path=public'])
 })
 it('preserves public signatures/results and restricts function grants and search paths',async()=>{
  const rows=(await db.query("select p.proname,p.prosecdef,p.proconfig,pg_get_functiondef(p.oid) definition from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in('get_public_organisation_by_slug','verify_certificate')")).rows
  assert.equal(rows.length,2)
  for(const row of rows){assert.equal(row.prosecdef,true);assert.ok(row.proconfig.includes('search_path=pg_catalog, pg_temp'));assert.match(row.definition,/public\.(organisations|certificates)/)}
  const grants=(await db.query("select r.rolname from pg_proc p cross join lateral aclexplode(p.proacl) x left join pg_roles r on r.oid=x.grantee where p.oid in('public.verify_certificate(uuid)'::regprocedure,'public.get_public_organisation_by_slug(text)'::regprocedure) and x.grantee<>p.proowner")).rows
  assert.ok(grants.every(row=>['anon','authenticated','service_role'].includes(row.rolname)));assert.equal(grants.length,5)
  const access=(await db.query("select has_function_privilege('service_role','public.get_public_organisation_by_slug(text)','EXECUTE') org_lookup,has_function_privilege('service_role','public.verify_certificate(uuid)','EXECUTE') verify_lookup")).rows[0]
  assert.deepEqual(access,{org_lookup:true,verify_lookup:false})
 })
 it('returns only reviewed public fields for valid anonymous lookups, not underlying table access',async()=>{
  await db.exec('set role anon')
  const provider=(await db.query('select * from public.get_public_organisation_by_slug($1)',['synthetic-public'])).rows
  assert.deepEqual(Object.keys(provider[0]),['id','name','public_slug']);assert.equal(provider[0].id,org)
  const result=(await db.query('select * from public.verify_certificate($1)',[token])).rows
  assert.deepEqual(Object.keys(result[0]),['learner_name','course_name','issue_date','expiry_date','status','certificate_number'])
  assert.equal(result[0].learner_name,'Synthetic Public Learner')
  await assert.rejects(db.query('select * from public.certificates'),/permission denied|row-level security/)
  await admin(db)
 })
 it('returns nothing for missing/blank slugs and absent/null tokens, rejecting malformed UUIDs',async()=>{
  await db.exec('set role authenticated')
  for(const slug of ['',null,'missing',' synthetic-public ',"synthetic-public' OR true --"])assert.equal((await db.query('select * from public.get_public_organisation_by_slug($1)',[slug])).rows.length,0)
  for(const value of [null,'ffffffff-ffff-4fff-8fff-ffffffffffff'])assert.equal((await db.query('select * from public.verify_certificate($1)',[value])).rows.length,0)
  await assert.rejects(db.query('select * from public.verify_certificate($1)',['invalid-token']),/invalid input syntax/)
  await admin(db)
 })
 it('cannot be redirected to temporary shadow tables',async()=>{
  await db.exec('create temporary table organisations(id uuid,name text,public_slug text); create temporary table certificates(learner_name text,course_name text,issue_date date,expiry_date date,status text,certificate_number text,verification_id uuid)')
  await db.query("insert into pg_temp.organisations values($1,'Forged Provider','synthetic-public')",[org])
  await db.query("insert into pg_temp.certificates(learner_name,verification_id) values('Forged Learner',$1)",[token])
  assert.equal((await db.query('select * from public.get_public_organisation_by_slug($1)',['synthetic-public'])).rows[0].name,'Synthetic Public Provider')
  assert.equal((await db.query('select * from public.verify_certificate($1)',[token])).rows[0].learner_name,'Synthetic Public Learner')
  await db.exec('drop table pg_temp.organisations; drop table pg_temp.certificates')
 })
 const enquiryBody=(slug)=>({slug,company_name:'Synthetic Client',contact_name:'Synthetic Booker',email:'booker@example.test',course_name:'Synthetic Course',organisation_id:'ffffffff-ffff-4fff-8fff-ffffffffffff',booking_id:token,client_id:org,status:'converted'})
 const api=()=>loadTs('app/api/public-training-requests/route.ts',{'@/lib/server/database':{adminDatabase:()=>({
  rpc:async(name,args)=>{assert.equal(name,'get_public_organisation_by_slug');return {data:(await db.query('select * from public.get_public_organisation_by_slug($1)',[args.p_slug])).rows,error:null}},
  from:(table)=>{assert.equal(table,'training_requests');return {insert:async(values)=>{
    const columns=['organisation_id','company_name','contact_name','email','phone','course_name','preferred_date','learner_count','location','notes','status']
    await db.query(`insert into public.training_requests(${columns.join(',')}) values(${columns.map((_,i)=>'$'+(i+1)).join(',')})`,columns.map(column=>values[column]))
    return {data:null,error:null}
  }}},
 })}}).POST
 const submit=async(body)=>api()(new Request('https://example.test/api/public-training-requests',{method:'POST',body:JSON.stringify(body)}))
 it('resolves and submits both legacy and current links when the two slug values differ',async()=>{
  for(const slug of ['synthetic-public','synthetic-legacy']){
    await db.exec('set role anon')
    assert.equal((await db.query('select * from public.get_public_organisation_by_slug($1)',[slug])).rows[0].id,org)
    await admin(db);await db.exec('set role service_role')
    assert.equal((await submit(enquiryBody(slug))).status,200)
    await admin(db)
  }
  const rows=(await db.query('select organisation_id,status,booking_id,client_id from public.training_requests where organisation_id=$1',[org])).rows
  assert.equal(rows.length,2);assert.ok(rows.every(row=>row.organisation_id===org&&row.status==='new'&&row.booking_id===null&&row.client_id===null))
 })
 it('allows fresh atomic signup and subsequent link changes with public_slug remaining null',async()=>{
  const user='dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,'new-owner@example.test','{}')",[user])
  const fresh=(await db.query('select o.* from public.organisations o join public.profiles p on p.organisation_id=o.id where p.id=$1',[user])).rows[0]
  assert.notEqual(fresh.id,org);assert.equal(fresh.public_slug,null);assert.ok(fresh.public_request_slug);assert.equal(fresh.automatic_emails_enabled,false)
  await db.exec('set role anon')
  assert.equal((await db.query('select * from public.get_public_organisation_by_slug($1)',[fresh.public_request_slug])).rows[0].id,fresh.id)
  await admin(db);await db.exec('set role service_role')
  assert.equal((await submit(enquiryBody(fresh.public_request_slug))).status,200)
  await admin(db);await signIn(db,user)
  await db.query("update public.organisations set public_request_slug='Synthetic-New-Link' where id=$1",[fresh.id])
  await admin(db);await db.exec('set role anon')
  assert.equal((await db.query('select * from public.get_public_organisation_by_slug($1)',['Synthetic-New-Link'])).rows[0].id,fresh.id)
  assert.equal((await db.query('select * from public.get_public_organisation_by_slug($1)',[fresh.public_request_slug])).rows.length,0)
  await admin(db);await db.exec('set role service_role')
  assert.equal((await submit(enquiryBody('Synthetic-New-Link'))).status,200)
  await admin(db)
  assert.equal((await db.query('select public_slug from public.organisations where id=$1',[fresh.id])).rows[0].public_slug,null)
 })
 it('fails closed on cross-organisation slug collisions in both page lookup and enquiry submission',async()=>{
  const collision=(await db.query("insert into public.organisations(name,public_slug,public_request_slug) values('Synthetic Conflicting Provider','different-legacy','synthetic-legacy') returning id")).rows[0].id
  const before=(await db.query('select count(*)::int count from public.training_requests')).rows[0].count
  try{
    await db.exec('set role anon')
    assert.equal((await db.query('select * from public.get_public_organisation_by_slug($1)',['synthetic-legacy'])).rows.length,0)
    await admin(db);await db.exec('set role service_role')
    assert.equal((await submit(enquiryBody('synthetic-legacy'))).status,404)
    await admin(db)
    assert.equal((await db.query('select count(*)::int count from public.training_requests')).rows[0].count,before)
  }finally{await admin(db);await db.query('delete from public.organisations where id=$1',[collision])}
 })
 it('enforces global uniqueness, reuses the existing partial index and generates random UUID tokens',async()=>{
  const indices=(await db.query("select indexname from pg_indexes where schemaname='public' and tablename='certificates' and indexdef like '%UNIQUE%' and indexdef like '%(verification_id)%'")).rows
  assert.equal(indices.length,1);assert.equal(indices[0].indexname,'certificates_verification_id_unique')
  await assert.rejects(db.query("insert into public.organisations(name,public_slug) values('Duplicate','synthetic-legacy')"),/duplicate key/)
  await assert.rejects(db.query('insert into public.certificates(organisation_id,verification_id) values($1,$2)',[org,token]),/duplicate key/)
  const tokens=(await db.query('insert into public.certificates(organisation_id) select $1 from generate_series(1,20) returning verification_id',[org])).rows.map(row=>row.verification_id)
  assert.equal(new Set(tokens).size,20);assert.ok(tokens.every(value=>/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)))
  const {createCertificateVerificationId}=loadTs('lib/certificateVerification.ts');assert.match(createCertificateVerificationId(),/^[a-f0-9-]{36}$/)
  assert.equal((await db.query('select verification_id from public.certificates where id=$1',[certificate])).rows[0].verification_id,token)
 })
 it('reapplies the targeted migration without duplicate indexes or changed tokens',async()=>{
  await db.exec(await fs.readFile('supabase-sql/2026-12-02-public-rpc-hardening.sql','utf8'))
  assert.equal((await db.query('select verification_id from public.certificates where id=$1',[certificate])).rows[0].verification_id,token)
  assert.equal((await db.query("select count(*)::int count from pg_indexes where schemaname='public' and tablename='organisations' and indexdef like '%UNIQUE%' and indexdef like '%(public_slug)%'")).rows[0].count,1)
 })
 it('runs the consolidated read-only RPC preflight without returning customer rows',async()=>{
  const rows=(await db.query(await fs.readFile('supabase-sql/2026-12-02-public-rpc-preflight.sql','utf8'))).rows
  assert.equal(rows.filter(row=>row.status==='FAIL').length,0)
  assert.ok(rows.some(row=>row.check_type==='function definition'&&row.detail.definition))
 })
 it('passes the post-migration metadata, grants, index, independent-slug and automation checks',async()=>{
  const rows=(await db.query(await fs.readFile('supabase-sql/2026-12-02-public-rpc-post-migration-verification.sql','utf8'))).rows
  assert.ok(rows.length>=10);assert.equal(rows.filter(row=>row.status!=='PASS').length,0,JSON.stringify(rows))
  const slugs=rows.find(row=>row.object_name==='independent slug fields')
  assert.ok(slugs.detail.different_or_missing_slug_rows>0);assert.equal(slugs.detail.slug_copy_required,false)
 })
})
