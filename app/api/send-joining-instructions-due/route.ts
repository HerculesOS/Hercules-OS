import { emailCron } from '@/lib/server/emailCron'

export const runtime = 'nodejs'
export const GET = emailCron('joining_instructions')
