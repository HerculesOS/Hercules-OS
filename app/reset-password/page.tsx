'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { supabase } from '@/lib/supabaseClient'
import { establishRecoverySession } from '@/lib/passwordRecovery'

export default function ResetPasswordPage() {
  const [ready, setReady] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [message, setMessage] = useState('Checking your reset link...')
  const [saving, setSaving] = useState(false)
  const recovery = useRef<Promise<void> | null>(null)
  useEffect(() => {
    let active = true
    if (!recovery.current) recovery.current = establishRecoverySession(supabase.auth, window.location.href)
    // Share the token exchange across React's development effect replay.
    void recovery.current.then(() => {
      if (active) {
        window.history.replaceState({}, '', '/reset-password')
        setReady(true); setMessage('Choose a new password.')
      }
    }).catch(() => { if (active) setMessage('This reset link is invalid or expired. Request a new link from the login page.') })
    return () => { active = false }
  }, [])
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (password.length < 8) { setMessage('Use at least 8 characters.'); return }
    if (password !== confirmation) { setMessage('Passwords do not match.'); return }
    setSaving(true)
    const result = await supabase.auth.updateUser({ password })
    setSaving(false)
    if (result.error) { setMessage('Password could not be changed. Request a new reset link and try again.'); return }
    await supabase.auth.signOut()
    setReady(false); setPassword(''); setConfirmation(''); setMessage('Password updated. Sign in with your new password.')
  }
  return <main className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
    <section className="w-full max-w-md rounded-lg border bg-white p-8 shadow-sm">
      <h1 className="text-2xl font-semibold">Reset password</h1>
      <p role="status" className="mt-3 text-sm text-slate-600">{message}</p>
      {ready && <form onSubmit={save} className="mt-6 space-y-4">
        <label className="block text-sm">New password<input className="mt-2 w-full rounded border p-3" type="password" autoComplete="new-password" minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
        <label className="block text-sm">Confirm password<input className="mt-2 w-full rounded border p-3" type="password" autoComplete="new-password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} required /></label>
        <button disabled={saving} className="rounded bg-slate-700 px-4 py-3 text-white disabled:opacity-50">{saving ? 'Saving...' : 'Update password'}</button>
      </form>}
      <Link className="mt-6 inline-block text-sm underline" href="/login">Back to login</Link>
    </section>
  </main>
}
