'use client'

import { useEffect, useState } from 'react'
import { Archive, ChevronDown, ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { supabase } from '@/lib/supabaseClient'
import { formatAppDate, formatAppDateTime, type OrganisationFormattingSettings } from '@/lib/formatters'
import { historicalInvoiceAmount, historicalInvoiceSearch } from '@/lib/invoiceViews'

export default function HistoricalInvoices({ active, organisationId, settings }: {
  active: boolean
  organisationId: string
  settings?: OrganisationFormattingSettings | null
}) {
  const [rows, setRows] = useState<any[]>([])
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!active || !organisationId) return
    let current = true
    setLoading(true)
    setError('')
    const timer = setTimeout(async () => {
      try {
        let query = supabase.from('historical_invoices').select('*', { count: 'exact' })
          .eq('organisation_id', organisationId)
        const filter = historicalInvoiceSearch(search)
        if (filter) query = query.or(filter)
        const result = await query.order('reference_date', { ascending: false }).order('id')
          .range((page - 1) * 20, page * 20 - 1)
        if (result.error) throw result.error
        if (current) { setRows(result.data || []); setTotal(result.count || 0) }
      } catch {
        if (current) setError('Historical invoices are unavailable. Please try again or contact the administrator.')
      } finally {
        if (current) setLoading(false)
      }
    }, 250)
    return () => { current = false; clearTimeout(timer) }
  }, [active, organisationId, page, search])

  return <section className="rounded-lg border border-slate-200 bg-white">
    <div className="space-y-4 border-b border-slate-200 p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <Archive className="mt-0.5 h-5 w-5 shrink-0 text-slate-500" aria-hidden="true" />
        <div>
          <h2 className="text-sm font-semibold text-slate-950">Historical invoices</h2>
          <p className="mt-1 text-sm text-slate-600">Imported references only. Payment status is unknown. Excluded from operational revenue, outstanding balances and overdue reminders.</p>
        </div>
      </div>
      <div className="relative max-w-lg">
        <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" aria-hidden="true" />
        <input aria-label="Search historical invoices" className="w-full rounded-md border border-slate-200 bg-white py-2.5 pl-10 pr-3 text-sm outline-none focus:border-slate-400 focus:ring-2 focus:ring-slate-100"
          placeholder="Search invoice number, client or PO..." value={search}
          onChange={event => { setSearch(event.target.value); setPage(1) }} />
      </div>
    </div>
    {error ? <p role="alert" className="p-5 text-sm text-red-700">{error}</p>
      : loading ? <p role="status" className="p-5 text-sm text-slate-500">Loading historical invoices...</p>
      : rows.length ? <div className="divide-y divide-slate-100">{rows.map(row => <details className="group px-4 py-5 sm:px-5" key={row.id}>
        <summary className="flex cursor-pointer list-none flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="break-all text-sm font-semibold text-slate-950">{row.source_number}</span>
              <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs text-slate-600">Historical</span>
              <span className="rounded border border-slate-200 px-2 py-0.5 text-xs text-slate-600">Payment unknown</span>
            </div>
            <p className="break-words text-sm text-slate-700">{row.client_name || 'Client not supplied'}</p>
            <p className="text-xs text-slate-500">{row.source_date_basis === 'tax_point' ? 'Tax point' : 'Invoice date'}: {formatAppDate(row.reference_date || row.invoice_date || row.tax_point_date, settings)}</p>
          </div>
          <div className="flex shrink-0 items-center justify-between gap-4 sm:justify-end">
            <span className="text-sm font-semibold text-slate-900">{historicalInvoiceAmount(row.gross_total)}</span>
            <ChevronDown className="h-4 w-4 text-slate-400 transition-transform group-open:rotate-180" aria-hidden="true" />
          </div>
        </summary>
        <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 border-t border-slate-100 pt-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {[
            ['Net', historicalInvoiceAmount(row.net_total)], ['Tax', historicalInvoiceAmount(row.tax_total)],
            ['Source status', row.source_status || 'Not supplied'], ['PO number', row.po_number || 'Not supplied'],
            ['Original source ID', row.source_id], ['Invoice date', row.invoice_date ? formatAppDate(row.invoice_date, settings) : 'Not exported'],
            ['Tax point', row.tax_point_date ? formatAppDate(row.tax_point_date, settings) : 'Not exported'],
            ['Finalised', row.date_finalised ? formatAppDateTime(String(row.date_finalised).slice(0, 10), String(row.date_finalised).slice(11, 16), settings) : 'Not supplied'],
            ['Billing contact', row.billing_contact || 'Not supplied'], ['Billing email', row.billing_email || 'Not supplied'],
          ].map(([label, value]) => <div className="min-w-0" key={label}><dt className="text-xs text-slate-500">{label}</dt><dd className="mt-1 break-words text-slate-700">{value}</dd></div>)}
        </dl>
        <p className="mt-4 text-xs text-slate-500">Original PDFs and line items were not exported. Refer to Administrate for the original document.</p>
      </details>)}</div>
      : <div className="p-6"><p className="text-sm font-semibold text-slate-900">{search.trim() ? 'No historical invoices match' : 'No historical invoices yet'}</p>
        {search.trim() && <p className="mt-1 text-sm text-slate-500">Try another invoice number or client.</p>}</div>}
    {!error && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 p-4 text-sm text-slate-600">
      <span aria-live="polite">{loading ? 'Loading historical invoices...' : `Showing ${total ? (page - 1) * 20 + 1 : 0}\u2013${Math.min(page * 20, total)} of ${total} historical invoices`}</span>
      <div className="flex gap-2">
        <button type="button" className="flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-2 text-sm disabled:opacity-50" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}><ChevronLeft className="h-4 w-4" aria-hidden="true" />Previous</button>
        <button type="button" className="flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-2 text-sm disabled:opacity-50" disabled={page * 20 >= total || loading} onClick={() => setPage(page + 1)}>Next<ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
      </div>
    </div>}
  </section>
}
