import assert from 'node:assert/strict'
import { before, after, describe, it } from 'node:test'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { isolatedDatabase, signIn, admin } from './support/isolatedDatabase.mjs'
import { loadTs } from './support/phaseOneHarness.mjs'
import { migrationSevenFiles } from './support/administrateFixtures.mjs'

describe('real isolated PostgreSQL migrations and business invariants', () => {
  let db, orgA, orgB
  const userA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', userB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const row = (key, data, fingerprint = 'a'.repeat(64)) => ({ key, row: 2, data, fingerprint })
  const call = async (kind, rows, request = randomUUID()) => (await db.query('select public.whiteleaf_import_batch($1,$2::jsonb,$3::uuid) as result', [kind, JSON.stringify(rows), request])).rows[0].result
  before(async () => {
    db = await isolatedDatabase()
    await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3::jsonb),($4,$5,$6::jsonb)',
      [userA, 'owner-a@example.test', JSON.stringify({ organisation_id: userB, role: 'administrator' }), userB, 'owner-b@example.test', '{}'])
    const profiles = (await db.query('select id,organisation_id from public.profiles order by id')).rows
    orgA = profiles[0].organisation_id; orgB = profiles[1].organisation_id
  })
  after(async () => { if (db) await db.close() })
  it('creates independent complete accounts atomically, ignores untrusted membership metadata, and defaults automation off', async () => {
    assert.notEqual(orgA, orgB)
    const result = (await db.query('select o.id,o.automatic_emails_enabled,o.timezone,o.public_request_slug,(select count(*)::int from public.joining_instruction_templates j where j.organisation_id=o.id) templates from public.organisations o')).rows
    assert.equal(result.length, 2)
    for (const org of result) { assert.equal(org.automatic_emails_enabled, false); assert.equal(org.timezone, 'Europe/London'); assert.equal(org.templates, 1); assert.match(org.public_request_slug, /^training-[a-f0-9]{32}$/) }
  })
  it('enforces RLS, profile immutability, automation controls and dangerous grant revocation', async () => {
    await signIn(db, userA)
    assert.equal((await db.query('select * from public.organisations')).rows.length, 1)
    await assert.rejects(db.query('update public.profiles set organisation_id=$1 where id=$2', [orgB, userA]), /cannot be self-assigned/)
    await assert.rejects(db.query('update public.organisations set automatic_emails_enabled=true where id=$1', [orgA]), /trusted server/)
    await assert.rejects(db.exec('truncate public.clients'), /permission denied/)
    await assert.rejects(db.query('insert into public.clients(organisation_id,name) values($1,$2)', [orgB, 'Synthetic foreign client']), /row-level security/)
    assert.equal((await db.query('select * from public.profiles')).rows.length, 1)
  })
  it('imports valid client rows despite another failed row and repeats safely', async () => {
    const payload = [row('account:1', { company: 'Synthetic School', name: 'Office', email: 'office@example.test', address: 'Synthetic address' }), row('account:bad', { company: '' })]
    const first = await call('clients', payload)
    assert.deepEqual(first.map((r) => r.status), ['created', 'error'])
    assert.equal(first[1].code, 'CLIENT_NAME_REQUIRED')
    const retry = await call('clients', [payload[0]])
    assert.equal(retry[0].status, 'already_imported')
    assert.equal((await db.query('select * from public.clients')).rows.length, 1)
    const changed = await call('clients', [row('account:1', { company: 'Changed' })])
    assert.equal(changed[0].code, 'SOURCE_CHANGED_REVIEW')
  })
  it('allows distinct delegates with a shared email and links each to the right client', async () => {
    const result = await call('delegates', [row('contact:1', { full_name: 'Synthetic Learner One', email: 'office@example.test', client_key: 'account:1' }), row('contact:2', { full_name: 'Synthetic Learner Two', email: 'office@example.test', client_key: 'account:1' })])
    assert.deepEqual(result.map((r) => r.status), ['created','created'])
    assert.equal((await db.query('select * from public.delegates')).rows.length, 2)
  })
  it('imports one booking with actual non-consecutive sessions and no invented price', async () => {
    await call('courses', [row('course:1', { name: 'Synthetic First Aid', code: 'QA', duration_days: 2 })])
    const payload = row('event:1', { course_name: 'Synthetic First Aid', course_key: 'course:1', course_delivery_type: 'private', client_key: 'account:1', client_name: 'Synthetic School', status: 'scheduled',
      sessions: [{ session_date: '2027-01-04', start_time: '09:00', end_time: '17:00' }, { session_date: '2027-01-11', start_time: '09:00', end_time: '17:00' }] })
    const result = await call('bookings', [payload]); assert.equal(result[0].status, 'created'); assert.equal(result[0].sessions_created, 2)
    const booking = (await db.query('select * from public.bookings')).rows[0]
    assert.equal(new Date(booking.date).toISOString().slice(0,10), '2027-01-04'); assert.equal(new Date(booking.end_date).toISOString().slice(0,10), '2027-01-11'); assert.equal(booking.price, null); assert.equal(booking.billing_review_required, true)
    assert.equal((await call('bookings', [payload]))[0].status, 'already_imported')
    assert.equal((await db.query('select * from public.booking_sessions')).rows.length, 2)
  })
  it('rolls back the whole parent booking when a later session fails', async () => {
    const result = await call('bookings', [row('event:bad', { course_name: 'Synthetic Bad Session', course_key: 'course:1', course_delivery_type: 'public', sessions: [
      { session_date: '2027-02-01', start_time: '09:00', end_time: '17:00' }, { session_date: 'invalid', start_time: '09:00', end_time: '17:00' },
    ] })])
    assert.equal(result[0].status, 'error')
    assert.equal((await db.query('select * from public.bookings')).rows.length, 1)
    assert.equal((await db.query('select * from public.booking_sessions')).rows.length, 2)
  })
  it('preserves multiple registrations while matching repeated session enrolments without duplicate links', async () => {
    const rows = [row('registration:1', { booking_key: 'event:1', booking_fingerprint: 'a'.repeat(64), delegate_key: 'contact:1', attendance_status: 'present', result_status: 'passed' }),
      row('registration:2', { booking_key: 'event:1', booking_fingerprint: 'a'.repeat(64), delegate_key: 'contact:2' }),
      row('registration:child-copy', { booking_key: 'event:1', booking_fingerprint: 'a'.repeat(64), delegate_key: 'contact:1' })]
    const result = await call('registrations', rows)
    assert.deepEqual(result.map((r) => r.status), ['created','created','matched'])
    const links = (await db.query('select * from public.booking_delegates')).rows
    assert.equal(links.length, 2)
    for (const link of links) { assert.equal(link.attendance_status, 'not_marked'); assert.equal(link.result_status, 'not_assessed'); assert.equal(link.unit_price, null) }
  })
  it('keeps historical invoices separate from live debt and reserves their numbers', async () => {
    const result = await call('historical_invoices', [row('invoice:1', { source_id: 'synthetic-invoice', source_number: 'QA-OLD-1', invoice_date: '2026-10-01', client_key: 'account:1', source_status: 'Final', gross_total: 120, net_total: 100, tax_total: 20 })])
    assert.equal(result[0].status, 'created')
    const history = (await db.query('select * from public.historical_invoices')).rows[0]
    assert.equal(history.payment_status, 'unknown'); assert.equal((await db.query('select * from public.invoices')).rows.length, 0)
    await assert.rejects(db.query("insert into public.invoices(organisation_id,invoice_number,status) values($1,'QA-OLD-1','draft')", [orgA]), /reserved/)
  })
  it('does not cross workspace boundaries and protects mappings from direct forged writes', async () => {
    await call('historical_invoices', [row('invoice:numeric', { source_id:'synthetic-number',source_number:'5001',invoice_date:'2026-10-01',source_status:'Final',gross_total:1 })])
    assert.equal((await db.query('select public.whiteleaf_next_invoice_number() as number')).rows[0].number,'INV-5002')
    await signIn(db, userB)
    assert.equal((await db.query('select public.whiteleaf_next_invoice_number() as number')).rows[0].number,'INV-0001')
    assert.equal((await db.query('select * from public.clients')).rows.length, 0)
    const result = await call('delegates', [row('foreign', { full_name: 'Synthetic Stranger', client_key: 'account:1' })])
    assert.equal(result[0].code, 'CLIENT_DEPENDENCY_NOT_IMPORTED')
    await assert.rejects(db.query("insert into public.migration_records(organisation_id,kind,source_key,destination_id,source_fingerprint,payload_hash) values($1,'clients','forged',$2,'x','x')", [orgB, randomUUID()]), /permission denied/)
  })
  it('caches exact batch retries but rejects a reused request ID with different content', async () => {
    await signIn(db, userA)
    const id = randomUUID(), rows = [row('account:1', { company: 'Synthetic School', name: 'Office', email: 'office@example.test', address: 'Synthetic address' })]
    assert.deepEqual(await call('clients', rows, id), await call('clients', rows, id))
    await assert.rejects(call('clients', [row('other', { company: 'Other' })], id), /DIFFERENT_PAYLOAD/)
  })
  it('freezes invoice financial data but allows attendance and payment correction', async () => {
    const booking = (await db.query('select id from public.bookings')).rows[0].id
    const invoice = (await db.query("insert into public.invoices(organisation_id,booking_id,invoice_number,amount,vat_rate,vat_amount,total_amount,recipient_name,recipient_email,status) values($1,$2,'INV-QA-1',100,20,20,120,'Synthetic School','office@example.test','draft') returning id", [orgA, booking])).rows[0].id
    await db.query('update public.booking_delegates set invoice_id=$1 where booking_id=$2', [invoice, booking])
    await db.query('update public.invoices set secured_at=now(),sent_at=now(),status=$2 where id=$1', [invoice,'sent'])
    const snapshot = (await db.query('select secured_snapshot from public.invoices where id=$1',[invoice])).rows[0].secured_snapshot
    assert.equal(snapshot.course_sessions.length, 2)
    await assert.rejects(db.query('update public.invoices set amount=999 where id=$1',[invoice]), /cannot be changed/)
    await db.query("update public.booking_delegates set attendance_status='present',result_status='passed' where booking_id=$1",[booking])
    await db.query("update public.invoices set status='paid',paid_at=now() where id=$1",[invoice])
    await db.query('select public.correct_invoice_payment($1)',[invoice])
    const corrected = (await db.query('select * from public.invoices where id=$1',[invoice])).rows[0]
    assert.equal(corrected.status,'sent'); assert.equal(corrected.paid_at,null); assert.ok(corrected.secured_at); assert.deepEqual(corrected.secured_snapshot,snapshot)
    await assert.rejects(db.query('update public.booking_delegates set unit_price=1 where booking_id=$1',[booking]), /cannot be changed/)
    await admin(db)
  })
  it('keeps distinct source IDs separate even when client/contact details are identical', async () => {
    await signIn(db,userB)
    const clientData = { company:'Synthetic Identical Accounts',name:'Office',email:'shared@example.test',address:'Synthetic address' }
    const clients = await call('clients',[row('id:qa-a',clientData),row('id:qa-b',clientData)])
    assert.deepEqual(clients.map((item) => item.status),['created','created'])
    const stored = (await db.query('select id from public.clients')).rows
    assert.equal(stored.length,2); assert.notEqual(stored[0].id,stored[1].id)
    const personData = { full_name:'Synthetic Same Name',email:'shared@example.test',client_key:'id:qa-a' }
    const people = await call('delegates',[row('id:qa-person-a',personData),row('id:qa-person-b',personData)])
    assert.deepEqual(people.map((item) => item.status),['created','created'])
    assert.equal((await db.query('select id from public.delegates')).rows.length,2)
    assert.equal((await call('delegates',[row('id:qa-person-a',personData)]))[0].status,'already_imported')
  })
  it('stores tax point and finalisation separately without inventing an invoice creation date or payment', async () => {
    const result = await call('historical_invoices',[row('id:qa-taxpoint',{ source_id:'qa-taxpoint',source_number:'QA-TAXPOINT',tax_point_date:'2027-01-05',source_date_basis:'tax_point',date_finalised:'2027-01-05T12:15:00',source_status:'Final',gross_total:120,net_total:100,tax_total:20 })])
    assert.equal(result[0].status,'created')
    const stored = (await db.query("select invoice_date,tax_point_date::text,reference_date::text,date_finalised::text,source_date_basis,payment_status from public.historical_invoices where source_id='qa-taxpoint'")).rows[0]
    assert.equal(stored.invoice_date,null); assert.equal(stored.tax_point_date,'2027-01-05'); assert.equal(stored.reference_date,'2027-01-05')
    assert.equal(stored.date_finalised,'2027-01-05 12:15:00'); assert.equal(stored.payment_status,'unknown'); assert.equal(stored.source_date_basis,'tax_point')
    await admin(db)
  })
  it('resumes by an exported encoded alias without merging distinct IDs or crossing organisations', async () => {
    await signIn(db,userB)
    const data = { company:'Synthetic Alias Account',name:'Contact' }
    const original = { ...row('id:qa-numeric',data),aliases:['id:qa-numeric','id:qa-encoded'] }
    assert.equal((await call('clients',[original]))[0].status,'created')
    assert.equal((await call('clients',[{ ...row('id:qa-encoded',data),aliases:['id:qa-encoded'] }]))[0].status,'already_imported')
    assert.equal((await db.query("select count(*)::int as count from public.clients where company='Synthetic Alias Account'")).rows[0].count,1)
    await assert.rejects(db.query("select public.whiteleaf_migration_destination($1,'clients','id:qa-encoded')",[orgB]),/permission denied/)
    await signIn(db,userA)
    assert.equal((await call('delegates',[row('id:qa-foreign-person',{ full_name:'Synthetic Person',client_key:'id:qa-encoded' })]))[0].code,'CLIENT_DEPENDENCY_NOT_IMPORTED')
    await admin(db)
  })
  it('reserves multiple places idempotently, invoices them and names one without changing financial history', async () => {
    await signIn(db,userA)
    const booking=(await db.query("insert into public.bookings(organisation_id,course_name,course_delivery_type,date,end_date) values($1,'Synthetic Reserved Course','public','2027-03-01','2027-03-01') returning id",[orgA])).rows[0].id
    const client=(await db.query('select id from public.clients limit 1')).rows[0].id
    const request=randomUUID()
    const reserve=async()=> (await db.query("select public.reserve_booking_places($1,2,$2,$3,'Synthetic Booker','booker@example.test',null,50) as ids",[booking,request,client])).rows[0].ids
    const before=(await db.query('select count(*)::int count from public.delegates')).rows[0].count
    await assert.rejects(db.query("insert into public.delegates(organisation_id,full_name) values($1,'Unnamed Delegate')",[orgA]),/reserved booking place/)
    const places=await reserve();assert.equal(places.length,2);assert.deepEqual(await reserve(),places)
    await assert.rejects(db.query("select public.assign_booking_place($1,null,'Unnamed Delegate',null,null)",[places[0]]),/actual delegate name/)
    assert.equal((await db.query('select count(*)::int count from public.delegates')).rows[0].count,before)
    const invoice=(await db.query("insert into public.invoices(organisation_id,booking_id,invoice_number,amount,total_amount,status) values($1,$2,'QA-RESERVED',100,100,'draft') returning id",[orgA,booking])).rows[0].id
    await db.query('update public.booking_delegates set invoice_id=$1 where booking_id=$2',[invoice,booking])
    await db.query('update public.invoices set secured_at=now() where id=$1',[invoice])
    const snapshot=(await db.query('select secured_snapshot from public.invoices where id=$1',[invoice])).rows[0].secured_snapshot
    assert.equal(snapshot.line_items.length,2);assert.ok(snapshot.line_items.every(line=>line.description.includes('Unnamed Delegate')))
    await assert.rejects(db.query("insert into public.certificates(organisation_id,booking_id,learner_name) values($1,$2,'Unnamed Delegate')",[orgA,booking]),/named delegate/)
    await db.query("update public.booking_delegates set attendance_status='present',result_status='passed',attendance_notes='Synthetic register note' where id=$1",[places[0]])
    const named=(await db.query("select (public.assign_booking_place($1,null,'Synthetic Actual Learner','learner@example.test',null)).*",[places[0]])).rows[0]
    assert.equal(named.id,places[0]);assert.equal(named.invoice_id,invoice);assert.equal(Number(named.unit_price),50);assert.ok(named.delegate_id)
    assert.equal(named.attendance_status,'present');assert.equal(named.result_status,'passed');assert.equal(named.attendance_notes,'Synthetic register note')
    assert.deepEqual((await db.query('select secured_snapshot from public.invoices where id=$1',[invoice])).rows[0].secured_snapshot,snapshot)
    await assert.rejects(db.query('update public.booking_delegates set unit_price=51 where id=$1',[places[0]]),/cannot be changed/)
    await signIn(db,userB)
    await assert.rejects(db.query("select public.assign_booking_place($1,null,'Foreign Learner',null,null)",[places[1]]),/PLACE_NOT_AUTHORISED/)
    await admin(db)
  })
  it('imports distinct unnamed source registrations without merging and keeps their identity after naming', async () => {
    await signIn(db,userA)
    const data={booking_key:'event:1',booking_fingerprint:'a'.repeat(64),delegate_key:null,is_unnamed:true,client_key:'account:1',unit_price:25}
    const rows=[row('id:reserved-a',{...data,source_registration_id:'qa-reserved-a'}),row('id:reserved-b',{...data,source_registration_id:'qa-reserved-b'})]
    assert.deepEqual((await call('registrations',rows)).map(item=>item.status),['created','created'])
    const links=(await db.query("select * from public.booking_delegates where source_registration_id like 'qa-reserved-%' order by source_registration_id")).rows
    assert.equal(links.length,2);assert.ok(links.every(link=>link.delegate_id===null))
    await db.query("select public.assign_booking_place($1,null,'Synthetic Imported Place Learner',null,null)",[links[0].id])
    assert.deepEqual((await call('registrations',rows)).map(item=>item.status),['already_imported','already_imported'])
    const preserved=(await db.query('select * from public.booking_delegates where id=$1',[links[0].id])).rows[0]
    assert.equal(preserved.source_registration_id,'qa-reserved-a');assert.equal(Number(preserved.unit_price),25);assert.ok(preserved.delegate_id)
    await assert.rejects(db.query('update public.booking_delegates set source_registration_id=null where id=$1',[links[0].id]),/cannot be changed/)
    await admin(db)
  })
  it('imports catalogue defaults and trainer identities, repeats safely and preserves issued certificates', async () => {
    await signIn(db,userA)
    const payload={name:'Synthetic Catalogue Course',code:'CAT-QA',duration_days:1,default_start_time:'09:00',default_end_time:'16:00',timezone:'Europe/London',price:null,default_price:null,certificate_validity_years:1,capacity:12,catalogue_status:'archived',notes:'Synthetic description',certificate_text_1:'Synthetic wording'}
    const course={...row('id:qa-catalogue',payload),aliases:['id:qa-catalogue','id:qa-encoded-catalogue']}
    const first=(await call('courses',[course]))[0];assert.equal(first.status,'created')
    assert.equal((await call('courses',[course]))[0].status,'already_imported')
    assert.equal((await call('courses',[{...course,key:'id:qa-encoded-catalogue'}]))[0].status,'already_imported')
    const stored=(await db.query('select * from public.course_templates where id=$1',[first.destination_id])).rows[0]
    assert.equal(stored.default_price,null);assert.equal(stored.certificate_validity_years,1);assert.equal(stored.catalogue_status,'archived');assert.equal(stored.default_start_time,'09:00:00');assert.equal(stored.capacity,12)
    assert.equal(Object.hasOwn(stored,'price'),false)
    const trainerPayload={name:'Synthetic Catalogue Trainer',email:'trainer@example.test',phone:'012345',notes:'Synthetic notes',catalogue_status:'inactive'}
    const trainer=(await call('trainers',[row('id:qa-trainer',trainerPayload)]))[0];assert.equal(trainer.status,'created')
    assert.equal((await call('trainers',[row('id:qa-trainer',trainerPayload)]))[0].status,'already_imported')
    const booking=(await call('bookings',[row('id:qa-catalogue-event',{course_name:payload.name,course_key:'id:qa-encoded-catalogue',trainer_key:'id:qa-trainer',course_delivery_type:'public',sessions:[{session_date:'2028-02-29',start_time:'10:00',end_time:'15:00'}]})]))[0]
    assert.equal(booking.status,'created')
    const saved=(await db.query('select * from public.bookings where id=$1',[booking.destination_id])).rows[0]
    assert.equal(saved.course_template_id,first.destination_id);assert.equal(saved.trainer_id,trainer.destination_id);assert.equal(saved.start_time,'10:00:00')
    const existing=(await db.query('select id,expiry_date from public.certificates')).rows
    await db.query('update public.course_templates set certificate_validity_years=3 where id=$1',[first.destination_id])
    assert.deepEqual((await db.query('select id,expiry_date from public.certificates')).rows,existing)
    assert.equal((await call('courses',[{...course,data:{...payload,certificate_validity_years:2}}]))[0].code,'SOURCE_CHANGED_REVIEW')
    assert.equal((await call('trainers',[row('id:qa-other-trainer',trainerPayload)]))[0].status,'created')
    await signIn(db,userB)
    assert.equal((await db.query('select * from public.course_templates where id=$1',[first.destination_id])).rows.length,0)
    assert.equal((await call('bookings',[row('id:qa-foreign-event',{course_name:payload.name,course_key:'id:qa-encoded-catalogue',course_delivery_type:'public',sessions:[{session_date:'2028-02-29',start_time:'10:00',end_time:'15:00'}]})]))[0].code,'BOOKING_DEPENDENCY_NOT_IMPORTED')
    await admin(db)
  })
  it('executes a complete synthetic seven-report plan in dependency order with automation off', async () => {
    await admin(db)
    const userC='cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3::jsonb)',[userC,'catalogue-test@example.test','{}'])
    await signIn(db,userC)
    const initialTrainers=(await db.query('select count(*)::int count from public.trainers')).rows[0].count
    const {buildAdministratePlan,migrationImportableRows,MIGRATION_ORDER}=loadTs('lib/administrateMigration.ts')
    const plan=await buildAdministratePlan(migrationSevenFiles())
    assert.equal(plan.rows.filter(item=>item.errors.length).length,0)
    for(const kind of MIGRATION_ORDER){
      const result=await call(kind,migrationImportableRows(plan).filter(item=>item.kind===kind))
      assert.ok(result.every(item=>item.status==='created'),JSON.stringify(result))
    }
    assert.equal((await db.query('select count(*)::int count from public.course_templates')).rows[0].count,1)
    assert.equal((await db.query('select count(*)::int count from public.trainers')).rows[0].count,initialTrainers+1)
    assert.equal((await db.query('select count(*)::int count from public.booking_delegates')).rows[0].count,2)
    assert.equal((await db.query('select count(*)::int count from public.booking_sessions')).rows[0].count,2)
    assert.equal((await db.query('select count(*)::int count from public.historical_invoices')).rows[0].count,1)
    assert.equal((await db.query('select automatic_emails_enabled from public.organisations')).rows[0].automatic_emails_enabled,false)
    await admin(db)
  })
  it('preserves existing default prices and optional legacy prices without inventing new prices', async () => {
    const seedOrg='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    const isolated=await isolatedDatabase({beforeMigrations:async(database)=>{
      await database.exec('alter table public.course_templates alter column default_price set not null; alter table public.course_templates alter column default_price set default 0; alter table public.course_templates add column price numeric')
      await database.exec('alter table public.booking_delegates alter column unit_price set default 0')
      await database.query("insert into public.organisations(id,name) values($1,'Synthetic pricing workspace')",[seedOrg])
      await database.query("insert into public.course_templates(organisation_id,name,code,default_price,price,default_duration,certificate_validity_years,duration_days,default_start_time,default_end_time) values($1,'Synthetic Existing Price','EXISTING',97.50,233.50,'2 days (existing)',5,2,'09:30','17:45')",[seedOrg])
      const seedBooking=(await database.query("insert into public.bookings(organisation_id,course_name,course_delivery_type,date) values($1,'Synthetic Existing Price','public','2027-01-01') returning id",[seedOrg])).rows[0].id
      await database.query('insert into public.booking_delegates(organisation_id,booking_id,delegate_id,unit_price) values($1,$2,null,87.50)',[seedOrg,seedBooking])
    }})
    try {
      const existing=(await isolated.query("select default_price,price,default_duration,certificate_validity_years,duration_days,default_start_time,default_end_time from public.course_templates where code='EXISTING'")).rows[0]
      assert.equal(Number(existing.default_price),97.5);assert.equal(Number(existing.price),233.5)
      assert.equal(existing.default_duration,'2 days (existing)');assert.equal(existing.certificate_validity_years,5)
      assert.equal(existing.duration_days,2);assert.equal(existing.default_start_time,'09:30:00');assert.equal(existing.default_end_time,'17:45:00')
      assert.equal(Number((await isolated.query('select unit_price from public.booking_delegates where organisation_id=$1',[seedOrg])).rows[0].unit_price),87.5)
      await isolated.query("insert into auth.users(id,email,raw_user_meta_data) values($1,'pricing@example.test','{}')",[userA])
      await signIn(isolated,userA)
      const payload=[row('course:unknown',{name:'Synthetic Unknown Price',code:'UNKNOWN',duration_days:1,default_price:null}),row('course:known',{name:'Synthetic Supplied Price',code:'KNOWN',duration_days:1,default_price:125.5})]
      const results=(await isolated.query('select public.whiteleaf_import_batch($1,$2::jsonb,$3::uuid) result',['courses',JSON.stringify(payload),randomUUID()])).rows[0].result
      assert.ok(results.every(item=>item.status==='created'))
      const prices=(await isolated.query('select code,default_price from public.course_templates order by code')).rows
      assert.equal(Number(prices.find(item=>item.code==='KNOWN').default_price),125.5)
      assert.equal(prices.find(item=>item.code==='UNKNOWN').default_price,null)
      const currentOrg=(await isolated.query('select organisation_id from public.profiles where id=$1',[userA])).rows[0].organisation_id
      const publicBooking=(await isolated.query("insert into public.bookings(organisation_id,course_name,course_delivery_type,date) values($1,'Synthetic Unknown Place Prices','public','2027-02-01') returning id",[currentOrg])).rows[0].id
      await isolated.query('select public.reserve_booking_places($1,2,$2)',[publicBooking,randomUUID()])
      const unknownPlaces=(await isolated.query('select delegate_id,unit_price from public.booking_delegates where booking_id=$1',[publicBooking])).rows
      assert.equal(unknownPlaces.length,2);assert.ok(unknownPlaces.every(place=>place.delegate_id===null&&place.unit_price===null))
      const metadata=await isolated.query(await fs.readFile('supabase-sql/2026-12-02-course-pricing-schema-review.sql','utf8'))
      assert.ok(metadata.rows.some(item=>item.object_name==='default_price'))
    } finally {await isolated.close()}
  })
  it('reproduces the live nullable delegate and NOT NULL unit-price schema before migration, preserving its keys', async()=>{
    let before
    const isolated=await isolatedDatabase({beforeMigrations:async(database)=>{
      before=(await database.query("select table_name,column_name,is_nullable,data_type from information_schema.columns where table_schema='public' and ((table_name='booking_delegates' and column_name in('delegate_id','unit_price')) or (table_name='course_templates' and column_name in('default_duration','certificate_validity_years','default_price','price')))")).rows
    }})
    try {
      assert.equal(before.find(column=>column.column_name==='delegate_id').is_nullable,'YES')
      assert.equal(before.find(column=>column.column_name==='unit_price').is_nullable,'NO')
      assert.equal(before.find(column=>column.column_name==='default_price').data_type,'numeric')
      assert.equal(before.find(column=>column.column_name==='default_duration').data_type,'text')
      assert.equal(before.find(column=>column.column_name==='certificate_validity_years').data_type,'integer')
      assert.ok(!before.some(column=>column.column_name==='price'))
      const nullable=(await isolated.query("select is_nullable from information_schema.columns where table_schema='public' and table_name='booking_delegates' and column_name='unit_price'")).rows[0].is_nullable
      assert.equal(nullable,'YES')
      const constraints=(await isolated.query("select contype,pg_get_constraintdef(oid) definition from pg_constraint where conrelid='public.booking_delegates'::regclass and contype in('p','u')")).rows
      assert.ok(constraints.some(row=>row.contype==='p'&&row.definition==='PRIMARY KEY (id)'))
      assert.ok(constraints.some(row=>row.contype==='u'&&row.definition==='UNIQUE (booking_id, delegate_id)'))
    }finally{await isolated.close()}
  })
  it('runs the rollout preflight and verification queries without failures', async () => {
    for (const file of ['supabase-sql/2026-12-01-whiteleaf-preflight.sql','supabase-sql/2026-12-01-whiteleaf-verification.sql','supabase-sql/2026-12-02-reserved-places-preflight.sql','supabase-sql/2026-12-02-catalogue-preflight.sql']) {
      const result = await db.query(await fs.readFile(file,'utf8'))
      assert.equal(result.rows.filter((row) => row.status === 'FAIL').length,0,file)
    }
  })
})
