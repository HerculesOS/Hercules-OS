import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { loadTs } from './support/phaseOneHarness.mjs'
import { csv, migrationFiles, migrationV2Files } from './support/administrateFixtures.mjs'
const { buildAdministratePlan, migrationImportableRows, parseAdministrateDate, identifyAdministrateReport, privacySafeMigrationErrors, migrationFingerprint } = loadTs('lib/administrateMigration.ts')

describe('Administrate migration planner (synthetic exports only)', () => {
  it('preserves multiline fields, full contacts and stable account IDs without exposing values in errors', async () => {
    const plan = await buildAdministratePlan(migrationFiles())
    assert.deepEqual(JSON.parse(JSON.stringify(plan.totals)), { clients:1, delegates:2, events:3, registrations:2, invoices:1 })
    const client = plan.rows.find((r) => r.kind === 'clients')
    assert.equal(client.key,'id:account-1'); assert.equal(client.data.name,'Synthetic Contact')
    assert.equal(client.data.address,'1 Synthetic Road, Test Town, TE1 1ST')
    assert.equal(client.data.notes,'First line\nSecond line, with comma')
    assert.equal(privacySafeMigrationErrors(plan),'report,row,issue')
  })
  it('creates one parent booking, actual non-consecutive sessions, multiple learners and unknown prices', async () => {
    const plan = await buildAdministratePlan(migrationFiles())
    const bookings = plan.rows.filter((r) => r.kind === 'bookings')
    assert.equal(bookings.length,1); assert.equal(bookings[0].key,'id:parent-1')
    assert.deepEqual(Array.from(bookings[0].data.sessions,(s) => s.session_date),['2027-01-04','2027-01-11'])
    assert.equal(bookings[0].data.price,null)
    const registrations = plan.rows.filter((r) => r.kind === 'registrations')
    assert.equal(registrations.length,2); assert.ok(registrations.every((r) => r.errors.length === 0 && r.data.booking_key === 'id:parent-1' && r.data.attendance_status === 'not_marked'))
    assert.notEqual(registrations[0].data.delegate_key,registrations[1].data.delegate_key)
  })
  it('keeps historical invoices as unknown-payment references with PO and no invented event', async () => {
    const plan = await buildAdministratePlan(migrationFiles())
    const invoice = plan.rows.find((r) => r.kind === 'historical_invoices')
    assert.ok(invoice.warnings.includes('PAYMENT_UNKNOWN_NOT_LIVE_DEBT')); assert.equal(invoice.data.po_number,'SYNTHETIC-PO')
    assert.equal(invoice.data.gross_total,120); assert.equal(invoice.data.booking_id,undefined)
  })
  it('handles 15,000 shared-email delegates without limiting the import to preview rows', async () => {
    const plan = await buildAdministratePlan(migrationFiles({ delegates: 15000 }))
    assert.equal(plan.totals.delegates,15000)
    assert.equal(migrationImportableRows(plan).filter((r) => r.kind === 'delegates').length,15000)
    assert.equal(migrationImportableRows(plan).filter((r) => r.kind === 'registrations').length,15000)
  })
  it('skips identical source records, retains missing-email delegates and rejects malformed sessions', async () => {
    const files = migrationFiles()
    files.delegates += '\r\n' + files.delegates.split('\r\n')[1]
    let plan = await buildAdministratePlan(files)
    assert.equal(plan.rows.filter((r) => r.kind === 'delegates' && r.duplicate).length,1)
    files.events = files.events.replace('11/01/2027 17:00','invalid-date')
    plan = await buildAdministratePlan(files)
    assert.ok(plan.rows.some((r) => r.kind === 'bookings' && r.errors.includes('INVALID_SESSION_DATE_OR_TIME')))
    assert.ok(!privacySafeMigrationErrors(plan).includes('Synthetic'))
  })
  it('rejects duplicate/unknown headers and invalid dates, and hashes deterministically', async () => {
    assert.throws(() => identifyAdministrateReport(csv(['Name','Name','Address Street'],[['A','B','C']])), /Duplicate/)
    assert.throws(() => identifyAdministrateReport('unknown\nvalue'), /Unrecognised/)
    assert.equal(parseAdministrateDate('31/02/2027'),null)
    assert.equal(parseAdministrateDate('29/02/2028')?.date,'2028-02-29')
    assert.equal(await migrationFingerprint({ b:2,a:1 }),await migrationFingerprint({ a:1,b:2 }))
  })
  it('uses explicit source IDs and direct child-parent relationships from improved exports', async () => {
    const files = migrationFiles()
    files.clients = files.clients.replace('"Name",','"ID","Name",').replace('"Synthetic School",','"account-1","Synthetic School",')
    const events = files.events.split('\r\n')
    files.events = events.map((line,i) => `"${i === 0 ? 'ID' : i === 1 ? 'parent-1' : `child-${i-1}`}",${line}`).join('\r\n')
    const plan = await buildAdministratePlan(files)
    assert.equal(plan.rows.find((row) => row.kind === 'clients').key,'id:account-1')
    assert.equal(plan.rows.filter((row) => row.kind === 'bookings' && !row.errors.length).length,1)
    assert.equal(plan.rows.filter((row) => row.kind === 'registrations' && !row.errors.length).length,2)
  })
})

