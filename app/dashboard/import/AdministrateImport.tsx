'use client'

import { useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabaseClient'
import { getOrCreateAccount } from '@/lib/account'
import { buildAdministratePlan, identifyAdministrateReport, migrationImportableRows, privacySafeMigrationErrors, MIGRATION_BATCH_SIZE, MIGRATION_ORDER,
  type MigrationChoices, type MigrationPlan, type MigrationRow, type ReportKind } from '@/lib/administrateMigration'

const button = 'rounded-md border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 disabled:opacity-50'
const primary = 'rounded-md bg-slate-700 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50'
type Batch = { kind: string; rows: MigrationRow[]; requestId: string }
type Outcome = { kind: string; row: number; status: string; code?: string; sessions_created?: number }

export default function AdministrateImport({ onBusyChange }: { onBusyChange: (busy: boolean) => void }) {
  const [files, setFiles] = useState<Partial<Record<ReportKind, string>>>({})
  const [plan, setPlan] = useState<MigrationPlan | null>(null)
  const [choices, setChoices] = useState<MigrationChoices>({})
  const [workspace, setWorkspace] = useState<{ id: string; name: string } | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { onBusyChange(busy) }, [busy, onBusyChange])
  const [message, setMessage] = useState('')
  const [issuesOnly, setIssuesOnly] = useState(false)
  const [confirmedWorkspace, setConfirmedWorkspace] = useState(false)
  const [allowPartial, setAllowPartial] = useState(false)
  const [outcomes, setOutcomes] = useState<Outcome[]>([])
  const [paused, setPaused] = useState(false)
  const [finished, setFinished] = useState(false)
  const lock = useRef(false)
  const queue = useRef<Batch[]>([])
  const cursor = useRef(0)

  useEffect(() => {
    let active = true
    void getOrCreateAccount().then(async (profile) => {
      const result = await supabase.from('organisations').select('id,name').eq('id', profile.organisation_id).single()
      if (active && result.data) setWorkspace(result.data)
    }).catch(() => { if (active) setMessage('Sign in to the intended workspace before importing.') })
    return () => { active = false }
  }, [])

  const upload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (lock.current) return
    setBusy(true); setMessage('Reading CSV reports...'); setPlan(null); setFinished(false); setOutcomes([]); queue.current = []; cursor.current = 0
    try {
      const next: Partial<Record<ReportKind, string>> = {}
      for (const file of Array.from(event.target.files || [])) {
        if (!/\.csv$/i.test(file.name) || file.size > 25 * 1024 * 1024) throw new Error('Select UTF-8 CSV files under 25 MB each.')
        const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
        const kind = identifyAdministrateReport(text)
        if (next[kind]) throw new Error(`Two ${kind} reports were selected. Choose one of each.`)
        next[kind] = text
      }
      if (Object.keys(next).length !== 7) throw new Error('Select all seven reports: clients, delegates, events, registrations, invoices, course catalogue and trainers.')
      setFiles(next); setChoices({}); setMessage('Seven reports ready. Build the preview before importing.')
    } catch (error) { setFiles({}); setMessage(error instanceof Error ? error.message : 'The reports could not be read.') }
    finally { setBusy(false) }
  }

  const preview = async (nextChoices = choices) => {
    if (Object.keys(files).length !== 7 || lock.current) return
    setBusy(true); setMessage('Checking identities, course days and relationships...')
    try {
      await new Promise((resolve) => setTimeout(resolve, 0))
      const next = await buildAdministratePlan(files as Record<ReportKind, string>, nextChoices)
      setPlan(next); setChoices(nextChoices); setOutcomes([]); setFinished(false); setPaused(false)
      queue.current = []; cursor.current = 0
      setMessage('Preview ready. No records have been saved.')
    } catch (error) { setPlan(null); setMessage(error instanceof Error ? error.message : 'Preview failed.') }
    finally { setBusy(false) }
  }

  const execute = async () => {
    if (lock.current || !plan || !workspace || !confirmedWorkspace) return
    const errors = plan.rows.filter((row) => row.errors.length).length
    if (errors && !allowPartial) return
    if (!queue.current.length) {
      if (!confirm(`Import valid records into ${workspace.name}? No emails, certificates or live invoices will be issued. Historical payment status stays unknown.`)) return
      const importable = migrationImportableRows(plan)
      for (const kind of MIGRATION_ORDER) {
        const rows = importable.filter((row) => row.kind === kind)
        for (let index = 0; index < rows.length; index += MIGRATION_BATCH_SIZE) queue.current.push({ kind, rows: rows.slice(index, index + MIGRATION_BATCH_SIZE), requestId: crypto.randomUUID() })
      }
    }
    lock.current = true; setBusy(true); setPaused(false)
    try {
      // Check the account again: an account switch must not silently change the destination.
      const profile = await getOrCreateAccount()
      if (profile.organisation_id !== workspace.id) throw new Error('Workspace changed. Reload and review the destination before importing.')
      for (; cursor.current < queue.current.length; cursor.current++) {
        const batch = queue.current[cursor.current]
        setMessage(`Importing batch ${cursor.current + 1} of ${queue.current.length}: ${batch.kind.replaceAll('_', ' ')}`)
        const { data, error } = await supabase.rpc('whiteleaf_import_batch', {
          p_kind: batch.kind, p_request_id: batch.requestId,
          p_rows: batch.rows.map(({ key, aliases, row, fingerprint, data }) => ({ key, aliases, row, fingerprint, data })),
        })
        if (error || !Array.isArray(data)) throw new Error('Batch was not confirmed. Check the migration SQL and connection, then retry remaining batches. The same batch ID will be reused safely.')
        setOutcomes((previous) => [...previous, ...data.map((item: any) => ({ ...item, kind: batch.kind }))])
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      setFinished(true); setMessage('Import run finished. Review counts and unresolved rows before using the migrated records.')
    } catch (error) { setPaused(true); setMessage(error instanceof Error ? error.message : 'Import paused. No successful records were deleted.') }
    finally { lock.current = false; setBusy(false) }
  }

  const downloadIssues = () => {
    if (!plan) return
    const text = privacySafeMigrationErrors(plan) + outcomes.filter((row) => row.status === 'error').map((row) => `\n${row.kind},${row.row},${row.code || 'DATABASE_VALIDATION_FAILED'}`).join('')
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'migration-issues-no-customer-details.csv'; anchor.click(); URL.revokeObjectURL(url)
  }
  const errorRows = plan?.rows.filter((row) => row.errors.length).length || 0
  const duplicateRows = plan?.rows.filter((row) => row.duplicate && !row.errors.length).length || 0
  const visible = (plan?.rows.filter((row) => !issuesOnly || row.errors.length) || []).slice(0, 100)

  return <div className="space-y-6">
    <section className="border-b border-slate-200 pb-6">
      <h2 className="text-xl font-semibold text-slate-900">Administrate migration</h2>
      <p className="mt-2 text-sm text-slate-600">Destination: <strong>{workspace?.name || 'Checking workspace...'}</strong></p>
      <p className="mt-2 text-sm text-slate-600">Seven CSV reports, including the complete course catalogue and trainers. Events and invoices from 1 September 2026. No communications are sent.</p>
      <label className="mt-5 block text-sm font-medium">Select all seven CSV reports
        <input className="mt-2 block w-full text-sm" type="file" accept=".csv" multiple disabled={busy || paused} onChange={upload} />
      </label>
      <div className="mt-4 flex flex-wrap gap-3"><button className={button} disabled={busy || Object.keys(files).length !== 7 || paused} onClick={() => preview()}>Build preview</button>
        {plan && <button className={button} onClick={downloadIssues}>Download issue codes</button>}</div>
      <p className="mt-4 text-sm text-slate-600" role="status" aria-live="polite">{message}</p>
    </section>
    {plan && <>
      <section className="space-y-4">
        <h3 className="font-semibold">Source reconciliation</h3>
        {plan.warnings?.map((warning) => <p className="text-sm text-amber-800" key={warning}>{warning}</p>)}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">{Object.entries(plan.totals).map(([kind, total]) => <div key={kind}><p className="text-xs text-slate-500 capitalize">{kind}</p><p className="mt-1 text-2xl font-semibold">{total.toLocaleString()}</p></div>)}</div>
        <p className="text-sm text-slate-600">{migrationImportableRows(plan).length.toLocaleString()} valid import operations · {errorRows.toLocaleString()} error rows · {duplicateRows.toLocaleString()} identical rows skipped · {plan.rows.filter((row) => !row.errors.length && row.warnings.length).length.toLocaleString()} rows with warnings.</p>
        <p className="text-xs text-slate-500">Session rows are combined into parent bookings. Repeated registration rows can match one delegate-booking link. Source rows and created records are therefore different totals.</p>
      </section>
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-semibold">Preview</h3><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={issuesOnly} onChange={(event) => setIssuesOnly(event.target.checked)} />Issues only</label></div>
        <p className="text-xs text-slate-500">Showing first {visible.length} matching operations. All confirmed valid operations, not just this sample, are processed in batches of 250.</p>
        <div className="overflow-x-auto rounded-lg border border-slate-200"><table className="w-full text-left text-sm"><thead className="bg-slate-50 text-xs text-slate-500"><tr><th className="p-3">Source</th><th className="p-3">Record</th><th className="p-3">Checks</th></tr></thead>
          <tbody>{visible.map((row, index) => <tr className="border-t border-slate-100 align-top" key={`${row.kind}:${row.row}:${index}`}><td className="p-3 whitespace-nowrap">{row.report} · {row.row}</td><td className="p-3 min-w-48">{row.label || 'Missing name'}<p className="mt-1 text-xs text-slate-500">{row.kind.replaceAll('_', ' ')}{row.kind === 'bookings' ? ` · ${row.data.sessions?.length || 0} course days` : ''}</p></td><td className="p-3 text-xs"><p className={row.errors.length ? 'text-red-700' : 'text-slate-600'}>{[...row.errors, ...row.warnings].join(' · ') || 'Ready'}</p>
            {row.candidates?.length && !busy && !paused && !outcomes.length ? <select aria-label={`Resolve ${row.kind} row ${row.row}`} className="mt-2 max-w-full rounded border p-2" defaultValue="" onChange={(event) => {
              const section = row.kind === 'delegates' ? 'clients' : 'delegates'
              void preview({ ...choices, [section]: { ...choices[section], [row.key]: event.target.value } })
            }}><option value="">Choose the correct source record...</option>{row.candidates.map((candidate) => <option key={candidate.key} value={candidate.key}>{candidate.label}</option>)}</select> : null}
          </td></tr>)}</tbody></table></div>
      </section>
      {!finished && <section className="space-y-4 border-t border-slate-200 pt-5">
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={confirmedWorkspace} disabled={busy || paused} onChange={(event) => setConfirmedWorkspace(event.target.checked)} />I have checked the destination workspace and reviewed the preview.</label>
        {errorRows > 0 && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={allowPartial} disabled={busy || paused} onChange={(event) => setAllowPartial(event.target.checked)} />Import valid rows and skip unresolved errors. Some related records may also fail until their dependencies are resolved.</label>}
        <button className={primary} disabled={busy || !workspace || !confirmedWorkspace || (errorRows > 0 && !allowPartial)} onClick={execute}>{busy ? 'Processing...' : paused ? 'Retry remaining batches' : 'Confirm import'}</button>
      </section>}
    </>}
    {outcomes.length > 0 && <section className="space-y-4 border-t border-slate-200 pt-5"><h3 className="font-semibold">Results</h3><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr><th className="p-2">Record type</th>{['Created','Matched','Previously imported','Failed'].map((label) => <th className="p-2" key={label}>{label}</th>)}</tr></thead><tbody>{MIGRATION_ORDER.map((kind) => <tr key={kind}><th className="p-2 font-medium">{kind.replaceAll('_', ' ')}</th>{['created','matched','already_imported','error'].map((status) => <td className="p-2" key={status}>{outcomes.filter((row) => row.kind === kind && row.status === status).length}</td>)}</tr>)}</tbody></table></div><p className="text-sm text-slate-600">Course sessions created: {outcomes.reduce((sum, row) => sum + (row.sessions_created || 0), 0)}. Historical invoices are references only: payment unknown, excluded from live debt. No attendance, pass results or send dates were assumed.</p></section>}
  </div>
}
