import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { authenticateEmailRequest, automationAllowed, getSenderConfiguration } from '../lib/emailSecurity.ts'
import { invoiceSnapshotPayload } from '../lib/invoiceDocument.ts'
import { publicEnquiryValues } from '../lib/publicEnquiry.ts'
import { establishRecoverySession } from '../lib/passwordRecovery.ts'
import { businessHarness, fakeDatabase, fixture, ids, loadTs } from './support/phaseOneHarness.mjs'

// All external email/database boundaries below are in-memory mocks.
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-key'
process.env.RESEND_API_KEY = 'mock-resend-key'
process.env.EMAIL_FROM = 'Whiteleaf <accounts@example.test>'
process.env.EMAIL_REPLY_TO = 'office@example.test'
process.env.NEXT_PUBLIC_SITE_URL = 'https://whiteleaf.example.test'
process.env.AUTOMATIC_EMAILS_ENABLED = 'false'
process.env.CRON_SECRET = 'mock-cron-secret'

function invoiceFixture(status = 'draft') {
  const data = fixture()
  data.invoices = [{ id: ids.invoice, organisation_id: 'org-a', status, secured_at: '2026-11-01T12:00:00Z', secured_snapshot: {
    version: 2, invoice: { id: ids.invoice, organisation_id: 'org-a', invoice_number: 'INV-100', created_at: '2026-11-01T12:00:00Z', amount: 100, vat_amount: 20, total_amount: 120, recipient_name: 'Original Client', recipient_email: 'billing@example.test', due_date: '2026-12-01', po_number: 'PO-456', invoice_target_type: 'custom' },
    organisation: { name: 'Original Business', email: 'original@example.test', invoice_payment_details: 'Original bank', date_format: 'DD/MM/YYYY' },
    booking: { course_name: 'Original Course' }, line_items: [{ description: 'Original learner', amount: 100 }],
    course_sessions: [{ session_date: '2026-11-15', start_time: '09:00', end_time: '17:00' }, { session_date: '2026-11-22', start_time: '09:00', end_time: '17:00' }],
  } }]
  return data
}

describe('Phase 1 authentication and sender boundary', () => {
  for (const kind of ['booking_confirmation', 'booking_reminder', 'joining_instructions', 'invoice_email', 'certificate_email', 'certificate_expiry_reminder']) {
    it(`${kind} rejects anonymous callers before provider access`, async () => {
      const h = businessHarness()
      const result = await h.business.emailPost(kind)(h.request({ to: 'attacker@example.test' }, ''))
      assert.equal(result.status, 401); assert.equal(h.sent.length, 0)
    })
  }
  it('rejects invalid sessions and profiles without workspace membership', async () => {
    const db = fakeDatabase({ profiles: [] })
    await assert.rejects(authenticateEmailRequest(new Request('https://example.test', { headers: { Authorization: 'Bearer invalid' } }), db), /expired/)
    await assert.rejects(authenticateEmailRequest(new Request('https://example.test', { headers: { Authorization: 'Bearer valid-token' } }), db), /Workspace access/)
  })
  it('rejects a forged organisation and a different organisation record', async () => {
    const h = businessHarness()
    assert.equal((await h.business.emailPost('booking_confirmation')(h.request({ bookingId: ids.booking, organisationId: 'org-b' }))).status, 403)
    h.db.state.bookings[0].organisation_id = 'org-b'
    assert.equal((await h.business.emailPost('booking_confirmation')(h.request({ bookingId: ids.booking }))).status, 404)
    assert.equal(h.sent.length, 0)
  })
  it('rejects the legacy arbitrary-recipient payload', async () => {
    const h = businessHarness()
    assert.equal((await h.business.emailPost('booking_confirmation')(h.request({ to: 'attacker@example.test', courseName: 'forged' }))).status, 400)
    assert.equal(h.sent.length, 0)
  })
  it('fails closed without a verified sender and rejects header injection', () => {
    assert.throws(() => getSenderConfiguration({ RESEND_API_KEY: 'mock' }), /EMAIL_FROM/)
    assert.throws(() => getSenderConfiguration({ EMAIL_FROM: 'onboarding@resend.dev', RESEND_API_KEY: 'mock' }), /EMAIL_FROM/)
    assert.throws(() => getSenderConfiguration({ EMAIL_FROM: 'sender@example.test\nBcc:x@example.test', RESEND_API_KEY: 'mock' }), /EMAIL_FROM/)
    assert.throws(() => getSenderConfiguration({ EMAIL_FROM: 'sender@example.test', EMAIL_REPLY_TO: 'bad', RESEND_API_KEY: 'mock' }), /EMAIL_REPLY_TO/)
  })
  it('ignores browser recipients/content and uses actual non-consecutive dates with escaped values', async () => {
    const h = businessHarness()
    const result = await h.business.emailPost('booking_confirmation')(h.request({ bookingId: ids.booking, to: 'attacker@example.test', courseName: 'FORGED', businessName: 'FORGED' }))
    assert.equal(result.status, 200)
    const message = h.sent[0].message
    assert.equal(message.to[0], 'office@example.test')
    assert.equal(message.from, 'Whiteleaf <accounts@example.test>')
    assert.equal(message.replyTo, 'office@example.test')
    assert.match(message.html, /&lt;First Aid&gt;/)
    assert.match(message.html, /01\/01\/2027/); assert.match(message.html, /08\/01\/2027/)
    assert.doesNotMatch(message.html, /FORGED|<First Aid>/)
  })
})