describe('Administrate V2 numeric and encoded identities', () => {
  it('resolves duplicate company names by account IDs, including encoded aliases, and preserves all course days', async () => {
    const plan = await buildAdministratePlan(migrationV2Files())
    assert.equal(plan.rows.filter((row) => row.errors.length).length,0)
    const delegates = plan.rows.filter((row) => row.kind === 'delegates')
    assert.equal(delegates[0].data.client_key,'id:100'); assert.equal(delegates[1].data.client_key,'id:101')
    const booking = plan.rows.find((row) => row.kind === 'bookings')
    assert.equal(booking.key,'id:300'); assert.deepEqual(Array.from(booking.data.sessions,(day) => day.session_date),['2027-01-04','2027-01-11'])
    assert.ok(plan.rows.filter((row) => row.kind === 'registrations').every((row) => row.data.booking_key === booking.key))
    assert.equal(plan.rows.find((row) => row.kind === 'clients').data.name,'Synthetic Contact')
  })
  it('does not pretend a tax point or finalisation timestamp is the invoice creation date', async () => {
    const plan = await buildAdministratePlan(migrationV2Files())
    const invoice = plan.rows.find((row) => row.kind === 'historical_invoices')
    assert.equal(invoice.data.invoice_date,null); assert.equal(invoice.data.tax_point_date,'2027-01-05')
    assert.equal(invoice.data.source_date_basis,'tax_point'); assert.equal(invoice.data.date_finalised,'2027-01-05T12:15:00')
    assert.equal(invoice.data.client_key,'id:100'); assert.ok(invoice.warnings.includes('INVOICE_DATE_NOT_EXPORTED_TAX_POINT_USED'))
    assert.equal(parseAdministrateDate('30-Nov-26')?.date,'2026-11-30')
  })
  it('does not fall back to names when provided account identifiers disagree', async () => {
    const files = migrationV2Files()
    files.delegates = files.delegates.replace('"100","encoded-account-100"','"100","encoded-account-101"')
    const plan = await buildAdministratePlan(files)
    assert.ok(plan.rows.find((row) => row.key === 'id:200').errors.includes('CLIENT_ID_NOT_FOUND_OR_CONFLICTING'))
  })
  it('rejects inconsistent numeric/encoded session pairs even when both belong to one booking', async () => {
    const files = migrationV2Files()
    files.registrations = files.registrations.replace('"301","encoded-session-301"','"301","encoded-session-302"')
    const plan = await buildAdministratePlan(files)
    assert.ok(plan.rows.find((row) => row.key === 'id:400').errors.includes('REGISTRATION_EVENT_UNRESOLVED'))
  })
  it('keeps different contact IDs distinct and requires a Contact ID to resolve identical name/email/account matches', async () => {
    const files = migrationV2Files()
    files.delegates += '\r\n' + files.delegates.split('\r\n')[1].replace('"200","encoded-person-200"','"202","encoded-person-202"')
    let plan = await buildAdministratePlan(files)
    assert.equal(plan.rows.filter((row) => row.kind === 'delegates' && !row.errors.length && !row.duplicate).length,3)
    assert.ok(plan.rows.find((row) => row.key === 'id:400').errors.includes('REGISTRATION_CONTACT_AMBIGUOUS'))
    files.registrations = files.registrations.split('\r\n').map((line,index) => `"${index === 0 ? 'Contact - ID' : index === 1 ? '200' : '201'}",${line}`).join('\r\n')
    plan = await buildAdministratePlan(files)
    assert.equal(plan.rows.find((row) => row.key === 'id:400').data.delegate_key,'id:200')
    assert.equal(plan.rows.find((row) => row.key === 'id:400').errors.length,0)
  })
  it('supports encoded-only account references without decoding, lowercasing or numeric coercion', async () => {
    const files = migrationV2Files()
    files.delegates = files.delegates.replaceAll('"100","encoded-account-100"','"","encoded-account-100"').replaceAll('"101","encoded-account-101"','"","encoded-account-101"')
    const plan = await buildAdministratePlan(files)
    assert.ok(plan.rows.filter((row) => row.kind === 'delegates').every((row) => !row.errors.length))
  })
  it('does not hide an invalid matched contact and attach a different same-name person instead', async () => {
    const files = migrationV2Files()
    const first = files.delegates.split('\r\n')[1]
    files.delegates += '\r\n' + first.replace('"200","encoded-person-200"','"202","encoded-person-202"')
    files.delegates = files.delegates.replace(first,first.replace('shared@example.test','invalid-email'))
    files.registrations = files.registrations.replace('shared@example.test','invalid-email')
    const plan = await buildAdministratePlan(files)
    const registration = plan.rows.find((row) => row.key === 'id:400')
    assert.equal(registration.data.delegate_key,'id:200')
    assert.ok(registration.errors.includes('REGISTRATION_CONTACT_INVALID'))
  })
})

