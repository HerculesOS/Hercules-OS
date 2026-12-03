'use client'

import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabaseClient'
import { getOrCreateAccount } from '@/lib/account'
import { formatAppDate } from '@/lib/formatters'

export default function HistoricalInvoices() {
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<any[]>([])
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open) return
    let active = true
    const timer = setTimeout(async () => {
      setLoading(true); setError('')
      try {
        const profile = await getOrCreateAccount()
        let query = supabase.from('historical_invoices').select('*', { count: 'exact' }).eq('organisation_id', profile.organisation_id)
        const term = search.trim().replace(/[%_,().]/g, ' ')
        if (term) query = query.or(`source_number.ilike.%${term}%,client_name.ilike.%${term}%,po_number.ilike.%${term}%`)
        const result = await query.order('reference_date', { ascending: false }).order('id').range((page - 1) * 20, page * 20 - 1)
        if (result.error) throw result.error
        if (active) { setRows(result.data || []); setTotal(result.count || 0) }
      } catch { if (active) setError('Historical references are unavailable. Check the migration and workspace access.') }
      finally { if (active) setLoading(false) }
    }, 250)
    return () => { active = false; clearTimeout(timer) }
  }, [open, page, search])
  return <section className="border-t border-slate-200 pt-6">
    <button className="text-sm font-semibold text-slate-700" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'} historical invoice references</button>
    {open && <div className="mt-4 space-y-4">
      <p className="text-sm text-slate-600">Imported references only. Payment status is unknown; these are excluded from live debt, revenue, overdue reminders and sending. Retain Administrate for original invoices and line items.</p>
      <input className="w-full max-w-md rounded-md border px-3 py-2 text-sm" placeholder="Search original number, client or PO..." value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} />
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : loading ? <p className="text-sm text-slate-500">Loading references...</p> : rows.length ? <div className="divide-y divide-slate-100">{rows.map((row) => <details className="py-4" key={row.id}><summary className="cursor-pointer text-sm"><span className="font-semibold">{row.source_number}</span> · {row.client_name || row.billing_contact || 'No client'} · {row.source_date_basis === 'tax_point' ? 'Tax point' : 'Invoice date'}: {formatAppDate(row.reference_date || row.invoice_date || row.tax_point_date)} · Payment unknown</summary><dl className="mt-3 grid grid-cols-1 gap-2 text-xs text-slate-600 sm:grid-cols-2"><div>Source status: {row.source_status || 'Not supplied'}</div><div>Gross: {row.gross_total == null ? 'Not supplied' : `GBP ${Number(row.gross_total).toFixed(2)}`}</div><div>PO: {row.po_number || 'Not supplied'}</div><div>Original ID: {row.source_id}</div><div>Invoice date: {row.invoice_date ? formatAppDate(row.invoice_date) : 'Not exported'}</div><div>Tax point: {row.tax_point_date ? formatAppDate(row.tax_point_date) : 'Not exported'}</div><div>Finalised: {row.date_finalised ? `${formatAppDate(String(row.date_finalised).slice(0, 10))} ${String(row.date_finalised).slice(11, 16)}` : 'Not supplied'}</div><div>Billing contact: {row.billing_contact || 'Not supplied'}</div></dl></details>)}</div> : <p className="text-sm text-slate-500">No historical references match.</p>}
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm"><span>Showing {total ? (page - 1) * 20 + 1 : 0}–{Math.min(page * 20, total)} of {total} references</span><div className="flex gap-2"><button className="rounded-md border px-3 py-2 disabled:opacity-50" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>Previous</button><button className="rounded-md border px-3 py-2 disabled:opacity-50" disabled={page * 20 >= total || loading} onClick={() => setPage(page + 1)}>Next</button></div></div>
    </div>}
  </section>
}