describe('Phase 1 recipient ledger', () => {
  it('prevents duplicate and concurrent sends with provider idempotency keys', async () => {
    const h = businessHarness()
    const send = () => h.business.emailPost('booking_confirmation')(h.request({ bookingId: ids.booking }))
    await Promise.all([send(), send()])
    assert.equal(h.sent.length, 1)
    const retry = await (await send()).json()
    assert.equal(retry.summary.skippedAlreadySent, 1)
    assert.equal(h.db.state.email_deliveries[0].status, 'sent')
    assert.ok(h.sent[0].options.idempotencyKey)
  })
  it('keeps public delegates separate even when they share an email', async () => {
    const data = fixture()
    data.bookings[0].course_delivery_type = 'public'
    data.delegates.push({ id: 'other-delegate', organisation_id: 'org-a', full_name: 'Other Learner', email: data.delegates[0].email })
    data.booking_delegates = data.delegates.map((row) => ({ organisation_id: 'org-a', booking_id: ids.booking, delegate_id: row.id }))
    const h = businessHarness(data)
    const result = await h.business.dispatchBusinessEmail(h.db, 'booking_confirmation', 'org-a', { bookingId: ids.booking })
    assert.equal(result.sent, 2); assert.equal(h.sent.length, 2)
    assert.notEqual(h.sent[0].options.idempotencyKey, h.sent[1].options.idempotencyKey)
  })
  it('does not record a completed joining send after partial failure; retry skips successes', async () => {
    const data = fixture()
    data.bookings[0].course_delivery_type = 'public'
    data.delegates.push({ id: 'second', organisation_id: 'org-a', full_name: 'Second', email: 'second@example.test' })
    data.booking_delegates = data.delegates.map((row) => ({ organisation_id: 'org-a', booking_id: ids.booking, delegate_id: row.id }))
    const h = businessHarness(data, 2)
    const send = () => h.business.dispatchBusinessEmail(h.db, 'joining_instructions', 'org-a', { bookingId: ids.booking })
    const result = await send()
    assert.equal(result.sent, 1); assert.equal(result.failed, 1)
    assert.equal(h.db.state.bookings[0].joining_instructions_sent_at, undefined)
    const retry = await send()
    assert.equal(retry.skippedAlreadySent, 1); assert.equal(retry.failed, 1); assert.equal(h.sent.length, 2)
  })
  it('does not blindly retry an uncertain provider response', async () => {
    const h = businessHarness(fixture(), 'throw')
    const send = () => h.business.dispatchBusinessEmail(h.db, 'booking_confirmation', 'org-a', { bookingId: ids.booking })
    await send(); await send()
    assert.equal(h.sent.length, 1); assert.equal(h.db.state.email_deliveries[0].status, 'uncertain')
  })
  it('records certificate sent time only after successful provider acceptance', async () => {
    const h = businessHarness()
    await h.business.dispatchBusinessEmail(h.db, 'certificate_email', 'org-a', { certificateId: ids.certificate })
    assert.ok(h.db.state.certificates[0].certificate_emailed_at)
    assert.equal(h.sent[0].message.attachments[0].content.toString(), '%PDF-mocked-certificate')
    const failed = businessHarness(fixture(), 'reject')
    await failed.business.dispatchBusinessEmail(failed.db, 'certificate_email', 'org-a', { certificateId: ids.certificate })
    assert.equal(failed.db.state.certificates[0].certificate_emailed_at, undefined)
  })
})

