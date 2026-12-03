import assert from 'node:assert/strict'
import {describe,it} from 'node:test'
import {loadTs} from './support/phaseOneHarness.mjs'
import {csv,migrationFiles} from './support/administrateFixtures.mjs'
const {buildAdministratePlan,migrationImportableRows,identifyAdministrateReport}=loadTs('lib/administrateMigration.ts')
const courseHeaders=['Code','Title','Encoded ID','Days','Default Start Time','Default End Time','Course Summary','Certificate Text 1','Certificate Text 2','Status','Default Price','Capacity']
const files=()=>({...migrationFiles(),
 events:migrationFiles().events.replaceAll('course-1','64'),
 catalogue:csv(courseHeaders,[['QA','Synthetic First Aid',Buffer.from('CourseTemplate:64').toString('base64'),'','','','Synthetic description','Synthetic qualification','Synthetic text','archived','','12'],['QB','Synthetic Second',Buffer.from('CourseTemplate:65').toString('base64'),'2','09:30','16:30','','','','active','125.50','10'],['QC','Synthetic Third',Buffer.from('CourseTemplate:66').toString('base64'),'3','10:00','17:00','','','','','','']]),
 trainers:csv(['ID','Name','Email','Home Telephone Number','Status','Notes'],[['trainer-1','Synthetic Trainer','trainer@example.test','012345','inactive','Synthetic trainer notes']])})
describe('seven-report catalogue and trainer migration',()=>{
 it('identifies actual new report headers and imports one template per stable ID',async()=>{
  const input=files();assert.equal(identifyAdministrateReport(input.catalogue),'catalogue');assert.equal(identifyAdministrateReport(input.trainers),'trainers')
  const plan=await buildAdministratePlan(input),courses=plan.rows.filter(r=>r.kind==='courses'),trainers=plan.rows.filter(r=>r.kind==='trainers')
  assert.equal(courses.length,3);assert.equal(trainers.length,1);assert.equal(plan.rows.filter(r=>r.errors.length).length,0)
  assert.deepEqual(Array.from(courses,r=>r.data.certificate_validity_years),[1,1,3])
  assert.equal(courses[0].key,'id:64');assert.ok(courses[0].aliases.includes('id:'+Buffer.from('CourseTemplate:64').toString('base64')))
  const booking=plan.rows.find(r=>r.kind==='bookings');assert.equal(booking.data.course_key,'id:64');assert.equal(booking.data.trainer_key,'id:trainer-1')
  assert.equal(booking.data.sessions[0].start_time,'09:00:00');assert.equal(booking.data.sessions[1].end_time,'17:00:00')
 })
 it('defaults only missing template values, retains supplied data and never invents price',async()=>{
  const plan=await buildAdministratePlan(files()),courses=plan.rows.filter(r=>r.kind==='courses')
  assert.equal(courses[0].data.duration_days,1);assert.equal(courses[0].data.default_start_time,'09:00');assert.equal(courses[0].data.default_end_time,'16:00');assert.equal(courses[0].data.timezone,'Europe/London')
  assert.equal(courses[0].data.default_price,null);assert.equal(courses[0].data.notes,'Synthetic description');assert.equal(courses[0].data.capacity,12);assert.equal(courses[0].data.catalogue_status,'archived')
  assert.equal(courses[1].data.duration_days,2);assert.equal(courses[1].data.default_start_time,'09:30');assert.equal(courses[1].data.default_price,125.5);assert.equal(courses[2].data.catalogue_status,'unknown')
  const trainer=plan.rows.find(r=>r.kind==='trainers');assert.equal(trainer.data.email,'trainer@example.test');assert.equal(trainer.data.phone,'012345');assert.equal(trainer.data.notes,'Synthetic trainer notes');assert.equal(trainer.data.catalogue_status,'inactive')
 })
 it('preserves distinct source IDs even with identical names and flags ambiguous event trainers',async()=>{
  const input=files();input.trainers+='\r\n'+csv(['unused'],[['trainer-2','Synthetic Trainer','other@example.test','','','']]).split('\r\n')[1]
  const plan=await buildAdministratePlan(input)
  assert.equal(migrationImportableRows(plan).filter(r=>r.kind==='trainers').length,2)
  assert.ok(plan.rows.find(r=>r.kind==='bookings').errors.includes('EVENT_TRAINER_AMBIGUOUS_OR_MISSING'))
 })
 it('skips identical catalogue rows and fails conflicting identifiers or malformed durations',async()=>{
  const input=files();input.catalogue+='\r\n'+input.catalogue.split('\r\n')[1]
  let plan=await buildAdministratePlan(input);assert.equal(plan.rows.filter(r=>r.kind==='courses'&&r.duplicate).length,1)
  input.catalogue=input.catalogue.replace('"2","09:30"','"invalid","09:30"')
  plan=await buildAdministratePlan(input);assert.ok(plan.rows.some(r=>r.errors.includes('INVALID_COURSE_DURATION')))
 })
 it('preserves and warns on zero-length supplied defaults instead of altering actual sessions',async()=>{
  const input=files();input.catalogue=input.catalogue.replace('"2","09:30","16:30"','"2","00:00","00:00"')
  const plan=await buildAdministratePlan(input),course=plan.rows.find(r=>r.key==='id:65')
  assert.equal(course.data.default_start_time,'00:00');assert.ok(course.warnings.includes('COURSE_DEFAULT_TIME_RANGE_REQUIRES_REVIEW'))
  assert.equal(plan.rows.find(r=>r.kind==='bookings').data.sessions[0].start_time,'09:00:00')
 })
})
