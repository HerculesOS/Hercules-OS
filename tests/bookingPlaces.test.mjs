import assert from 'node:assert/strict'
import { describe,it } from 'node:test'
import { loadTs,businessHarness,fixture,ids } from './support/phaseOneHarness.mjs'
const { bookingPlaceRows }=loadTs('lib/bookingPlaces.ts')
const { isCertificateEligible,getBulkCertificateGenerationSummary }=loadTs('lib/attendanceRegister.ts')
const { publicBookingRecipients }=loadTs('lib/publicBookingRecipients.ts')
const { getPublicBookingPricingSummary,getPublicDelegateInvoiceSummary }=loadTs('lib/publicBookingPricing.ts')
describe('reserved course places',()=>{
  const links=[{id:'place-a',delegate_id:null,client_id:'client-a',unit_price:40,booker_name:'Synthetic Booker',booker_email:'booker@example.test'}, {id:'place-b',delegate_id:null,client_id:'client-a',unit_price:60,booker_email:'booker@example.test'}]
  it('preserves every place without creating dummy permanent contacts',()=>{
    const rows=bookingPlaceRows(links,[])
    assert.equal(rows.length,2);assert.notEqual(rows[0].id,rows[1].id)
    assert.ok(rows.every(row=>row.full_name==='Unnamed Delegate'&&row.is_unnamed&&row.delegate_id===null))
    assert.equal(getPublicBookingPricingSummary(rows).totalValue,100)
  })
  it('never makes an unnamed present/passed row certificate eligible',()=>{
    const rows=bookingPlaceRows(links,[]).map(row=>({...row,attendance_status:'present',result_status:'passed'}))
    assert.ok(rows.every(row=>!isCertificateEligible(row)))
    assert.equal(getBulkCertificateGenerationSummary(rows,()=>false).delegatesToGenerate.length,0)
  })
  it('sends only to an explicitly saved booker and keeps both reserved places in that group',()=>{
    const result=publicBookingRecipients(links,[])
    assert.equal(result.recipients.length,1);assert.equal(result.recipients[0].delegateNames.length,2)
    assert.equal(result.recipients[0].email,'booker@example.test')
    const missing=publicBookingRecipients([{id:'place-c',delegate_id:null,pending_email:'not-a-verified-booker@example.test'}],[])
    assert.equal(missing.recipients.length,0);assert.equal(missing.skippedMissingEmail,1)
  })
  it('does not silently bill an unassigned client place to another selected company',()=>{
    const rows=bookingPlaceRows([links[0],{...links[1],client_id:null}],[])
    const summary=getPublicDelegateInvoiceSummary(rows,rows.map(row=>row.id))
    assert.equal(summary.hasMixedClients,true);assert.equal(summary.hasClientRecipient,false)
  })
  it('the authenticated email route resolves a reserved place to its saved booker, never its pending learner email',async()=>{
    process.env.EMAIL_FROM='Synthetic <sender@example.test>';process.env.RESEND_API_KEY='synthetic-mock-only';process.env.EMAIL_REPLY_TO='reply@example.test'
    const data=fixture();data.bookings[0].course_delivery_type='public'
    data.booking_delegates=[{id:'synthetic-place',organisation_id:'org-a',booking_id:ids.booking,delegate_id:null,client_id:'client-a',booker_email:'booker@example.test',pending_email:'pending-learner@example.test'}]
    const h=businessHarness(data)
    const response=await h.business.emailPost('booking_confirmation')(h.request({bookingId:ids.booking,to:'untrusted@example.test'}))
    assert.equal(response.status,200);assert.equal(h.sent.length,1);assert.deepEqual(Array.from(h.sent[0].message.to),['booker@example.test'])
    assert.ok(h.sent[0].message.html.includes('Unnamed Delegate'));assert.ok(!h.sent[0].message.html.includes('pending-learner@example.test'))
    const missingData=structuredClone(data);missingData.booking_delegates[0].booker_email=null
    const missing=businessHarness(missingData)
    assert.equal((await missing.business.emailPost('booking_confirmation')(missing.request({bookingId:ids.booking}))).status,400)
    assert.equal(missing.sent.length,0)
  })
})
