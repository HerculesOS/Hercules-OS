// Supabase validates recovery tokens/codes; a URL alone is never sufficient.
export async function establishRecoverySession(auth: any, location: string) {
  const url = new URL(location)
  if (url.searchParams.get('error') || new URLSearchParams(url.hash.slice(1)).get('error')) throw new Error('Recovery link expired')
  const code = url.searchParams.get('code')
  const tokenHash = url.searchParams.get('token_hash')
  if (code) {
    const result = await auth.exchangeCodeForSession(code)
    if (result.error) throw new Error('Recovery code is invalid')
  } else if (tokenHash) {
    const result = await auth.verifyOtp({ type: 'recovery', token_hash: tokenHash })
    if (result.error) throw new Error('Recovery token is invalid')
  }
  const result = await auth.getUser()
  if (result.error || !result.data?.user) throw new Error('A valid authenticated recovery session is required')
}