describe('Phase 1 invoice immutability and payment tracking', () => {
  it('renders original snapshot, PO, payment details and actual course sessions, not live content', async () => {
    const h = businessHarness(invoiceFixture())
    const result = await h.business.emailPost('invoice_email')(h.request({ invoiceId: ids.invoice, amount: 99999, to: 'attacker@example.test' }))
    assert.equal(result.status, 200)
    const message = h.sent[0].message
    assert.equal(message.to[0], 'billing@example.test')
    const pdf = message.attachments[0].content.toString('latin1')
    for (const value of ['Original Business', 'Original Course', 'Original bank', 'PO-456', '15/11/2026', '22/11/2026', 'GBP 120.00']) assert.ok(pdf.includes(value), value)
    assert.doesNotMatch(pdf, /GBP 99999\.00/)
    assert.equal(h.db.state.invoices[0].status, 'sent'); assert.ok(h.db.state.invoices[0].sent_at)
  })
  it('rejects unsecured or missing snapshots', async () => {
    const data = invoiceFixture(); data.invoices[0].secured_at = null
    const h = businessHarness(data)
    const result = await h.business.emailPost('invoice_email')(h.request({ invoiceId: ids.invoice }))
    assert.equal(result.status, 400); assert.equal(h.sent.length, 0)
    assert.throws(() => invoiceSnapshotPayload({ ...data.invoices[0], secured_at: 'yes', secured_snapshot: null }), /snapshot/)
  })
  it('keeps paid invoices paid after sending and does not mark failed emails sent', async () => {
    const paid = businessHarness(invoiceFixture('paid'))
    await paid.business.dispatchBusinessEmail(paid.db, 'invoice_email', 'org-a', { invoiceId: ids.invoice })
    assert.equal(paid.db.state.invoices[0].status, 'paid')
    const failed = businessHarness(invoiceFixture(), 'reject')
    await failed.business.dispatchBusinessEmail(failed.db, 'invoice_email', 'org-a', { invoiceId: ids.invoice })
    assert.equal(failed.db.state.invoices[0].status, 'draft'); assert.equal(failed.db.state.invoices[0].sent_at, undefined)
  })
  it('does not guess another recipient for custom invoices without an email', () => {
    const data = invoiceFixture().invoices[0]
    data.secured_snapshot.invoice.recipient_email = ''
    data.secured_snapshot.client = { email: 'wrong@example.test' }
    assert.equal(invoiceSnapshotPayload(data).recipientEmail, '')
  })
  it('does not downgrade a payment recorded while an invoice email is in flight', async () => {
    const h = businessHarness(invoiceFixture(), async (_message, db) => {
      db.state.invoices[0].status = 'paid'
      db.state.invoices[0].paid_at = '2026-11-30T12:00:00Z'
    })
    await h.business.dispatchBusinessEmail(h.db, 'invoice_email', 'org-a', { invoiceId: ids.invoice })
    assert.equal(h.db.state.invoices[0].status, 'paid')
    assert.equal(h.db.state.invoices[0].paid_at, '2026-11-30T12:00:00Z')
  })
  it('retains every invoice line across multiple PDF pages', () => {
    const invoice = invoiceFixture().invoices[0]
    invoice.secured_snapshot.line_items = Array.from({ length: 80 }, (_, index) => ({ description: `Learner item ${index + 1}`, amount: 1 }))
    const { generateInvoicePdf } = loadTs('lib/invoicePdf.ts')
    const doc = generateInvoicePdf(invoiceSnapshotPayload(invoice))
    assert.ok(doc.getNumberOfPages() > 1)
    assert.ok(doc.output().includes('(Learner item 80) Tj'))
  })
})