describe('Administrate V3 Contact IDs and repeated identifier column', () => {
  const v3Files = () => {
    const files = migrationV2Files()
    files.registrations = csv(['ID','Contact - Name','Contact - Email (Primary)','Contact - Primary Account - Name','Contact - Primary Account - ID','Contact - ID','Contact - Encoded ID','Event - ID','Event - Code','Event - Start Date/Time','Event - Parent - ID','Event - Encoded ID','Contact - Encoded ID'],[
      ['400','Synthetic Learner','shared@example.test','Synthetic School','100','200','encoded-person-200','301','QA','Monday, 4 January 2027 09:00:00','300','encoded-session-301','encoded-person-200'],
      ['401','Other Learner','shared@example.test','Synthetic School','101','201','encoded-person-201','302','QA','Monday, 11 January 2027 09:00:00','300','encoded-session-302','encoded-person-201'],
      ['402','','','','','','','301','QA','Monday, 4 January 2027 09:00:00','300','encoded-session-301',''],
    ])
    return files
  }
  it('accepts exactly agreeing repeated Contact Encoded IDs and displays a warning', async () => {
    const plan = await buildAdministratePlan(v3Files())
    assert.equal(plan.rows.find((row) => row.key === 'id:400').data.delegate_key,'id:200')
    assert.equal(plan.rows.find((row) => row.key === 'id:401').data.delegate_key,'id:201')
    assert.ok(plan.warnings.some((warning) => warning.includes('identical repeated Contact Encoded ID')))
  })
  it('rejects conflicting repeated identifier columns instead of choosing a copy', async () => {
    const files = v3Files()
    files.registrations = files.registrations.replace('"encoded-session-301","encoded-person-200"','"encoded-session-301","different-contact"')
    await assert.rejects(buildAdministratePlan(files),/must match exactly/)
  })
  it('does not assign unnamed registrations without Contact IDs to unnamed delegate records', async () => {
    const files = v3Files()
    files.delegates += '\r\n' + csv(['unused'],[['999','encoded-person-999','','','','','']]).split('\r\n')[1]
    const plan = await buildAdministratePlan(files)
    const registration = plan.rows.find((row) => row.key === 'id:402')
    assert.equal(registration.data.delegate_key,null)
    assert.equal(registration.errors.length,0)
    assert.equal(registration.data.is_unnamed,true)
    assert.ok(registration.warnings.includes('RESERVED_PLACE_AWAITING_DETAILS'))
  })
})
