import { emailCron } from '@/lib/server/emailCron'

export const runtime = 'nodejs'
export const GET = emailCron('certificate_expiry_reminder')
