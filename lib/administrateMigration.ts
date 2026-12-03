import { parseCsv } from '@/lib/importCsv'

export type ReportKind = 'clients' | 'delegates' | 'events' | 'registrations' | 'invoices' | 'catalogue' | 'trainers'
export type MigrationFiles = Record<'clients' | 'delegates' | 'events' | 'registrations' | 'invoices', string> & Partial<Record<'catalogue' | 'trainers', string>>
export type MigrationKind = 'clients' | 'delegates' | 'trainers' | 'courses' | 'bookings' | 'registrations' | 'historical_invoices'
export type MigrationRow = {
  kind: MigrationKind; report: ReportKind; row: number; key: string; fingerprint: string
  label: string; data: Record<string, any>; errors: string[]; warnings: string[]; duplicate: boolean
  candidates?: { key: string; label: string }[]; aliases: string[]
}
export type MigrationPlan = { rows: MigrationRow[]; totals: Record<ReportKind, number>; cutoff: string; warnings?: string[] }
export type MigrationChoices = { clients?: Record<string, string>; delegates?: Record<string, string> }
export const MIGRATION_BATCH_SIZE = 250
export const MIGRATION_ORDER: MigrationKind[] = ['clients', 'delegates', 'trainers', 'courses', 'bookings', 'registrations', 'historical_invoices']
const normal = (value: unknown) => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
const header = (value: string) => normal(value).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
const value = (row: Record<string, string>, name: string) => row[header(name)] || ''
const sourceIds = (row: Record<string, string>, prefix = '') => {
  const field = (suffix: string) => value(row, `${prefix}${suffix}`)
  return [...new Set([field('ID'), field('Encoded ID')].filter(Boolean))]
}
type IdentityIndex = Map<string, Map<string, MigrationRow>>
const indexIdentity = (index: IdentityIndex, ids: string[], row: MigrationRow) => {
  for (const id of ids) {
    if (!index.has(id)) index.set(id, new Map())
    for (const other of index.get(id)!.values()) if (other.key !== row.key) {
      if (!other.errors.includes('SOURCE_ALIAS_CONFLICT')) other.errors.push('SOURCE_ALIAS_CONFLICT')
      if (!row.errors.includes('SOURCE_ALIAS_CONFLICT')) row.errors.push('SOURCE_ALIAS_CONFLICT')
    }
    index.get(id)!.set(row.key, row)
  }
}
const resolveIdentity = (index: IdentityIndex, ids: string[]) => {
  if (!ids.length) return []
  const groups = ids.map((id) => index.get(id))
  if (groups.some((group) => !group?.size)) return []
  const first = [...groups[0]!.values()]
  // Both supplied identifiers must refer to the same exported entity.
  return first.filter((row) => groups.every((group) => group!.has(row.key)))
}
const emailValid = (email: string) => !email || /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)
const canonical = (value: any): string => value === null || typeof value !== 'object' ? JSON.stringify(value)
  : Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
