import assert from 'node:assert/strict'
import {describe,it} from 'node:test'
import {loadTs} from './support/phaseOneHarness.mjs'
const {findBookingCourse,certificateValidityYears,addCertificateCalendarYears}=loadTs('lib/courseCertificateValidity.ts')
const {getComputedCertificateStatus}=loadTs('lib/certificateStatus.ts')
describe('per-course certificate validity',()=>{
  it('prefers the stable course identity over duplicate course names',()=>{
    const courses=[{id:'standard',name:'Same name',certificate_validity_years:3},{id:'exception',name:'Same name',certificate_validity_years:1}]
    assert.equal(findBookingCourse({course_template_id:'exception',course_name:'Same name'},courses).id,'exception')
    assert.equal(findBookingCourse({course_name:'Same name'},courses),null)
    assert.equal(findBookingCourse({course_template_id:'missing',course_name:'Same name'},courses),null)
    assert.equal(certificateValidityYears(courses[1],{validity_years:3}),1)
  })
  it('uses editable course validity for new calculations without mutating issued certificates',()=>{
    const course={certificate_validity_years:3},issued={issue_date:'2026-12-02',expiry_date:'2027-12-02'}
    assert.equal(addCertificateCalendarYears(issued.issue_date,certificateValidityYears(course,null)),'2029-12-02')
    course.certificate_validity_years=2
    assert.equal(addCertificateCalendarYears(issued.issue_date,certificateValidityYears(course,null)),'2028-12-02')
    assert.equal(issued.expiry_date,'2027-12-02')
    assert.equal(certificateValidityYears(null,{pdf_design:'whiteleaf-v1',validity_years:0}),0)
  })
  it('adds calendar years in UTC and clamps leap day to the last day of February',()=>{
    assert.equal(addCertificateCalendarYears('2028-02-29',1),'2029-02-28')
    assert.equal(addCertificateCalendarYears('2028-02-29',3),'2031-02-28')
    assert.equal(addCertificateCalendarYears('2028-02-29',4),'2032-02-29')
    assert.equal(addCertificateCalendarYears('2026-03-29',3),'2029-03-29')
    assert.equal(addCertificateCalendarYears('2026-12-02',0),'')
    assert.throws(()=>addCertificateCalendarYears('2027-02-29',1),/Invalid/)
    assert.throws(()=>certificateValidityYears({certificate_validity_years:-1},null),/validity/)
  })
  it('keeps a leap-adjusted certificate valid on its expiry date and expires it the next day',()=>{
    const certificate={status:'valid',expiry_date:addCertificateCalendarYears('2028-02-29',1)}
    assert.equal(getComputedCertificateStatus(certificate,new Date(2029,1,28,23,59)),'valid')
    assert.equal(getComputedCertificateStatus(certificate,new Date(2029,2,1,0,0)),'expired')
  })
})
