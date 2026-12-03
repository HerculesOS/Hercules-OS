import { PGlite } from '@electric-sql/pglite'
import fs from 'node:fs/promises'
import path from 'node:path'

export async function isolatedDatabase({ beforeMigrations, publicRpcHardening = true } = {}) {
  const db = new PGlite()
  const root = path.resolve(import.meta.dirname, '../..')
  for (const file of ['tests/support/isolatedSchema.sql',
    'supabase-sql/2026-11-29-phase-1-email-security.sql',
    'supabase-sql/2026-11-29-phase-1-tenant-security.sql',
    'supabase-sql/2026-11-30-whiteleaf-migration.sql',
    'supabase-sql/2026-11-30-whiteleaf-certificates.sql',
    'supabase-sql/2026-11-30-whiteleaf-public-bookers.sql',
    'supabase-sql/2026-12-02-booking-reserved-places.sql',
    'supabase-sql/2026-12-02-course-catalogue-trainers.sql',
    ...(publicRpcHardening ? ['supabase-sql/2026-12-02-public-rpc-hardening.sql'] : [])]) {
    try {
      await db.exec(await fs.readFile(path.join(root, file), 'utf8'))
      if (file === 'tests/support/isolatedSchema.sql' && beforeMigrations) await beforeMigrations(db)
    }
    catch (error) { await db.close(); throw new Error(`${file}: ${error.message}`) }
  }
  return db
}

export async function signIn(db, id) {
  await db.exec('reset role')
  await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role','authenticated',false)", [id])
  await db.exec('set role authenticated')
}

export async function admin(db) {
  await db.exec('reset role')
  await db.query("select set_config('request.jwt.claim.sub','',false),set_config('request.jwt.claim.role','',false)")
}
