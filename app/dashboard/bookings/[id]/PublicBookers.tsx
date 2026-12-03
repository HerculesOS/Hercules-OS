'use client'

import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabaseClient'

export default function PublicBookers({ bookingId, organisationId, delegates, onSaved }: { bookingId: string; organisationId: string; delegates: any[]; onSaved: () => void }) {
  const [rows, setRows] = useState<any[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let active = true
    setReady(false)
    void supabase.from('booking_delegates').select('id,delegate_id,booker_name,booker_email,booker_phone')
      .eq('organisation_id', organisationId).eq('booking_id', bookingId).then(({ data, error }) => {
        if (!active) return
        if (error) setMessage('Booking contacts could not be loaded. Check the public booker migration.')
        else { setRows(data || []); setReady(true) }
      })
    return () => { active = false }
  }, [bookingId, organisationId, delegates.length])
  const save = async () => {
    if (busy || !ready) return
    if (rows.some((row) => row.booker_email?.trim() && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(row.booker_email.trim()))) {
      setMessage('Enter a valid booking contact email, or leave it blank to use the delegate email.'); return
    }
    setBusy(true); setMessage('')
    try {
      for (const row of rows) {
        const { error } = await supabase.from('booking_delegates').update({ booker_name: row.booker_name?.trim() || null, booker_email: row.booker_email?.trim() || null, booker_phone: row.booker_phone?.trim() || null })
          .eq('organisation_id', organisationId).eq('booking_id', bookingId).eq('id', row.id)
        if (error) throw error
      }
      setMessage('Booking contacts saved. Review recipients before sending; changes do not send emails.')
      onSaved()
    } catch { setMessage('Some contacts may not have saved. Review and retry; no emails were sent.') }
    finally { setBusy(false) }
  }
  return <details className="rounded-lg border border-slate-200 bg-white p-5">
    <summary className="cursor-pointer font-semibold text-slate-800">Public course booking contacts</summary>
    <p className="my-3 text-sm text-slate-500">Use the same contact email for learners booked together by one client. Blank uses each learner's own email. Different clients receive separate messages.</p>
    <div className="divide-y divide-slate-100">{rows.map((row, index) => <div key={row.id} className="grid gap-2 py-3 sm:grid-cols-4">
      <span className="text-sm font-medium">{delegates.find((person) => person.booking_delegate_id === row.id)?.full_name || 'Delegate'}</span>
      {(['booker_name','booker_email','booker_phone'] as const).map((field) => <input key={field} aria-label={`${field.replaceAll('_',' ')} for ${delegates.find((person) => person.booking_delegate_id === row.id)?.full_name || 'delegate'}`} placeholder={field === 'booker_name' ? 'Contact name' : field === 'booker_email' ? 'Contact email (optional)' : 'Contact phone'} type={field === 'booker_email' ? 'email' : 'text'} value={row[field] || ''} disabled={busy} className="min-w-0 rounded-md border border-slate-200 px-3 py-2 text-sm" onChange={(event) => setRows((current) => current.map((item, i) => i === index ? { ...item, [field]: event.target.value } : item))} />)}
    </div>)}</div>
    <button type="button" disabled={busy || !ready} onClick={save} className="mt-3 rounded-md bg-slate-700 px-4 py-2 text-sm text-white disabled:opacity-50">{busy ? 'Saving...' : 'Save booking contacts'}</button>
    {message && <p role="status" className="mt-3 text-sm text-slate-600">{message}</p>}
  </details>
}
