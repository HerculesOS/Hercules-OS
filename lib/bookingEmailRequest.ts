import { authenticatedFetch } from '@/lib/authenticatedFetch'

export async function sendBookingEmail(kind: 'confirmation' | 'reminder', bookingId: string) {
  const send = (force = false) => authenticatedFetch(`/api/send-booking-${kind}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bookingId, force, ...(force ? { requestId: crypto.randomUUID() } : {}) }),
  })
  const response = await send()
  if (!response.ok) return response
  const result = await response.clone().json()
  const summary = result.summary || {}
  if (summary.skippedAlreadySent && !summary.sent && !summary.failed &&
    window.confirm(`This ${kind} has already been sent to the saved recipients. Send another copy?`)) {
    return send(true)
  }
  return response
}
