import { emailPost } from '@/lib/server/businessEmail'

export const runtime = 'nodejs'
export const POST = emailPost('certificate_expiry_reminder')
