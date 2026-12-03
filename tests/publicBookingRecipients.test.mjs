import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { loadTs, businessHarness, fixture, ids } from './support/phaseOneHarness.mjs'
const { publicBookingRecipients } = loadTs('lib/publicBookingRecipients.ts')
const people = [{ id:'one',full_name:'Synthetic One',email:'shared@example.test',client_id:'a' },{ id:'two',full_name:'Synthetic Two',email:'shared@example.test',client_id:'a' },{ id:'three',full_name:'Synthetic Three',email:'shared@example.test',client_id:'b' }]
describe('public booking recipient privacy', () => {
  it('does not merge different learners just because they share an email', () => {
    assert.equal(publicBookingRecipients(people.map((p) => ({ delegate_id:p.id })),people).recipients.length,3)
  })
  it('groups explicit bookers only within one client and never leaks other clients names', () => {
    const result = publicBookingRecipients(people.map((p) => ({ delegate_id:p.id,booker_email:'booker@example.test',booker_name:'Synthetic Booker' })),people)
    assert.equal(result.recipients.length,2)
    assert.deepEqual(Array.from(result.recipients[0].delegateNames),['Synthetic One','Synthetic Two'])
    assert.deepEqual(Array.from(result.recipients[1].delegateNames),['Synthetic Three'])
  })
  it('skips missing/invalid explicit emails, keeps individuals separate and rejects missing delegates', () => {
    const result = publicBookingRecipients([{ delegate_id:'one',booker_email:'bad' }],people)
    assert.equal(result.skippedMissingEmail,1); assert.equal(result.recipients.length,0)
    assert.throws(() => publicBookingRecipients([{ delegate_id:'foreign' }],people), /verified/)
  })
  it('sends isolated booker messages through the authenticated API, preserving duplicate protection', async () => {
    process.env.EMAIL_FROM='Synthetic <sender@example.test>'; process.env.RESEND_API_KEY='synthetic'; process.env.EMAIL_REPLY_TO='owner@example.test'
    const data = fixture(); data.bookings[0].course_delivery_type='public'
    data.delegates=people.map((person) => ({ ...person,organisation_id:'org-a' }))
    data.booking_delegates=people.map((person) => ({ delegate_id:person.id,booking_id:ids.booking,organisation_id:'org-a',booker_name:'Synthetic Booker',booker_email:'booker@example.test' }))
    const h = businessHarness(data)
    const result = await h.business.emailPost('booking_confirmation')(h.request({ bookingId:ids.booking,to:'attacker@example.test' }))
    assert.equal(result.status,200); assert.equal(h.sent.length,2)
    assert.ok(h.sent[0].message.html.includes('Synthetic One')); assert.ok(h.sent[0].message.html.includes('Synthetic Two')); assert.ok(!h.sent[0].message.html.includes('Synthetic Three'))
    assert.ok(h.sent[1].message.html.includes('Synthetic Three')); assert.ok(!h.sent[1].message.html.includes('Synthetic One'))
    await h.business.emailPost('booking_confirmation')(h.request({ bookingId:ids.booking }))
    assert.equal(h.sent.length,2)
  })
})
