import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { randomUUID } from 'node:crypto'

const require = createRequire(import.meta.url)
const root = path.resolve(import.meta.dirname, '../..')

// Compile real TS modules in memory, substituting only external boundaries.
// No Next server, Supabase connection, filesystem output or email delivery.
export function loadTs(relative, mocks = {}, globals = {}) {
  const cache = new Map()
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports
    const module = { exports: {} }; cache.set(filename, module)
    const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText
    const resolve = (name) => {
      if (Object.hasOwn(mocks, name)) return mocks[name]
      if (name.startsWith('@/') || name.startsWith('.')) {
        const target = name.startsWith('@/') ? path.join(root, name.slice(2)) : path.resolve(path.dirname(filename), name)
        return load(target.endsWith('.ts') ? target : `${target}.ts`)
      }
      return require(name)
    }
    const wrapper = vm.runInNewContext(`(function(require,module,exports){${source}\n})`, {
      process, Buffer, Uint8Array, Uint8ClampedArray, ArrayBuffer, Request, Response, URL, Headers, Error, Date, TextEncoder, atob, console, setTimeout, clearTimeout, crypto: globalThis.crypto, ...globals,
    }, { filename })
    wrapper(resolve, module, module.exports)
    return module.exports
  }
  return load(path.resolve(root, relative))
}

export function fakeDatabase(tables = {}) {
  const state = structuredClone(tables)
  const log = []
  class Query {
    constructor(table) { this.table = table; this.filters = []; this.operation = 'read'; this.singleRow = false }
    select() { return this }
    eq(key, value) { this.filters.push((row) => row[key] === value); return this }
    in(key, values) { this.filters.push((row) => values.includes(row[key])); return this }
    is(key, value) { this.filters.push((row) => (row[key] ?? null) === value); return this }
    not(key, operator, value) { this.filters.push((row) => operator === 'in' ? !value.slice(1, -1).split(',').includes(row[key]) : row[key] != null); return this }
    neq(key, value) { this.filters.push((row) => row[key] !== value); return this }
    gt(key, value) { this.filters.push((row) => row[key] > value); return this }
    gte(key, value) { this.filters.push((row) => row[key] >= value); return this }
    lte(key, value) { this.filters.push((row) => row[key] <= value); return this }
    order(key) { this.sort = key; return this }
    range(start, end) { this.slice = [start, end + 1]; return this }
    limit(limit) { this.slice = [0, limit]; return this }
    insert(value) { this.operation = 'insert'; this.values = value; return this }
    update(value) { this.operation = 'update'; this.values = value; return this }
    single() { this.singleRow = true; return this }
    maybeSingle() { this.singleRow = true; this.optional = true; return this }
    then(resolve, reject) { return Promise.resolve().then(() => this.execute()).then(resolve, reject) }
    execute() {
      log.push({ table: this.table, operation: this.operation })
      const rows = state[this.table] ||= []
      if (this.operation === 'insert') {
        if (this.table === 'email_deliveries' && rows.some((row) => row.delivery_key === this.values.delivery_key)) return { data: null, error: { code: '23505' } }
        rows.push({ id: randomUUID(), status: 'pending', provider_idempotency_key: randomUUID(), created_at: new Date().toISOString(), ...this.values })
        return { data: null, error: null }
      }
      let matches = rows.filter((row) => this.filters.every((predicate) => predicate(row)))
      if (this.operation === 'update') for (const row of matches) Object.assign(row, this.values)
      if (this.sort) matches.sort((a, b) => String(a[this.sort]).localeCompare(String(b[this.sort])))
      if (this.slice) matches = matches.slice(...this.slice)
      return { data: structuredClone(this.singleRow ? matches[0] || null : matches), error: this.singleRow && !this.optional && !matches.length ? { message: 'Not found' } : null }
    }
  }
  return {
    state, log,
    auth: { getUser: async (token) => ({ data: { user: token === 'valid-token' ? { id: 'user-a' } : null }, error: null }) },
    from: (table) => new Query(table),
  }
}

export const ids = {
  booking: '11111111-1111-4111-8111-111111111111',
  invoice: '22222222-2222-4222-8222-222222222222',
  certificate: '33333333-3333-4333-8333-333333333333',
  delegate: '44444444-4444-4444-8444-444444444444',
}

export function fixture() {
  return {
    profiles: [{ id: 'user-a', organisation_id: 'org-a' }],
    organisations: [{ id: 'org-a', name: 'Whiteleaf', automatic_emails_enabled: false, date_format: 'DD/MM/YYYY', timezone: 'Europe/London' }],
    bookings: [{ id: ids.booking, organisation_id: 'org-a', course_name: '<First Aid>', course_delivery_type: 'private', status: 'scheduled', booking_contact_name: 'Office', booking_contact_email: 'office@example.test', date: '2027-01-01', start_time: '09:00', end_time: '17:00' }],
    booking_sessions: [{ id: 's1', organisation_id: 'org-a', booking_id: ids.booking, session_date: '2027-01-01', start_time: '09:00', end_time: '17:00', sort_order: 1 }, { id: 's2', organisation_id: 'org-a', booking_id: ids.booking, session_date: '2027-01-08', start_time: '09:00', end_time: '17:00', sort_order: 2 }],
    delegates: [{ id: ids.delegate, organisation_id: 'org-a', full_name: 'Sam Learner', email: 'learner@example.test' }],
    certificates: [{ id: ids.certificate, organisation_id: 'org-a', delegate_id: ids.delegate, learner_name: 'Sam Learner', course_name: 'First Aid', status: 'valid', verification_id: 'verify-123', expiry_date: '2027-01-01' }],
  }
}

export function businessHarness(data = fixture(), failure) {
  const db = fakeDatabase(data)
  const sent = []
  const templates = loadTs('lib/emailTemplates.ts')
  const actualDb = loadTs('lib/server/database.ts')
  class Resend {
    emails = { send: async (message, options) => {
      sent.push({ message, options })
      if (typeof failure === 'function') await failure(message, db)
      if (failure === 'throw') throw new Error('timeout')
      if (failure === 'reject' || failure === sent.length) return { error: { message: 'Rejected' }, data: null }
      return { data: { id: `message-${sent.length}` }, error: null }
    } }
  }
  const mocks = {
    resend: { Resend },
    '@/lib/server/database': { ...actualDb, adminDatabase: () => db },
    '@/lib/emailTemplates': { ...templates, getEmailTemplate: async (_kind, _org, fallback) => fallback },
    '@/lib/server/certificatePdf': { generateCertificatePdfBuffer: async () => Buffer.from('%PDF-mocked-certificate') },
  }
  const business = loadTs('lib/server/businessEmail.ts', mocks)
  const request = (body, token = 'valid-token') => new Request('https://hercules.example/api/email', {
    method: 'POST', headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  return { db, sent, business, request, mocks }
}
