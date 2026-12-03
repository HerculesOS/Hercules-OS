import { createClient } from '@supabase/supabase-js'

export const adminDatabase = () => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('Server database configuration is missing')
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}

export async function scopedRecord(db: any, table: string, id: string, organisationId: string) {
  const result = await db.from(table).select('*').eq('id', id).eq('organisation_id', organisationId).single()
  if (result.error || !result.data) return null
  return result.data
}

export async function allRows(makeQuery: () => any) {
  const rows: any[] = []
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await makeQuery().range(offset, offset + 499)
    if (error) throw new Error(error.message)
    rows.push(...(data || []))
    if (!data || data.length < 500) return rows
  }
}
