import { supabase } from '@/lib/supabaseClient'

export async function authenticatedFetch(url: string, options: RequestInit = {}) {
  try {
    const { data } = await supabase.auth.getSession()
    if (!data.session) return Response.json({ error: 'Please sign in again.' }, { status: 401 })
    const headers = new Headers(options.headers)
    headers.set('Authorization', `Bearer ${data.session.access_token}`)
    return await fetch(url, { ...options, headers })
  } catch {
    return Response.json({ error: 'Connection lost. Check delivery tracking before retrying an email.' }, { status: 503 })
  }
}
