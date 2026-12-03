import { supabase } from '@/lib/supabaseClient'

// Account provisioning belongs to the atomic auth.users trigger, never a browser.
export async function getOrCreateAccount() {
  const { data, error } = await supabase.auth.getUser()
  if (error || !data.user) throw new Error('User not logged in')
  const profile = await supabase.from('profiles').select('*').eq('id', data.user.id).single()
  if (profile.error || !profile.data?.organisation_id) {
    throw new Error('Your workspace is not available. Please contact the administrator; no records have been moved or created.')
  }
  return profile.data
}
