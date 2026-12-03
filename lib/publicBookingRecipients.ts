import { validEmail } from '@/lib/emailSecurity'

export type PublicBookingRecipient = { id: string; name: string; email: string; clientName?: string; delegateNames: string[] }

// An explicit booker is scoped to their client; shared emails never merge clients.
export function publicBookingRecipients(links: any[], delegates: any[]) {
  const people = new Map(delegates.map((delegate) => [delegate.id, delegate]))
  const recipients = new Map<string, PublicBookingRecipient>()
  let skippedMissingEmail = 0
  for (const link of links) {
    const delegate = link.delegate_id ? people.get(link.delegate_id) : null
    if (link.delegate_id && !delegate) throw new Error('A linked delegate could not be verified')
    const explicitBooker = String(link.booker_email || '').trim()
    // Invalid explicit booker details must be corrected, not silently redirected.
    const email = explicitBooker || (delegate ? String(delegate.email || '').trim() : '')
    if (!validEmail(email)) { skippedMissingEmail++; continue }
    const key = explicitBooker
      ? `booker:${link.client_id || delegate?.client_id || link.id || delegate?.id}:${email.toLowerCase()}`
      : delegate!.id
    let recipient = recipients.get(key)
    if (!recipient) {
      recipient = { id: key, name: explicitBooker ? String(link.booker_name || 'Booking contact') : delegate!.full_name || 'Delegate', email, delegateNames: [] }
      recipients.set(key, recipient)
    }
    recipient.delegateNames.push(delegate?.full_name || 'Unnamed Delegate (awaiting details)')
  }
  return { recipients: [...recipients.values()], skippedMissingEmail }
}
