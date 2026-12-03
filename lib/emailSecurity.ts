export class EmailRequestError extends Error {
  status: number
  constructor(message: string, status = 400) { super(message); this.status = status }
}

export const validEmail = (value: unknown): value is string =>
  typeof value === 'string' && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value.trim()) && !/[\r\n]/.test(value)

export const requireRecordId = (value: unknown) => {
  if (typeof value !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value)) {
    throw new EmailRequestError('A valid record ID is required')
  }
  return value
}

export async function authenticateEmailRequest(request: Request, db: any) {
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]
  if (!token) throw new EmailRequestError('Please sign in before sending email', 401)
  const { data, error } = await db.auth.getUser(token)
  if (error || !data?.user) throw new EmailRequestError('Your session has expired. Please sign in again.', 401)
  const profile = await db.from('profiles').select('organisation_id').eq('id', data.user.id).single()
  if (profile.error || !profile.data?.organisation_id) throw new EmailRequestError('Workspace access is not available', 403)
  return { userId: data.user.id, organisationId: profile.data.organisation_id as string }
}

export const getSenderConfiguration = (env: Record<string, string | undefined>) => {
  const from = env.EMAIL_FROM?.trim() || ''
  const address = from.match(/<([^<>]+)>$/)?.[1] || from
  if (!validEmail(address) || /[\r\n]/.test(from) || /@resend\.dev$/i.test(address)) {
    throw new EmailRequestError('A verified EMAIL_FROM must be configured on the server', 503)
  }
  const replyTo = env.EMAIL_REPLY_TO?.trim()
  if (replyTo && !validEmail(replyTo)) throw new EmailRequestError('EMAIL_REPLY_TO is invalid', 503)
  if (!env.RESEND_API_KEY) throw new EmailRequestError('Email sending is not configured', 503)
  return { from, ...(replyTo ? { replyTo } : {}) }
}

export const automationAllowed = (env: Record<string, string | undefined>, organisation: { automatic_emails_enabled?: boolean }) =>
  env.AUTOMATIC_EMAILS_ENABLED === 'true' && organisation.automatic_emails_enabled === true
