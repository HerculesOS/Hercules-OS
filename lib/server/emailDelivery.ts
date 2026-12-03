import { createHash, randomUUID } from 'node:crypto'
import { Resend } from 'resend'
import { EmailRequestError, getSenderConfiguration } from '@/lib/emailSecurity'

// Never automatically reclaim sending/uncertain/failed attempts. Provider acceptance
// can outlive a request timeout; an operator must reconcile before an explicit resend.
export async function deliverEmail(db: any, identity: {
  organisationId: string; type: string; recordId: string; recipientId: string; generation: string
}, message: { to: string; subject: string; html: string; attachments?: { filename: string; content: Buffer }[] },
  provider = new Resend(process.env.RESEND_API_KEY), env = process.env
) {
  const sender = getSenderConfiguration(env)
  const recipient = message.to.trim().toLowerCase()
  const deliveryKey = createHash('sha256').update(JSON.stringify([
    identity.organisationId, identity.type, identity.recordId, identity.recipientId, recipient, identity.generation,
  ])).digest('hex')
  const insert = await db.from('email_deliveries').insert({
    delivery_key: deliveryKey, organisation_id: identity.organisationId,
    email_type: identity.type, record_id: identity.recordId, recipient_email: recipient,
  })
  if (insert.error && insert.error.code !== '23505') throw new Error('Email tracking is unavailable; no email was sent')
  const existing = await db.from('email_deliveries').select('*').eq('delivery_key', deliveryKey).single()
  if (existing.error || !existing.data) throw new Error('Email tracking is unavailable; no email was sent')
  const delivery = existing.data
  if (delivery.status === 'sent') return { sent: false, alreadySent: true, sentAt: delivery.sent_at }
  if (delivery.status !== 'pending') throw new EmailRequestError('This delivery has already been attempted. Review its delivery record before resending.', 409)
  const claimToken = randomUUID()
  const now = new Date().toISOString()
  const claim = await db.from('email_deliveries').update({
    status: 'sending', claim_token: claimToken, claimed_at: now, updated_at: now, attempt_count: 1,
  }).eq('id', delivery.id).eq('status', 'pending').select('id').maybeSingle()
  if (claim.error || !claim.data) throw new EmailRequestError('This delivery is already being processed', 409)
  let providerResult
  try {
    providerResult = await provider.emails.send({ ...message, to: [recipient], ...sender }, {
      idempotencyKey: delivery.provider_idempotency_key,
    })
  } catch {
    await db.from('email_deliveries').update({ status: 'uncertain', last_error: 'Provider result unknown; reconcile before retrying', updated_at: now }).eq('id', delivery.id).eq('claim_token', claimToken)
    throw new EmailRequestError('Email outcome is uncertain. Do not resend until the delivery is checked.', 502)
  }
  if (providerResult.error || !providerResult.data?.id) {
    const result = await db.from('email_deliveries').update({ status: 'failed', last_error: 'Provider did not confirm acceptance', updated_at: now }).eq('id', delivery.id).eq('claim_token', claimToken)
    if (result.error) throw new Error('Email outcome could not be recorded. Review the delivery before retrying.')
    throw new EmailRequestError('Email was not confirmed by the provider. Review the delivery before retrying.', 502)
  }
  const sentAt = new Date().toISOString()
  const saved = await db.from('email_deliveries').update({
    status: 'sent', sent_at: sentAt, provider_message_id: providerResult.data.id, updated_at: sentAt,
  }).eq('id', delivery.id).eq('claim_token', claimToken)
  if (saved.error) throw new Error('Email accepted, but tracking failed. Do not resend; reconcile the delivery first.')
  return { sent: true, alreadySent: false, sentAt }
}