export async function migrationFingerprint(value: unknown) {
  const bytes = new TextEncoder().encode(canonical(value))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function parseAdministrateDate(input: string): { date: string; time: string } | null {
  const raw = input.trim().replace(/^[A-Za-z]+,\s*/, '')
  const months = ['january','february','march','april','may','june','july','august','september','october','november','december']
  let year = 0, month = 0, day = 0, hours = 0, minutes = 0, seconds = 0
  const numeric = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/)
  const long = raw.match(/^(\d{1,2})[ -]([A-Za-z]+)[ -](\d{4}|\d{2})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/)
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/)
  const match = numeric || long || iso
  if (!match) return null
  if (iso) { year = +match[1]; month = +match[2]; day = +match[3] }
  else { day = +match[1]; month = numeric ? +match[2] : months.findIndex((name) => name === match[2].toLowerCase() || name.slice(0, 3) === match[2].toLowerCase()) + 1; year = +match[3] }
  if (long && match[3].length === 2) year += 2000
  hours = +(match[4] || 0); minutes = +(match[5] || 0); seconds = +(match[6] || 0)
  const date = new Date(Date.UTC(year, month - 1, day))
  if (year < 1900 || year > 2200 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || hours > 23 || minutes > 59 || seconds > 59) return null
  return { date: date.toISOString().slice(0, 10), time: match[4] ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}` : '' }
}

const required: Record<ReportKind, string[]> = {
  clients: ['Name', 'Address Street'], delegates: ['Name', 'Primary Account - Name', 'Email (Primary)'],
  events: ['Start Date', 'End Date/Time', 'Type', 'Code', 'Title', 'Parent - ID', 'Parent - Code', 'Classroom Start', 'Classroom End'],
  registrations: ['Contact - Name', 'Event - ID', 'Event - Code', 'Event - Start Date/Time'],
  invoices: ['Invoice Number', 'Gross Total', 'Net Total', 'Total Tax', 'Status'],
  catalogue: ['Code', 'Title', 'Encoded ID', 'Days', 'Default Start Time', 'Default End Time'],
  trainers: ['ID', 'Name', 'Email', 'Home Telephone Number'],
}
export function identifyAdministrateReport(text: string): ReportKind {
  const parsed = parseCsv(text)
  for (const duplicate of parsed.duplicateHeaders) {
    const copies = parsed.headers.filter((name) => name.startsWith(`${duplicate}__duplicate_`))
    if (header(duplicate) !== 'contact_encoded_id' || copies.some((copy) => parsed.rows.some((row) => row[copy] !== row[duplicate]))) {
      throw new Error('Duplicate CSV headers must be corrected before migration; repeated Contact Encoded ID columns must match exactly.')
    }
  }
  const headers = new Set(parsed.headers.map(header))
  const matches = (Object.keys(required) as ReportKind[]).filter((kind) => required[kind].every((name) => headers.has(header(name))) &&
    (!['invoices','registrations'].includes(kind) || ['ID','Encoded ID'].some((name) => headers.has(header(name)))) &&
    (kind !== 'invoices' || ['Invoice Date', 'Tax Point'].some((name) => headers.has(header(name)))))
  if (matches.length !== 1) throw new Error('Unrecognised Administrate report headers. Select the seven Administrate UTF-8 CSV reports.')
  return matches[0]
}
function readReport(text: string, kind: ReportKind) {
  if (identifyAdministrateReport(text) !== kind) throw new Error(`Wrong ${kind} report.`)
  return parseCsv(text).rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [header(key), value.trim()])))
}
const money = (input: string) => {
  const raw = input.replace(/[£,\s]/g, '')
  return /^-?\d+(?:\.\d{1,2})?$/.test(raw) ? Number(raw) : null
}

export async function buildAdministratePlan(files: MigrationFiles, choices: MigrationChoices = {}, cutoff = '2026-09-01'): Promise<MigrationPlan> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cutoff) || !parseAdministrateDate(cutoff)) throw new Error('Invalid reporting cutoff.')
  const reports = Object.fromEntries((Object.keys(required) as ReportKind[]).filter((kind) => files[kind] !== undefined).map((kind) => [kind, readReport(files[kind]!, kind)])) as Record<ReportKind, Record<string, string>[]>
  const rows: MigrationRow[] = []
  const seen = new Map<string, MigrationRow>()
  const add = async (kind: MigrationKind, report: ReportKind, index: number, key: string, label: string, data: Record<string, any>, errors: string[] = [], warnings: string[] = []) => {
    const fingerprint = await migrationFingerprint(data)
    const previous = seen.get(`${kind}:${key}`)
    const aliases = ['clients','delegates','bookings','registrations','historical_invoices'].includes(kind)
      ? sourceIds(reports[report][index]).map((id) => `id:${id}`) : []
    const row: MigrationRow = { kind, report, row: index + 2, key, aliases, label, data, fingerprint, errors, warnings, duplicate: Boolean(previous && previous.fingerprint === fingerprint) }
    if (previous && !row.duplicate) { row.errors.push('CONFLICTING_SOURCE_ID'); previous.errors.push('CONFLICTING_SOURCE_ID') }
    if (row.duplicate) row.warnings.push('IDENTICAL_SOURCE_ROW_SKIPPED')
    rows.push(row)
    if (!previous) seen.set(`${kind}:${key}`, row)
    return row
  }
  const accountIds = new Map<string, Set<string>>()
  for (const [report, nameColumn, idColumn] of [['registrations', 'Contact - Primary Account - Name', 'Contact - Primary Account - ID'], ['invoices', 'Account Invoiced - Name', 'Account Invoiced - ID']] as const) {
    for (const row of reports[report]) {
      const name = normal(value(row, nameColumn)), id = value(row, idColumn)
      if (name && id) { if (!accountIds.has(name)) accountIds.set(name, new Set()); accountIds.get(name)!.add(id) }
    }
  }
  const clientsByName = new Map<string, MigrationRow[]>()
  const clientsById: IdentityIndex = new Map()
  const clientVariants = new Map<string, Set<string>>()
  for (const source of reports.clients) {
    const name = normal(value(source, 'Name'))
    if (!clientVariants.has(name)) clientVariants.set(name, new Set())
    clientVariants.get(name)!.add(canonical(source))
  }
  await Promise.all(reports.clients.map(async (source, index) => {
    const name = value(source, 'Name'), email = value(source, 'Primary Contact - Email (Primary)')
    const data = { company: name, name: value(source, 'Primary Contact - Name') || [value(source, 'Primary Contact - First Name'), value(source, 'Primary Contact - Last Name')].filter(Boolean).join(' ') || name,
      email: email || null, phone: value(source, 'Telephone Number') || null,
      address: ['Address Unit', 'Address Street', 'Address Locality', 'Address Town', 'Address Region', 'Address Postcode'].map((field) => value(source, field)).filter(Boolean).join(', ') || null,
      notes: value(source, 'Notes') || null }
    const ids = accountIds.get(normal(name))
    const explicitIds = sourceIds(source)
    const sourceId = explicitIds[0] || value(source, 'Account ID') || (ids?.size === 1 && clientVariants.get(normal(name))?.size === 1 ? [...ids][0] : null)
    const key = sourceId ? `id:${sourceId}` : `hash:${await migrationFingerprint(data)}`
    const row = await add('clients', 'clients', index, key, name, data, [...(!name ? ['CLIENT_NAME_REQUIRED'] : []), ...(!emailValid(email) ? ['INVALID_EMAIL'] : [])], explicitIds.length ? [] : ['NO_ACCOUNT_ID_IN_CLIENT_REPORT'])
    indexIdentity(clientsById, [...explicitIds, sourceId || ''].filter(Boolean), row)
    const group = clientsByName.get(normal(name)) || []
    if (!group.some((item) => item.key === key)) group.push(row)
    clientsByName.set(normal(name), group)
  }))
  const resolveClient = (name: string, override?: string, ids: string[] = []) => {
    if (ids.length) {
      const matched = resolveIdentity(clientsById, ids)
      const chosen = matched.length === 1 && !matched[0].errors.length ? matched[0] : null
      return { key: chosen?.key || null, error: chosen ? null : matched.length ? 'CLIENT_ID_INVALID_OR_AMBIGUOUS' : 'CLIENT_ID_NOT_FOUND_OR_CONFLICTING', candidates: [] }
    }
    const group = (clientsByName.get(normal(name)) || []).filter((row) => !row.errors.length)
    if (!name) return { key: null, error: null, candidates: [] }
    const chosen = override ? group.find((row) => row.key === override) : group.length === 1 ? group[0] : null
    return { key: chosen?.key || null, error: chosen ? null : group.length ? 'AMBIGUOUS_CLIENT' : 'CLIENT_NOT_FOUND', candidates: group.map((row) => ({ key: row.key, label: `${row.label} — ${row.data.address || 'No address'}` })) }
  }
  const delegatesByName = new Map<string, MigrationRow[]>()
  const delegatesById: IdentityIndex = new Map()
  await Promise.all(reports.delegates.map(async (source, index) => {
    const name = value(source, 'Name'), clientName = value(source, 'Primary Account - Name'), email = value(source, 'Email (Primary)')
    const extraMobile = value(source, 'Telephone Number') && value(source, 'Mobile') ? `Mobile: ${value(source, 'Mobile')}` : ''
    const identity = { full_name: name, client_name: clientName, email: email || null, phone: value(source, 'Telephone Number') || value(source, 'Mobile') || null, notes: [value(source, 'Notes'), extraMobile].filter(Boolean).join('\n') || null }
    const explicitIds = sourceIds(source)
    const contactId = explicitIds[0] || value(source, 'Contact ID')
    const key = contactId ? `id:${contactId}` : `hash:${await migrationFingerprint(identity)}`
    const client = resolveClient(clientName, choices.clients?.[key], sourceIds(source, 'Primary Account - '))
    const errors = [...(!name || normal(name)==='unnamed delegate' ? ['DELEGATE_NAME_REQUIRED'] : []), ...(!emailValid(email) ? ['INVALID_EMAIL'] : []), ...(client.error ? [client.error] : [])]
    const row = await add('delegates', 'delegates', index, key, name, { ...identity, client_key: client.key }, errors, explicitIds.length ? [] : ['NO_CONTACT_ID_IN_EXPORT'])
    indexIdentity(delegatesById, explicitIds, row)
    if (client.error) row.candidates = client.candidates
    const lookup = `${normal(name)}|${client.key || ''}`
    const group = delegatesByName.get(lookup) || []
    if (!group.some((item) => item.key === key)) group.push(row)
    delegatesByName.set(lookup, group)
  }))

  const coursesById: IdentityIndex = new Map()
  const trainerIds: IdentityIndex = new Map()
  const trainersByName = new Map<string, MigrationRow[]>()
  for (const [index, source] of (reports.catalogue || []).entries()) {
    const encoded = value(source, 'Encoded ID'), explicit = value(source, 'ID')
    let decoded = ''
    try { decoded = atob(encoded).match(/^CourseTemplate:([0-9]+)$/)?.[1] || '' } catch { /* Opaque IDs remain opaque. */ }
    const ids = [...new Set([explicit, decoded, encoded].filter(Boolean))]
    const name = value(source, 'Title'), errors: string[] = [], warnings: string[] = []
    if (!name || !ids.length) errors.push('COURSE_ID_AND_NAME_REQUIRED')
    if (explicit && decoded && explicit !== decoded) errors.push('COURSE_IDENTIFIERS_CONFLICT')
    const daysText = value(source, 'Days'), days = daysText ? Number(daysText) : 1
    if (!Number.isInteger(days) || days < 1 || days > 366) errors.push('INVALID_COURSE_DURATION')
    if (!daysText) warnings.push('DEFAULT_DURATION_1_DAY_APPLIED')
    const times = ['Default Start Time', 'Default End Time'].map((field, index) => {
      const raw = value(source, field)
      if (!raw) { warnings.push(index ? 'DEFAULT_END_16_00_APPLIED' : 'DEFAULT_START_09_00_APPLIED'); return index ? '16:00' : '09:00' }
      if (!/^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$/.test(raw)) errors.push('INVALID_COURSE_DEFAULT_TIME')
      return raw
    })
    if (times[0] >= times[1]) warnings.push('COURSE_DEFAULT_TIME_RANGE_REQUIRES_REVIEW')
    const priceText = value(source, 'Price') || value(source, 'Default Price')
    const price = priceText ? money(priceText) : null
    if (priceText && (price === null || price < 0)) errors.push('INVALID_COURSE_PRICE')
    if (!priceText) warnings.push('COURSE_PRICE_NOT_EXPORTED')
    const capacityText = value(source, 'Capacity') || value(source, 'Maximum Delegates')
    const capacity = capacityText ? Number(capacityText) : null
    if (capacity !== null && (!Number.isInteger(capacity) || capacity < 0)) errors.push('INVALID_COURSE_CAPACITY')
    const sourceStatus = value(source, 'Status') || value(source, 'Lifecycle State') || null
    const status = ['archived','inactive','retired'].includes(normal(sourceStatus)) ? 'archived' : ['active','published'].includes(normal(sourceStatus)) ? 'active' : 'unknown'
    if (status === 'unknown') warnings.push('COURSE_STATUS_NOT_CONFIRMED')
    const row = await add('courses', 'catalogue', index, `id:${ids[0] || `missing:${index}`}`, name, {
      name, code: value(source, 'Code') || null, duration_days: days, default_start_time: times[0], default_end_time: times[1],
      timezone: 'Europe/London', default_price: price, capacity, source_status: sourceStatus, catalogue_status: status,
      notes: value(source, 'Course Summary') || value(source, 'Description') || null,
      certificate_text_1: value(source, 'Certificate Text 1') || null, certificate_text_2: value(source, 'Certificate Text 2') || null,
      certificate_validity_years: ['64','65'].includes(decoded || explicit) ? 1 : 3,
    }, errors, warnings)
    row.aliases = ids.map((id) => `id:${id}`)
    indexIdentity(coursesById, ids, row)
  }
  for (const [index, source] of (reports.trainers || []).entries()) {
    const ids = sourceIds(source), name = value(source, 'Name'), email = value(source, 'Email')
    const sourceStatus = value(source, 'Status') || null
    const row = await add('trainers', 'trainers', index, `id:${ids[0] || `missing:${index}`}`, name, {
      name, email: email || null, phone: value(source, 'Home Telephone Number') || value(source, 'Phone') || null,
      notes: value(source, 'Notes') || null, source_status: sourceStatus,
      catalogue_status: ['inactive','archived','retired'].includes(normal(sourceStatus)) ? 'inactive' : normal(sourceStatus) === 'active' ? 'active' : 'unknown',
    }, [...(!name || !ids.length ? ['TRAINER_ID_AND_NAME_REQUIRED'] : []), ...(!emailValid(email) ? ['INVALID_EMAIL'] : [])], sourceStatus ? [] : ['TRAINER_STATUS_NOT_EXPORTED'])
    row.aliases = ids.map((id) => `id:${id}`)
    indexIdentity(trainerIds, ids, row)
    const group = trainersByName.get(normal(name)) || []
    if (!group.some((item) => item.key === row.key)) group.push(row)
    trainersByName.set(normal(name), group)
  }
  const roots = reports.events.filter((row) => !value(row, 'Parent - ID'))
  const groups = new Map<string, Record<string, string>[]>()
  for (const source of reports.events.filter((row) => value(row, 'Parent - ID'))) {
    const id = value(source, 'Parent - ID')
    groups.set(id, [...(groups.get(id) || []), source])
  }
  const bookings: MigrationRow[] = []
  const bookingsByEventId: IdentityIndex = new Map()
  const matchedRoots = new Set<Record<string, string>>()
  for (const [id, days] of groups) {
    const errors: string[] = [], warnings: string[] = []
    const sessions = days.map((day) => {
      const start = parseAdministrateDate(value(day, 'Classroom Start')), end = parseAdministrateDate(value(day, 'Classroom End'))
      if (!start || !end || start.date !== end.date || !start.time || !end.time || start.time >= end.time) errors.push('INVALID_SESSION_DATE_OR_TIME')
      return { session_date: start?.date || '', start_time: start?.time || '', end_time: end?.time || '' }
    }).sort((a, b) => `${a.session_date} ${a.start_time}`.localeCompare(`${b.session_date} ${b.start_time}`))
    const uniqueSessions = Array.from(new Map(sessions.map((session) => [canonical(session), session])).values())
    const candidates = roots.filter((root) => {
      const explicitIds = [...sourceIds(root), value(root, 'Event ID')].filter(Boolean)
      if (explicitIds.length) return explicitIds.includes(id)
      return value(root, 'Code') === value(days[0], 'Parent - Code') &&
      parseAdministrateDate(value(root, 'Start Date'))?.date === uniqueSessions[0]?.session_date &&
      parseAdministrateDate(value(root, 'End Date/Time'))?.date === uniqueSessions.at(-1)?.session_date &&
      ['Type', 'IHT Account - Name', 'Location Address', 'Primary Instructor - Name', 'Course - ID', 'IHT Registration - Account Project Registration Amount'].every((column) => value(root, column) === value(days[0], column))
    })
    if (candidates.length !== 1) errors.push('PARENT_EVENT_AMBIGUOUS_OR_MISSING')
    const root = candidates[0] || days[0]
    if (candidates.length === 1) matchedRoots.add(root)
    const isPublic = normal(value(root, 'Type')) === 'public'
    if (!['public', 'iht'].includes(normal(value(root, 'Type')))) errors.push('UNKNOWN_DELIVERY_TYPE')
    if (days.some((day) => value(day, 'Lifecycle State') !== value(root, 'Lifecycle State'))) errors.push('SESSION_CANCELLATION_REVIEW')
    const clientName = value(root, 'IHT Account - Name'), client = isPublic ? { key: null, error: null } : resolveClient(clientName)
    if (!isPublic && (!clientName || client.error)) errors.push(client.error || 'PRIVATE_CLIENT_REQUIRED')
    const courseName = value(root, 'Title'), trainerName = value(root, 'Primary Instructor - Name')
    const catalogueCourses = resolveIdentity(coursesById, [value(root, 'Course - ID')].filter(Boolean))
    const catalogueCourse = catalogueCourses.length === 1 && !catalogueCourses[0].errors.length ? catalogueCourses[0] : null
    if (reports.catalogue && !catalogueCourse) errors.push('EVENT_COURSE_ID_NOT_IN_VALID_CATALOGUE')
    const courseKey = catalogueCourse?.key || (value(root, 'Course - ID') ? `id:${value(root, 'Course - ID')}` : `hash:${await migrationFingerprint(courseName)}`)
    const matchedTrainers = trainersByName.get(normal(trainerName)) || []
    const catalogueTrainer = matchedTrainers.length === 1 && !matchedTrainers[0].errors.length ? matchedTrainers[0] : null
    if (reports.trainers && trainerName && !catalogueTrainer) errors.push('EVENT_TRAINER_AMBIGUOUS_OR_MISSING')
    const trainerKey = catalogueTrainer?.key || (trainerName ? `hash:${await migrationFingerprint(normal(trainerName))}` : null)
    if (!reports.catalogue && !rows.some((row) => row.kind === 'courses' && row.key === courseKey)) await add('courses', 'events', reports.events.indexOf(root), courseKey, courseName, { name: courseName, code: value(root, 'Code'), duration_days: uniqueSessions.length })
    if (!reports.trainers && trainerKey && !rows.some((row) => row.kind === 'trainers' && row.key === trainerKey)) await add('trainers', 'events', reports.events.indexOf(root), trainerKey, trainerName, { name: trainerName })
    if (!uniqueSessions.length || uniqueSessions.some((session) => !session.session_date)) errors.push('COURSE_DAYS_REQUIRED')
    if (uniqueSessions.at(-1)?.session_date && uniqueSessions.at(-1)!.session_date < cutoff) warnings.push('BEFORE_CUTOFF_SKIPPED')
    warnings.push('PRICE_UNKNOWN', 'BOOKING_CONTACT_REQUIRES_REVIEW', 'HISTORICAL_BILLING_REQUIRES_REVIEW')
    const data = { course_name: courseName, course_code: value(root, 'Code'), course_delivery_type: isPublic ? 'public' : 'private', client_key: client.key,
      client_name: isPublic ? 'Public course' : clientName, course_key: courseKey, trainer_key: trainerKey,
      location: [value(root, 'Location Name'), value(root, 'Location Address')].filter(Boolean).join(', '),
      status: normal(value(root, 'Lifecycle State')) === 'cancelled' ? 'cancelled' : 'scheduled',
      sessions: uniqueSessions, price: null, booking_contact_name: null, booking_contact_email: null,
      notes: 'Imported from Administrate. Booking contact, pricing and previous invoicing require review.' }
    const row = await add('bookings', 'events', reports.events.indexOf(root), `id:${sourceIds(root)[0] || id}`, courseName, data, errors, warnings)
    indexIdentity(bookingsByEventId, [...sourceIds(root), id], row)
    for (const day of days) indexIdentity(bookingsByEventId, sourceIds(day), row)
    if (warnings.includes('BEFORE_CUTOFF_SKIPPED')) row.duplicate = true
    bookings.push(row)
  }
  for (const root of roots.filter((root) => !matchedRoots.has(root))) {
    // Never manufacture an event ID from repeated course codes.
    await add('bookings', 'events', reports.events.indexOf(root), `unresolved:${await migrationFingerprint(root)}`, value(root, 'Title'), {}, ['EVENT_ID_OR_SESSION_GROUP_REQUIRES_REVIEW'])
  }

  // Child event IDs are absent from the event report. Resolve whole cohorts by
  // course/day and explicit parent registrations, never by repeated Code alone.
  const contactIdentity = (source: Record<string, string>) => [value(source, 'Contact - Name'), value(source, 'Contact - Primary Account - Name'), value(source, 'Contact - Email (Primary)')].map(normal).join('|')
  const parentMemberships = new Map<string, Set<string>>()
  const registrationGroups = new Map<string, Record<string, string>[]>()
  for (const source of reports.registrations) {
    const eventId = value(source, 'Event - ID'), parent = bookings.find((booking) => booking.key === `id:${eventId}`)
    if (parent && value(source, 'Contact - Name')) {
      const identity = contactIdentity(source)
      if (!parentMemberships.has(identity)) parentMemberships.set(identity, new Set())
      parentMemberships.get(identity)!.add(parent.key)
    }
    registrationGroups.set(eventId, [...(registrationGroups.get(eventId) || []), source])
  }
  const eventDestinations = new Map<string, MigrationRow[]>()
  const eventEntities = new Map<string, Set<Record<string, string>>>()
  for (const event of reports.events) for (const id of sourceIds(event)) {
    if (!eventEntities.has(id)) eventEntities.set(id, new Set())
    eventEntities.get(id)!.add(event)
  }
  const referencedEvents = (ids: string[]) => ids.length
    ? [...(eventEntities.get(ids[0]) || [])].filter((event) => ids.every((id) => eventEntities.get(id)?.has(event))) : []
  const explicitSessionParents = new Map<string, Set<string>>()
  for (const session of reports.events) {
    const sessionId = value(session, 'ID') || value(session, 'Event ID')
    const parentId = value(session, 'Parent - ID')
    if (sessionId && parentId) {
      if (!explicitSessionParents.has(sessionId)) explicitSessionParents.set(sessionId, new Set())
      explicitSessionParents.get(sessionId)!.add(`id:${parentId}`)
    }
  }
  for (const [eventId, registrations] of registrationGroups) {
    if (reports.events.some((event) => sourceIds(event).length)) {
      const ids = [...new Set(registrations.flatMap((registration) => sourceIds(registration, 'Event - ')))]
      eventDestinations.set(eventId, referencedEvents(ids).length === 1 ? resolveIdentity(bookingsByEventId, ids) : [])
      continue
    }
    const direct = bookings.filter((booking) => booking.key === `id:${eventId}`)
    if (direct.length) { eventDestinations.set(eventId, direct); continue }
    if (explicitSessionParents.has(eventId)) {
      eventDestinations.set(eventId, bookings.filter((booking) => explicitSessionParents.get(eventId)!.has(booking.key)))
      continue
    }
    let candidates = bookings.filter((booking) => !booking.errors.length && registrations.every((source) => {
      const date = parseAdministrateDate(value(source, 'Event - Start Date/Time'))
      return date && booking.data.course_code === value(source, 'Event - Code') &&
        booking.data.sessions.some((session: any) => session.session_date === date.date) &&
        (booking.data.course_delivery_type === 'public' || !value(source, 'Contact - Primary Account - Name') || normal(booking.data.client_name) === normal(value(source, 'Contact - Primary Account - Name')))
    }))
    for (const source of registrations) {
      const knownParents = parentMemberships.get(contactIdentity(source))
      if (knownParents?.size) candidates = candidates.filter((booking) => knownParents.has(booking.key))
    }
    eventDestinations.set(eventId, candidates)
  }
  for (let index = 0; index < reports.registrations.length; index++) {
    const source = reports.registrations[index], id = sourceIds(source)[0], name = value(source, 'Contact - Name')
    const clientName = value(source, 'Contact - Primary Account - Name'), email = value(source, 'Contact - Email (Primary)')
    const errors: string[] = [], warnings: string[] = []
    const matchedBookings = eventDestinations.get(value(source, 'Event - ID')) || []
    if (matchedBookings.length !== 1 || matchedBookings[0]?.errors.length) errors.push('REGISTRATION_EVENT_UNRESOLVED')
    const parentIds = sourceIds(source, 'Event - Parent - ')
    if (parentIds.length) {
      const parents = resolveIdentity(bookingsByEventId, parentIds)
      const parentEvents = referencedEvents(parentIds)
      if (parentEvents.length !== 1 || value(parentEvents[0], 'Parent - ID') || parents.length !== 1 || matchedBookings.length !== 1 || parents[0].key !== matchedBookings[0].key) errors.push('REGISTRATION_PARENT_EVENT_CONFLICT')
    }
    const account = resolveClient(clientName, undefined, sourceIds(source, 'Contact - Primary Account - '))
    if (account.error) errors.push(account.error)
    const contactIds = [...sourceIds(source, 'Contact - '), value(source, 'Contact ID')].filter(Boolean)
    let delegates = !name && !contactIds.length ? [] : contactIds.length ? resolveIdentity(delegatesById, contactIds)
      : delegatesByName.get(`${normal(name)}|${account.key || ''}`) || []
    delegates = delegates.filter((row) => !row.duplicate)
    if (email) {
      const exact = delegates.filter((row) => normal(row.data.email) === normal(email))
      if (exact.length) delegates = exact
    }
    const override = choices.delegates?.[`id:${id}`]
    if (override) delegates = delegates.filter((row) => row.key === override)
    const unnamed = !name && !contactIds.length
    if (!unnamed && delegates.length !== 1) errors.push(delegates.length ? 'REGISTRATION_CONTACT_AMBIGUOUS' : 'REGISTRATION_CONTACT_NOT_FOUND')
    if (delegates.length === 1 && delegates[0].errors.length) errors.push('REGISTRATION_CONTACT_INVALID')
    if (delegates.length === 1 && sourceIds(source, 'Contact - Primary Account - ').length && delegates[0].data.client_key !== account.key) errors.push('REGISTRATION_CONTACT_ACCOUNT_CONFLICT')
    if (!contactIds.length) warnings.push('REGISTRATION_CONTACT_ID_NOT_EXPORTED')
    if (!id) errors.push('REGISTRATION_ID_REQUIRED')
    const booking = matchedBookings[0]
    if (unnamed) warnings.push('RESERVED_PLACE_AWAITING_DETAILS')
    const priceText=value(source,'Unit Price') || value(source,'Registration Price')
    const registrationPrice=priceText ? money(priceText) : null
    if (priceText && (registrationPrice===null || registrationPrice<0)) errors.push('INVALID_REGISTRATION_PRICE')
    const row = await add('registrations', 'registrations', index, `id:${sourceIds(source)[0] || id}`, name || (unnamed ? 'Unnamed Delegate' : ''), {
      booking_key: booking?.key || null, booking_fingerprint: booking?.fingerprint || null,
      delegate_key: delegates.length === 1 ? delegates[0].key : null,
      is_unnamed:unnamed,source_registration_id:id,pending_email:unnamed ? email || null : null,
      client_key:account.key || (booking?.data.course_delivery_type === 'private' ? booking?.data.client_key : null) || null,
      source_event_id: value(source, 'Event - ID'), source_account_id: value(source, 'Contact - Primary Account - ID'),
      unit_price: registrationPrice,booker_name:value(source,'Booker Name') || value(source,'Booking Contact Name') || null,
      booker_email:value(source,'Booker Email') || value(source,'Booking Contact Email') || null,
      booker_phone:value(source,'Booker Phone') || value(source,'Booking Contact Phone') || null,
      attendance_status: 'not_marked', result_status: 'not_assessed',
    }, errors, [...warnings, 'REGISTRATION_STATUS_NOT_EXPORTED', ...(!priceText ? ['REGISTRATION_PRICE_NOT_EXPORTED'] : [])])
    if (delegates.length > 1) row.candidates = delegates.map((delegate) => ({ key: delegate.key, label: `${delegate.label} — ${delegate.data.email || 'No email'} — ${delegate.data.phone || 'No phone'}` }))
  }
  for (let index = 0; index < reports.invoices.length; index++) {
    const source = reports.invoices[index]
    const invoiceDate = value(source, 'Invoice Date') ? parseAdministrateDate(value(source, 'Invoice Date')) : null
    const taxPoint = value(source, 'Tax Point') ? parseAdministrateDate(value(source, 'Tax Point')) : null
    const finalised = value(source, 'Date Finalised') ? parseAdministrateDate(value(source, 'Date Finalised')) : null
    const date = invoiceDate || taxPoint
    const client = resolveClient(value(source, 'Account Invoiced - Name'), undefined, sourceIds(source, 'Account Invoiced - '))
    const errors = [...(!date || (value(source, 'Invoice Date') && !invoiceDate) || (value(source, 'Tax Point') && !taxPoint) ? ['INVALID_INVOICE_REFERENCE_DATE'] : []),
      ...(value(source, 'Date Finalised') && !finalised?.time ? ['INVALID_FINALISED_DATE'] : []),
      ...(['Gross Total','Net Total','Total Tax'].some((name) => value(source, name) && money(value(source, name)) === null) ? ['INVALID_INVOICE_AMOUNT'] : []),
      ...(!sourceIds(source).length || !value(source, 'Invoice Number') ? ['INVOICE_ID_AND_NUMBER_REQUIRED'] : []), ...(client.error ? [client.error] : [])]
    const row = await add('historical_invoices', 'invoices', index, `id:${sourceIds(source)[0]}`, value(source, 'Invoice Number'), {
      source_id: sourceIds(source)[0], source_number: value(source, 'Invoice Number'), invoice_date: invoiceDate?.date || null,
      tax_point_date: taxPoint?.date || null, source_date_basis: invoiceDate ? 'invoice_date' : 'tax_point',
      date_finalised: finalised?.time ? `${finalised.date}T${finalised.time}` : null,
      client_key: client.key, client_name: value(source, 'Account Invoiced - Name'), source_account_id: value(source, 'Account Invoiced - ID'), source_status: value(source, 'Status'),
      gross_total: money(value(source, 'Gross Total')), net_total: money(value(source, 'Net Total')), tax_total: money(value(source, 'Total Tax')),
      po_number: value(source, 'Customer Reference') || null, billing_contact: value(source, 'Account Invoiced - Primary Contact - Name') || null,
      billing_email: value(source, 'Account Invoiced - Primary Contact - Email (Primary)') || null,
    }, errors, ['PAYMENT_UNKNOWN_NOT_LIVE_DEBT', 'NO_EVENT_OR_LINE_ITEMS_IN_EXPORT', ...(!invoiceDate ? ['INVOICE_DATE_NOT_EXPORTED_TAX_POINT_USED'] : [])])
    if (date && date.date < cutoff) { row.duplicate = true; row.warnings.push('BEFORE_CUTOFF_SKIPPED') }
  }
  rows.sort((a, b) => MIGRATION_ORDER.indexOf(a.kind) - MIGRATION_ORDER.indexOf(b.kind) || a.row - b.row)
  const warnings = Object.entries(files).flatMap(([kind, text]) => parseCsv(text).duplicateHeaders.length ? [`${kind}: identical repeated Contact Encoded ID column ignored`] : [])
  return { rows, totals: Object.fromEntries(Object.entries(reports).map(([key, data]) => [key, data.length])) as Record<ReportKind, number>, cutoff, warnings }
}

export const migrationImportableRows = (plan: MigrationPlan) => plan.rows.filter((row) => !row.errors.length && !row.duplicate)
export const privacySafeMigrationErrors = (plan: MigrationPlan) => ['report,row,issue', ...plan.rows.flatMap((row) => row.errors.map((code) => `${row.report},${row.row},${code}`))].join('\n')
