import { timingSafeEqual } from 'node:crypto'
import { automationAllowed } from '@/lib/emailSecurity'
import { adminDatabase, allRows } from '@/lib/server/database'
import { dispatchBusinessEmail } from '@/lib/server/businessEmail'

export function emailCron(kind: 'joining_instructions' | 'certificate_expiry_reminder') {
  return async (request: Request) => {
    const expected = process.env.CRON_SECRET ? Buffer.from(`Bearer ${process.env.CRON_SECRET}`) : null
    const actual = Buffer.from(request.headers.get('authorization') || '')
    if (!expected || actual.length !== expected.length || !timingSafeEqual(expected, actual)) {
      return Response.json({ error: 'Not authorised' }, { status: 401 })
    }
    // Do not query recipients, mutate records or initialise the provider while off.
    if (process.env.AUTOMATIC_EMAILS_ENABLED !== 'true') return Response.json({ success: true, disabled: true, sent: 0 })
    try {
      const db = adminDatabase()
      const organisations = await allRows(() => db.from('organisations').select('id,timezone,automatic_emails_enabled,send_certificate_expiry_reminders,certificate_expiry_reminder_days')
        .eq('automatic_emails_enabled', true).order('id'))
      let sent = 0, failed = 0, checked = 0
      for (const org of organisations) {
        if (!automationAllowed(process.env, org)) continue
        if (kind === 'certificate_expiry_reminder' && org.send_certificate_expiry_reminders === false) continue
        const parts = new Intl.DateTimeFormat('en-CA', { timeZone: org.timezone || 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
        const component = (name: string) => parts.find((part) => part.type === name)?.value
        const today = `${component('year')}-${component('month')}-${component('day')}`
        const future = new Date(`${today}T12:00:00Z`)
        const days = kind === 'joining_instructions' ? 7 : Number(org.certificate_expiry_reminder_days ?? 60)
        if (!Number.isInteger(days) || days < 0 || days > 3650) throw new Error('Invalid reminder window')
        future.setUTCDate(future.getUTCDate() + days)
        const cutoff = future.toISOString().slice(0, 10)
        // Keyset pagination: successful sends change sent_at, so offset pagination
        // would skip records in a shrinking result set.
        let lastId = ''
        for (;;) {
          let query = kind === 'joining_instructions'
            ? db.from('bookings').select('id').eq('organisation_id', org.id).eq('date', cutoff).neq('status', 'cancelled').is('joining_instructions_sent_at', null)
            : db.from('certificates').select('id').eq('organisation_id', org.id).eq('status', 'valid').gte('expiry_date', today).lte('expiry_date', cutoff).is('expiry_reminder_sent_at', null)
          if (lastId) query = query.gt('id', lastId)
          const result = await query.order('id').limit(50)
          if (result.error) throw new Error('Scheduled query failed')
          for (const row of result.data || []) {
            checked++
            try {
              // Rechecks both controls and DB ownership for every record.
              const summary = await dispatchBusinessEmail(db, kind, org.id, {
                [kind === 'joining_instructions' ? 'bookingId' : 'certificateId']: row.id,
              }, true)
              sent += summary.sent; failed += summary.failed
            } catch { failed++ }
          }
          if (!result.data?.length || result.data.length < 50) break
          lastId = result.data[result.data.length - 1].id
        }
      }
      return Response.json({ success: failed === 0, checked, sent, failed })
    } catch {
      return Response.json({ error: 'Scheduled processing failed safely. Review delivery tracking before retrying.' }, { status: 500 })
    }
  }
}