describe('Phase 1 automation and public input controls', () => {
  it('requires both explicit automation opt-ins', () => {
    assert.equal(automationAllowed({}, { automatic_emails_enabled: true }), false)
    assert.equal(automationAllowed({ AUTOMATIC_EMAILS_ENABLED: 'true' }, {}), false)
    assert.equal(automationAllowed({ AUTOMATIC_EMAILS_ENABLED: 'true' }, { automatic_emails_enabled: true }), true)
    assert.equal(automationAllowed({ AUTOMATIC_EMAILS_ENABLED: 'false' }, { automatic_emails_enabled: true }), false)
  })
  it('cron rejects anonymous callers and globally disabled jobs do not access the database', async () => {
    for (const kind of ['joining_instructions', 'certificate_expiry_reminder']) {
      const { emailCron } = loadTs('lib/server/emailCron.ts', { '@/lib/server/database': { adminDatabase: () => { throw new Error('Must not access DB') } } })
      assert.equal((await emailCron(kind)(new Request('https://example.test'))).status, 401)
      const response = await emailCron(kind)(new Request('https://example.test', { headers: { Authorization: 'Bearer mock-cron-secret' } }))
      assert.equal(response.status, 200); assert.equal((await response.json()).disabled, true)
    }
  })
  it('organisation opt-out blocks recipient queries even with the global switch enabled', async () => {
    const h = businessHarness()
    process.env.AUTOMATIC_EMAILS_ENABLED = 'true'
    try {
      const summary = await h.business.dispatchBusinessEmail(h.db, 'joining_instructions', 'org-a', { bookingId: ids.booking }, true)
      assert.equal(summary.disabled, true); assert.equal(h.sent.length, 0)
      assert.equal(h.db.log.some((row) => row.table === 'booking_delegates'), false)
    } finally { process.env.AUTOMATIC_EMAILS_ENABLED = 'false' }
  })
  it('public enquiries strip privileged fields and reject malformed email/count', () => {
    const body = { company_name: 'Client', contact_name: 'Office', email: 'office@example.test', course_name: 'First aid', status: 'converted', organisation_id: 'org-b', booking_id: ids.booking, user_id: 'attacker', learner_count: 2 }
    const values = publicEnquiryValues(body)
    assert.equal(values.status, 'new')
    for (const key of ['organisation_id', 'booking_id', 'user_id', 'client_id']) assert.equal(key in values, false)
    assert.throws(() => publicEnquiryValues({ ...body, email: 'bad' }), /valid email/)
    assert.throws(() => publicEnquiryValues({ ...body, learner_count: -1 }), /number of learners/)
  })
  it('public endpoint derives organisation from the slug and never inserts supplied references', async () => {
    const db = fakeDatabase({ organisations: [{ id: 'org-a', public_request_slug: 'whiteleaf' }] })
    db.rpc=async(name,args)=>{
      assert.equal(name,'get_public_organisation_by_slug')
      return {data:db.state.organisations.filter(org=>org.public_request_slug===args.p_slug),error:null}
    }
    const { POST } = loadTs('app/api/public-training-requests/route.ts', { '@/lib/server/database': { adminDatabase: () => db } })
    const response = await POST(new Request('https://example.test/api/public-training-requests', { method: 'POST', body: JSON.stringify({
      slug: 'whiteleaf', organisation_id: 'org-b', booking_id: ids.booking, client_id: 'foreign', status: 'converted',
      company_name: 'School', contact_name: 'Office', email: 'office@example.test', course_name: 'First aid',
    }) }))
    assert.equal(response.status, 200)
    const saved = db.state.training_requests[0]
    assert.equal(saved.organisation_id, 'org-a'); assert.equal(saved.status, 'new')
    assert.equal(saved.booking_id, undefined); assert.equal(saved.client_id, undefined)
  })
  it('reads the atomically provisioned account without client-side provisioning or backfills', async () => {
    const db = fakeDatabase({ profiles: [{ id: 'user-a', organisation_id: 'org-a' }] })
    db.auth.getUser = async () => ({ data: { user: { id: 'user-a' } }, error: null })
    const { getOrCreateAccount } = loadTs('lib/account.ts', { '@/lib/supabaseClient': { supabase: db } })
    assert.equal((await getOrCreateAccount()).organisation_id, 'org-a')
    db.state.profiles = []
    await assert.rejects(getOrCreateAccount(), /workspace is not available/)
    assert.ok(db.log.every((query) => query.operation === 'read'))
  })
  it('frontend adds the current bearer token and does not send when logged out', async () => {
    const calls = []
    let session = { access_token: 'valid-token' }
    const { authenticatedFetch } = loadTs('lib/authenticatedFetch.ts', {
      '@/lib/supabaseClient': { supabase: { auth: { getSession: async () => ({ data: { session } }) } } },
    }, { fetch: async (url, options) => { calls.push({ url, options }); return Response.json({ success: true }) } })
    await authenticatedFetch('/api/send-invoice-email', { method: 'POST' })
    assert.equal(calls[0].options.headers.get('Authorization'), 'Bearer valid-token')
    session = null
    assert.equal((await authenticatedFetch('/api/send-invoice-email')).status, 401)
    assert.equal(calls.length, 1)
  })
})

describe('Phase 1 password recovery', () => {
  it('validates a recovery token before accepting the session', async () => {
    const calls = []
    await establishRecoverySession({
      verifyOtp: async (value) => { calls.push(value); return { error: null } },
      getUser: async () => ({ data: { user: { id: 'user-a' } } }),
    }, 'https://example.test/reset-password?token_hash=mock-token')
    assert.deepEqual(calls, [{ type: 'recovery', token_hash: 'mock-token' }])
  })
  it('rejects expired codes, error links and unauthenticated sessions', async () => {
    const auth = { exchangeCodeForSession: async () => ({ error: { message: 'expired' } }), getUser: async () => ({ data: { user: null } }) }
    await assert.rejects(establishRecoverySession(auth, 'https://example.test/reset-password?code=expired'), /invalid/)
    await assert.rejects(establishRecoverySession(auth, 'https://example.test/reset-password#error=access_denied'), /expired/)
    await assert.rejects(establishRecoverySession(auth, 'https://example.test/reset-password'), /authenticated/)
  })
})
