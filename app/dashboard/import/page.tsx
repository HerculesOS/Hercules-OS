'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { supabase } from '@/lib/supabaseClient'
import { getOrCreateAccount } from '@/lib/account'
import AdministrateImport from './AdministrateImport'
import {
  buildBookingDelegateInsertRecord,
  buildBookingImportPreview,
  buildBookingInsertRecord,
  buildBookingSessionInsertRecords,
  buildClientImportPreview,
  buildClientInsertRecords,
  buildDelegateImportPreview,
  buildMissingClientInsertRecords,
  buildMissingClientInsertRecordsForBookingImport,
  buildMissingDelegateInsertRecordForBookingImport,
  bookingCsvTemplate,
  clientCsvTemplate,
  delegateCsvTemplate,
  fetchPaginatedImportRecords,
  getPreviewRows,
  IMPORT_BATCH_SIZE,
  IMPORT_PREVIEW_ROW_LIMIT,
  resolveImportedDelegateClientId,
  resolveImportedBookingClientId,
  resolveImportedBookingDelegateId,
  splitIntoBatches,
  parseCsv,
  type BookingImportData,
  type ClientImportData,
  type DelegateImportData,
  type ExistingBookingDelegateLinkForImport,
  type ExistingBookingForImport,
  type ExistingClientForImport,
  type ExistingCourseTemplateForImport,
  type ExistingDelegateForImport,
  type ExistingTrainerForImport,
  type ImportPreview,
} from '@/lib/importCsv'

type ImportMode = 'clients' | 'delegates' | 'bookings'

type ImportResult = {
  totalRows: number
  rowsImported: number
  clientsCreated: number
  delegatesCreated: number
  bookingsCreated: number
  sessionsCreated: number
  delegatesAttached: number
  delegateAttachmentsSkipped: number
  missingClientsCreated: number
  rowsWithWarnings: number
  duplicatesSkipped: number
  errorRowsSkipped: number
  failedBatches: number
}

const normalizeMatch = (value?: string | null) =>
  (value || '').trim().toLowerCase().replace(/\s+/g, ' ')

export default function ImportPage() {
  const [view, setView] = useState<'individual' | 'administrate'>('individual')
  const [busy, setBusy] = useState(false)
  return <div className="space-y-6">
    <nav aria-label="Import workflow" className="flex flex-wrap gap-2">
      <button className={`rounded-md border px-4 py-2 text-sm ${view === 'individual' ? 'bg-slate-700 text-white' : 'bg-white text-slate-600'}`} disabled={busy} onClick={() => setView('individual')}>Individual CSV imports</button>
      <button className={`rounded-md border px-4 py-2 text-sm ${view === 'administrate' ? 'bg-slate-700 text-white' : 'bg-white text-slate-600'}`} disabled={busy} onClick={() => setView('administrate')}>Administrate migration</button>
    </nav>
    {busy && <p className="text-sm text-slate-600">Keep this page open while the import is running.</p>}
    {view === 'administrate' ? <AdministrateImport onBusyChange={setBusy} /> : <StandardImportTools onBusyChange={setBusy} />}
  </div>
}

function StandardImportTools({ onBusyChange }: { onBusyChange: (busy: boolean) => void }) {
  const [mode, setMode] = useState<ImportMode>('clients')
  const [organisationId, setOrganisationId] = useState('')
  const [userId, setUserId] = useState<string | null>(null)
  const [clients, setClients] = useState<ExistingClientForImport[]>([])
  const [delegates, setDelegates] = useState<ExistingDelegateForImport[]>([])
  const [bookings, setBookings] = useState<ExistingBookingForImport[]>([])
  const [bookingDelegateLinks, setBookingDelegateLinks] = useState<ExistingBookingDelegateLinkForImport[]>([])
  const [trainers, setTrainers] = useState<ExistingTrainerForImport[]>([])
  const [courseTemplates, setCourseTemplates] = useState<ExistingCourseTemplateForImport[]>([])
  const [loading, setLoading] = useState(true)
  const [fileName, setFileName] = useState('')
  const [csvText, setCsvText] = useState('')
  const [createMissingClients, setCreateMissingClients] = useState(false)
  const [createMissingDelegates, setCreateMissingDelegates] = useState(false)
  const [defaultBookingType, setDefaultBookingType] = useState<'private' | 'public'>('private')
  const [importing, setImporting] = useState(false)
  const importLock = useRef(false)
  useEffect(() => { onBusyChange(importing) }, [importing, onBusyChange])
  const [importProgress, setImportProgress] = useState('')
  const [result, setResult] = useState<ImportResult | null>(null)

  const inputClass =
    'border border-slate-200 bg-white px-3 py-2 rounded-md text-sm outline-none focus:border-slate-400 focus:ring-2 focus:ring-slate-100'

  const buttonPrimary =
    'bg-slate-950 text-white px-4 py-2 rounded-md text-sm font-semibold hover:bg-slate-800 disabled:bg-slate-400 disabled:cursor-not-allowed'

  const buttonSecondary =
    'border border-slate-200 bg-white px-4 py-2 rounded-md text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:bg-slate-50 disabled:text-slate-400'

  const panelClass =
    'bg-white border border-slate-200 rounded-xl shadow-sm'

  const panelHeaderClass =
    'px-5 py-4 border-b border-slate-100'

  const load = async () => {
    setLoading(true)
    const profile = await getOrCreateAccount()
    const { data: userData } = await supabase.auth.getUser()

    setOrganisationId(profile.organisation_id)
    setUserId(userData.user?.id || null)

    try {
      const clientsData = await fetchPaginatedImportRecords<ExistingClientForImport>(
        async (from, to) =>
          await supabase
            .from('clients')
            .select('id, company, name, email')
            .eq('organisation_id', profile.organisation_id)
            .order('company', { ascending: true })
            .range(from, to)
      )

      const delegatesData = mode === 'clients' ? [] : await fetchPaginatedImportRecords<ExistingDelegateForImport>(
        async (from, to) =>
          await supabase
            .from('delegates')
            .select('id, full_name, email, client_id')
            .eq('organisation_id', profile.organisation_id)
            .order('full_name', { ascending: true })
            .range(from, to)
      )

      const bookingsData = mode !== 'bookings' ? [] : await fetchPaginatedImportRecords<ExistingBookingForImport>(
        async (from, to) =>
          await supabase
            .from('bookings')
            .select('id, course_name, course_delivery_type, client_id, client_name, location, date, end_date, start_time, end_time, booking_sessions:booking_sessions!wl_link_booking_sessions_booking_id_23a82d3c(session_date, start_time, end_time, sort_order)')
            .eq('organisation_id', profile.organisation_id)
            .range(from, to)
      )

      const bookingDelegateLinksData = mode !== 'bookings' ? [] : await fetchPaginatedImportRecords<ExistingBookingDelegateLinkForImport>(
        async (from, to) =>
          await supabase
            .from('booking_delegates')
            .select('booking_id, delegate_id')
            .eq('organisation_id', profile.organisation_id)
            .range(from, to)
      )

      const trainersData = mode !== 'bookings' ? [] : await fetchPaginatedImportRecords<ExistingTrainerForImport>(
        async (from, to) =>
          await supabase
            .from('trainers')
            .select('id, name, email')
            .eq('organisation_id', profile.organisation_id)
            .order('name', { ascending: true })
            .range(from, to)
      )

      const courseTemplatesData = mode !== 'bookings' ? [] : await fetchPaginatedImportRecords<ExistingCourseTemplateForImport>(
        async (from, to) =>
          await supabase
            .from('course_templates')
            .select('id, name, code, price, duration_days, default_start_time, default_end_time')
            .eq('organisation_id', profile.organisation_id)
            .order('name', { ascending: true })
            .range(from, to)
      )

      setClients(clientsData)
      setDelegates(delegatesData)
      setBookings(bookingsData)
      setBookingDelegateLinks(bookingDelegateLinksData)
      setTrainers(trainersData)
      setCourseTemplates(courseTemplatesData)
    } catch (error: any) {
      alert(error.message || 'Could not load import data')
      setLoading(false)
      return
    }

    setLoading(false)
  }

  useEffect(() => {
    load()
  }, [mode])

  const preview = useMemo(() => {
    if (!csvText.trim()) return null

    if (mode === 'clients') {
      return buildClientImportPreview(csvText, clients)
    }

    if (mode === 'delegates') {
      return buildDelegateImportPreview(csvText, clients, delegates, createMissingClients)
    }

    return buildBookingImportPreview(
      csvText,
      clients,
      delegates,
      bookings,
      trainers,
      courseTemplates,
      bookingDelegateLinks,
      {
        defaultDeliveryType: defaultBookingType,
        createMissingClients,
        createMissingDelegates,
      }
    )
  }, [
    bookingDelegateLinks,
    bookings,
    clients,
    courseTemplates,
    createMissingClients,
    createMissingDelegates,
    csvText,
    defaultBookingType,
    delegates,
    mode,
    trainers,
  ])

  const previewRows = useMemo(
    () => preview ? getPreviewRows(preview.rows as any[]) : [],
    [preview]
  )

  const resetUpload = () => {
    setCsvText('')
    setFileName('')
    setResult(null)
    setImportProgress('')
  }

  const clearUpload = () => {
    setCsvText('')
    setFileName('')
  }

  const switchMode = (nextMode: ImportMode) => {
    setMode(nextMode)
    resetUpload()
  }

  const downloadTemplate = (template: string, name: string) => {
    const blob = new Blob([template], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')

    link.href = url
    link.download = name
    link.click()

    URL.revokeObjectURL(url)
  }

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]

    setResult(null)
    setImportProgress('')

    if (!file) return

    try {
      const text = await file.text()
      parseCsv(text)
      setFileName(file.name)
      setCsvText(text)
    } catch {
      setCsvText('')
      alert('CSV could not be read. Check quoted fields and upload a UTF-8 CSV file.')
    }
  }

  const importClients = async (clientPreview: ImportPreview<ClientImportData>) => {
    const clientRecords = buildClientInsertRecords(
      clientPreview.rows,
      organisationId,
      userId
    )

    if (clientRecords.length === 0) {
      return {
        clientsCreated: 0,
        delegatesCreated: 0,
        bookingsCreated: 0,
        sessionsCreated: 0,
        delegatesAttached: 0,
        delegateAttachmentsSkipped: 0,
        failedBatches: 0,
      }
    }

    const batches = splitIntoBatches(clientRecords)
    let clientsCreated = 0

    for (let index = 0; index < batches.length; index += 1) {
      setImportProgress(`Importing client batch ${index + 1} of ${batches.length}`)

      const { error } = await supabase.from('clients').insert(batches[index])

      if (error) {
        throw new Error(`Client import failed at batch ${index + 1} of ${batches.length}: ${error.message}`)
      }

      clientsCreated += batches[index].length
    }

    return {
      clientsCreated,
      delegatesCreated: 0,
      bookingsCreated: 0,
      sessionsCreated: 0,
      delegatesAttached: 0,
      delegateAttachmentsSkipped: 0,
      failedBatches: 0,
    }
  }

  const importDelegates = async (delegatePreview: ImportPreview<DelegateImportData>) => {
    const rowsToImport = delegatePreview.rows.filter((row) => row.willImport)

    if (rowsToImport.length === 0) {
      return {
        clientsCreated: 0,
        delegatesCreated: 0,
        bookingsCreated: 0,
        sessionsCreated: 0,
        delegatesAttached: 0,
        delegateAttachmentsSkipped: 0,
        failedBatches: 0,
      }
    }

    const createdClientIds = new Map<string, string>()
    const createdClientIdsForRollback: string[] = []
    const missingClientRecords = buildMissingClientInsertRecords(
      rowsToImport,
      organisationId,
      userId
    )

    if (missingClientRecords.length > 0) {
      const missingClientBatches = splitIntoBatches(missingClientRecords)

      for (let index = 0; index < missingClientBatches.length; index += 1) {
        setImportProgress(`Creating missing client batch ${index + 1} of ${missingClientBatches.length}`)

        const { data, error } = await supabase
          .from('clients')
          .insert(missingClientBatches[index])
          .select('id, company, name')

        if (error) {
          throw new Error(`Missing client creation failed at batch ${index + 1} of ${missingClientBatches.length}: ${error.message}`)
        }

        ;(data || []).forEach((client) => {
          createdClientIds.set(normalizeMatch(client.company), client.id)
          createdClientIds.set(normalizeMatch(client.name), client.id)
          createdClientIdsForRollback.push(client.id)
        })
      }
    }

    const delegateRecords = rowsToImport.map((row) => {
      const clientId = resolveImportedDelegateClientId(row.data, createdClientIds)

      return {
        organisation_id: organisationId,
        client_id: clientId,
        booking_id: null,
        full_name: row.data.full_name,
        email: row.data.email || null,
        phone: row.data.phone || null,
        notes: row.data.notes || null,
      }
    })
    const delegateBatches = splitIntoBatches(delegateRecords)
    let delegatesCreated = 0

    for (let index = 0; index < delegateBatches.length; index += 1) {
      setImportProgress(`Importing delegate batch ${index + 1} of ${delegateBatches.length}`)

      const { error } = await supabase.from('delegates').insert(delegateBatches[index])

      if (error) {
        if (createdClientIdsForRollback.length > 0) {
          await supabase
            .from('clients')
            .delete()
            .eq('organisation_id', organisationId)
            .in('id', createdClientIdsForRollback)
        }

        throw new Error(`Delegate import failed at batch ${index + 1} of ${delegateBatches.length}: ${error.message}`)
      }

      delegatesCreated += delegateBatches[index].length
    }

    return {
      clientsCreated: missingClientRecords.length,
      delegatesCreated,
      bookingsCreated: 0,
      sessionsCreated: 0,
      delegatesAttached: 0,
      delegateAttachmentsSkipped: 0,
      failedBatches: 0,
    }
  }

  const importBookings = async (bookingPreview: ImportPreview<BookingImportData>) => {
    const rowsToImport = bookingPreview.rows.filter((row) => row.willImport)

    if (rowsToImport.length === 0) {
      return {
        clientsCreated: 0,
        delegatesCreated: 0,
        bookingsCreated: 0,
        sessionsCreated: 0,
        delegatesAttached: 0,
        delegateAttachmentsSkipped: 0,
        failedBatches: 0,
      }
    }

    const createdClientIds = new Map<string, string>()
    const createdClientIdsForRollback: string[] = []
    const createdDelegateIdsForRollback: string[] = []
    const createdBookingIdsForRollback: string[] = []
    const missingClientRecords = buildMissingClientInsertRecordsForBookingImport(
      rowsToImport,
      organisationId,
      userId
    )

    if (missingClientRecords.length > 0) {
      const missingClientBatches = splitIntoBatches(missingClientRecords)

      for (let index = 0; index < missingClientBatches.length; index += 1) {
        setImportProgress(`Creating missing booking client batch ${index + 1} of ${missingClientBatches.length}`)

        const { data, error } = await supabase
          .from('clients')
          .insert(missingClientBatches[index])
          .select('id, company, name')

        if (error) {
          throw new Error(`Missing client creation failed at batch ${index + 1} of ${missingClientBatches.length}: ${error.message}`)
        }

        ;(data || []).forEach((client) => {
          createdClientIds.set(normalizeMatch(client.company), client.id)
          createdClientIds.set(normalizeMatch(client.name), client.id)
          createdClientIds.set(normalizeMatch(client.company).replace(/\s+/g, ''), client.id)
          createdClientIds.set(normalizeMatch(client.name).replace(/\s+/g, ''), client.id)
          createdClientIdsForRollback.push(client.id)
        })
      }
    }

    let bookingsCreated = 0
    let sessionsCreated = 0
    let delegatesCreated = 0
    let delegatesAttached = 0
    let delegateAttachmentsSkipped = 0

    try {
      for (let index = 0; index < rowsToImport.length; index += 1) {
        const row = rowsToImport[index]
        setImportProgress(`Importing booking ${index + 1} of ${rowsToImport.length}`)

        const clientId = resolveImportedBookingClientId(row.data, createdClientIds)
        const bookingRecord = buildBookingInsertRecord(
          row,
          organisationId,
          userId,
          clientId,
          courseTemplates
        )
        const { data: bookingData, error: bookingError } = await supabase
          .from('bookings')
          .insert(bookingRecord)
          .select('id')
          .single()

        if (bookingError || !bookingData) {
          throw new Error(`Booking import failed at row ${row.rowNumber}: ${bookingError?.message || 'No booking id returned'}`)
        }

        createdBookingIdsForRollback.push(bookingData.id)

        const sessionRecords = buildBookingSessionInsertRecords(
          bookingData.id,
          organisationId,
          row.data.sessions
        )
        const { error: sessionError } = await supabase
          .from('booking_sessions')
          .insert(sessionRecords)

        if (sessionError) {
          await supabase
            .from('bookings')
            .delete()
            .eq('organisation_id', organisationId)
            .eq('id', bookingData.id)

          throw new Error(`Course days could not be saved for row ${row.rowNumber}: ${sessionError.message}`)
        }

        bookingsCreated += 1
        sessionsCreated += sessionRecords.length

        if (!row.data.delegate) continue

        let delegateId = row.data.delegate.matchedDelegateId

        if (!delegateId && row.data.delegate.shouldCreateDelegate) {
          const delegateRecord = buildMissingDelegateInsertRecordForBookingImport(
            row,
            organisationId,
            clientId
          )

          if (delegateRecord) {
            const { data: delegateData, error: delegateError } = await supabase
              .from('delegates')
              .insert(delegateRecord)
              .select('id')
              .single()

            if (delegateError || !delegateData) {
              throw new Error(`Delegate could not be created for row ${row.rowNumber}: ${delegateError?.message || 'No delegate id returned'}`)
            }

            delegateId = delegateData.id
            createdDelegateIdsForRollback.push(delegateData.id)
            delegatesCreated += 1
          }
        }

        delegateId = resolveImportedBookingDelegateId(
          row.data,
          new Map([[row.rowNumber, delegateId || '']]),
          row.rowNumber
        )

        if (!delegateId) {
          delegateAttachmentsSkipped += 1
          continue
        }

        const { error: attachError } = await supabase
          .from('booking_delegates')
          .insert(buildBookingDelegateInsertRecord(
            bookingData.id,
            organisationId,
            delegateId,
            Number(bookingRecord.price || 0)
          ))

        if (attachError) {
          throw new Error(`Delegate could not be attached for row ${row.rowNumber}: ${attachError.message}`)
        }

        delegatesAttached += 1
      }
    } catch (error) {
      if (createdBookingIdsForRollback.length > 0) {
        await supabase
          .from('bookings')
          .delete()
          .eq('organisation_id', organisationId)
          .in('id', createdBookingIdsForRollback)
      }

      if (createdDelegateIdsForRollback.length > 0) {
        await supabase
          .from('delegates')
          .delete()
          .eq('organisation_id', organisationId)
          .in('id', createdDelegateIdsForRollback)
      }

      if (createdClientIdsForRollback.length > 0) {
        await supabase
          .from('clients')
          .delete()
          .eq('organisation_id', organisationId)
          .in('id', createdClientIdsForRollback)
      }

      throw error
    }

    return {
      clientsCreated: missingClientRecords.length,
      delegatesCreated,
      bookingsCreated,
      sessionsCreated,
      delegatesAttached,
      delegateAttachmentsSkipped,
      failedBatches: 0,
    }
  }

  const confirmImport = async () => {
    if (!preview || !organisationId || importLock.current) return

    const importLabel =
      mode === 'clients'
        ? 'clients'
        : mode === 'delegates'
          ? 'delegates'
          : 'bookings'

    const confirmed = confirm(
      `Import ${preview.importableRows} ${importLabel}? Rows with errors are skipped. Likely duplicates may be skipped, while other warnings can still import.`
    )

    if (!confirmed) return

    importLock.current = true
    setImporting(true)
    setImportProgress('Preparing import...')

    try {
      const importCounts =
        mode === 'clients'
          ? await importClients(preview as ImportPreview<ClientImportData>)
          : mode === 'delegates'
            ? await importDelegates(preview as ImportPreview<DelegateImportData>)
            : await importBookings(preview as ImportPreview<BookingImportData>)

      setResult({
        totalRows: preview.totalRows,
        rowsImported:
          mode === 'clients'
            ? importCounts.clientsCreated
            : mode === 'delegates'
              ? importCounts.delegatesCreated
              : importCounts.bookingsCreated,
        ...importCounts,
        missingClientsCreated:
          mode === 'delegates' || mode === 'bookings'
            ? importCounts.clientsCreated
            : 0,
        rowsWithWarnings: preview.warningRows,
        duplicatesSkipped: preview.rows.filter(
          (row) =>
            !row.willImport &&
            row.warnings.some((warning) =>
              warning.toLowerCase().includes('already exists') ||
              warning.toLowerCase().includes('another row')
            )
        ).length,
        errorRowsSkipped: preview.errorRows,
      })

      await load()
      clearUpload()
    } catch (error: any) {
      setResult({
        totalRows: preview.totalRows,
        rowsImported: 0,
        clientsCreated: 0,
        delegatesCreated: 0,
        bookingsCreated: 0,
        sessionsCreated: 0,
        delegatesAttached: 0,
        delegateAttachmentsSkipped: 0,
        missingClientsCreated: 0,
        rowsWithWarnings: preview.warningRows,
        duplicatesSkipped: preview.rows.filter((row) => !row.willImport).length,
        errorRowsSkipped: preview.errorRows,
        failedBatches: 1,
      })
      alert(error.message || 'Import failed')
    } finally {
      importLock.current = false
      setImporting(false)
      setImportProgress('')
    }
  }

  const rowBadgeClass = (status: string) => {
    if (status === 'error') return 'bg-red-50 text-red-700 border-red-100'
    if (status === 'warning') return 'bg-amber-50 text-amber-700 border-amber-100'
    return 'bg-emerald-50 text-emerald-700 border-emerald-100'
  }

  if (loading) {
    return (
      <div className={panelClass}>
        <div className="p-5 text-sm text-slate-500">
          Loading import tools...
        </div>
      </div>
    )
  }

  return (
    <div className="grid gap-6">
      <div className={`${panelClass} overflow-hidden`}>
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto] gap-4 p-5 lg:p-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Upload {'>'} Preview {'>'} Confirm {'>'} Results
            </p>

            <h2 className="mt-2 text-xl font-semibold tracking-tight text-slate-950">
              Import clients, delegates and bookings from CSV
            </h2>

            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
              Bring spreadsheet data into Hercules OS with validation first. Nothing is saved until you confirm the preview.
            </p>
          </div>

          <div className="flex flex-wrap items-start gap-2">
            <button
              className={buttonSecondary}
              onClick={() => downloadTemplate(clientCsvTemplate, 'hercules-clients-template.csv')}
            >
              Download client CSV template
            </button>

            <button
              className={buttonSecondary}
              onClick={() => downloadTemplate(delegateCsvTemplate, 'hercules-delegates-template.csv')}
            >
              Download delegate CSV template
            </button>

            <button
              className={buttonSecondary}
              onClick={() => downloadTemplate(bookingCsvTemplate, 'hercules-bookings-template.csv')}
            >
              Download booking CSV template
            </button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className={`${panelClass} xl:col-span-4 h-fit`}>
          <div className={panelHeaderClass}>
            <h2 className="text-sm font-semibold text-slate-950">
              1. Choose import type
            </h2>
          </div>

          <div className="p-5 grid gap-4">
            <div className="grid grid-cols-1 gap-2 rounded-xl bg-slate-100 p-1 sm:grid-cols-3">
              <button
                className={`rounded-lg px-3 py-2 text-sm font-semibold transition ${
                  mode === 'clients'
                    ? 'bg-white text-slate-950 shadow-sm'
                    : 'text-slate-500 hover:text-slate-950'
                }`}
                onClick={() => switchMode('clients')}
              >
                Import clients
              </button>

              <button
                className={`rounded-lg px-3 py-2 text-sm font-semibold transition ${
                  mode === 'delegates'
                    ? 'bg-white text-slate-950 shadow-sm'
                    : 'text-slate-500 hover:text-slate-950'
                }`}
                onClick={() => switchMode('delegates')}
              >
                Import delegates
              </button>

              <button
                className={`rounded-lg px-3 py-2 text-sm font-semibold transition ${
                  mode === 'bookings'
                    ? 'bg-white text-slate-950 shadow-sm'
                    : 'text-slate-500 hover:text-slate-950'
                }`}
                onClick={() => switchMode('bookings')}
              >
                Import bookings
              </button>
            </div>

            {mode === 'bookings' && (
              <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
                <label className="grid gap-1">
                  <span className="text-xs font-medium text-slate-500">
                    Default booking type
                  </span>

                  <select
                    className={inputClass}
                    value={defaultBookingType}
                    onChange={(event) => setDefaultBookingType(event.target.value as 'private' | 'public')}
                  >
                    <option value="private">Private bookings</option>
                    <option value="public">Public bookings</option>
                  </select>
                </label>

                <p className="text-xs leading-5 text-slate-500">
                  Used only when the CSV does not include public/private or delivery type.
                </p>
              </div>
            )}

            {(mode === 'delegates' || mode === 'bookings') && (
              <label className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={createMissingClients}
                  onChange={(event) => setCreateMissingClients(event.target.checked)}
                />

                <span>
                  Create missing clients named in the CSV. Existing client matches stay limited to this organisation.
                </span>
              </label>
            )}

            {mode === 'bookings' && (
              <label className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={createMissingDelegates}
                  onChange={(event) => setCreateMissingDelegates(event.target.checked)}
                />

                <span>
                  Create missing delegates from booking rows when no safe existing delegate match is found.
                </span>
              </label>
            )}

            <div>
              <label className="text-xs font-medium text-slate-500">
                CSV file
              </label>

              <input
                className={`${inputClass} mt-1 w-full`}
                type="file"
                accept=".csv,text/csv"
                onChange={handleFileChange}
              />

              {fileName && (
                <p className="mt-2 text-xs text-slate-500">
                  Selected: {fileName}
                </p>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs leading-5 text-slate-500">
              <p className="font-semibold text-slate-700">
                Current workspace data
              </p>

              <p className="mt-2">
                {clients.length} clients, {delegates.length} delegates and {bookings.length} bookings will be checked for duplicates before import.
              </p>

              <p className="mt-2">
                Large CSV files are imported in batches of {IMPORT_BATCH_SIZE}. You do not need to split files manually.
              </p>
            </div>
          </div>
        </div>

        <div className="xl:col-span-8 grid gap-6">
          {result && (
            <div className="rounded-xl border border-emerald-100 bg-emerald-50 p-5 text-sm text-emerald-800">
              <p className="font-semibold">
                Import complete
              </p>

              <p className="mt-2">
                Total rows: {result.totalRows} - Rows imported: {result.rowsImported} - Bookings created: {result.bookingsCreated} - Sessions created: {result.sessionsCreated} - Clients created: {result.clientsCreated} - Delegates created: {result.delegatesCreated} - Delegates attached: {result.delegatesAttached} - Delegate attachments skipped: {result.delegateAttachmentsSkipped} - Missing clients created: {result.missingClientsCreated} - Warnings: {result.rowsWithWarnings} - Duplicates skipped: {result.duplicatesSkipped} - Error rows skipped: {result.errorRowsSkipped} - Failed batches: {result.failedBatches}
              </p>
            </div>
          )}

          <div className={panelClass}>
            <div className={`${panelHeaderClass} flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between`}>
              <div>
                <h2 className="text-sm font-semibold text-slate-950">
                  2. Preview
                </h2>

                <p className="text-xs text-slate-500 mt-0.5">
                  Review every row before saving.
                </p>
              </div>

              <button
                className={buttonPrimary}
                onClick={confirmImport}
                disabled={!preview || preview.importableRows === 0 || importing}
              >
                {importing ? 'Importing...' : 'Confirm import'}
              </button>
            </div>

            {importProgress && (
              <div className="mx-5 mt-5 rounded-xl border border-sky-100 bg-sky-50 p-4 text-sm text-sky-800">
                {importProgress}
              </div>
            )}

            {!preview ? (
              <div className="p-8 text-center">
                <p className="text-sm font-semibold text-slate-950">
                  No CSV uploaded yet
                </p>

                <p className="mt-2 text-sm text-slate-500">
                  Download a template, add your data, then upload it here.
                </p>
              </div>
            ) : (
              <div>
                <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 p-5 border-b border-slate-100">
                  <SummaryPill label="Rows" value={preview.totalRows} />
                  <SummaryPill label="Importing" value={preview.importableRows} tone="green" />
                  <SummaryPill label="Warnings" value={preview.warningRows} tone="amber" />
                  <SummaryPill label="Errors" value={preview.errorRows} tone="red" />
                  <SummaryPill label="Skipped" value={preview.skippedRows} />
                </div>

                {preview.totalRows > IMPORT_PREVIEW_ROW_LIMIT && (
                  <div className="mx-5 mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
                    Showing first {IMPORT_PREVIEW_ROW_LIMIT} rows of {preview.totalRows} detected. All valid rows will be imported when confirmed.
                  </div>
                )}

                {preview.missingHeaders.length > 0 && (
                  <div className="mx-5 mt-5 rounded-xl border border-red-100 bg-red-50 p-4 text-sm text-red-700">
                    Missing required column: {preview.missingHeaders.join(', ')}
                  </div>
                )}

                {preview.duplicateHeaders.length > 0 && (
                  <div className="mx-5 mt-5 rounded-xl border border-amber-100 bg-amber-50 p-4 text-sm text-amber-800">
                    Duplicate column headers found: {preview.duplicateHeaders.join(', ')}. The first matching column will be used.
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full min-w-[760px] text-sm">
                    <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-5 py-3">Row</th>
                        <th className="px-5 py-3">Record</th>
                        <th className="px-5 py-3">Contact</th>
                        <th className="px-5 py-3">Status</th>
                        <th className="px-5 py-3">Notes</th>
                      </tr>
                    </thead>

                    <tbody className="divide-y divide-slate-100">
                      {previewRows.map((row) => {
                        const data: any = row.data
                        const recordName =
                          mode === 'clients'
                            ? data.client_name || 'Unnamed client'
                            : mode === 'delegates'
                              ? data.full_name || 'Unnamed delegate'
                              : data.course_name || 'Unnamed booking'
                        const contact =
                          mode === 'clients'
                            ? [data.primary_contact, data.email, data.phone].filter(Boolean).join(' - ') || 'No contact detail'
                            : mode === 'delegates'
                              ? data.email || data.clientPreview || 'No contact detail'
                              : [
                                  data.booking_contact_name,
                                  data.booking_contact_email,
                                  data.booking_contact_phone,
                                ].filter(Boolean).join(' - ') || 'No booking contact'
                        const clientDetail = mode === 'clients'
                          ? [data.address && `Address: ${data.address}`, data.notes && `Notes: ${data.notes}`].filter(Boolean)
                          : []
                        const bookingDetail = mode === 'bookings'
                          ? [
                              `${data.course_delivery_type === 'public' ? 'Public' : 'Private'} booking`,
                              data.clientPreview,
                              data.sessions?.length
                                ? `Course days: ${data.sessions.map((session: any) => session.session_date).join(', ')}`
                                : '',
                              data.location ? `Location: ${data.location}` : '',
                              data.trainer_name
                                ? data.matchedTrainerId
                                  ? `Trainer matched: ${data.trainer_name}`
                                  : `Trainer not matched: ${data.trainer_name}`
                                : '',
                              data.matchedCourseTemplateId
                                ? 'Course template matched'
                                : 'No course template match',
                              data.delegate ? data.delegate.delegatePreview : '',
                              data.notes ? `Notes: ${data.notes}` : '',
                            ].filter(Boolean)
                          : []

                        return (
                          <tr key={row.rowNumber} className="align-top">
                            <td className="px-5 py-4 text-slate-500">
                              {row.rowNumber}
                            </td>

                            <td className="px-5 py-4">
                              <p className="font-semibold text-slate-950">
                                {recordName}
                              </p>

                              {mode === 'delegates' && (
                                <p className="mt-1 text-xs text-slate-500">
                                  {data.clientPreview}
                                </p>
                              )}

                              {mode === 'bookings' && bookingDetail.length > 0 && (
                                <div className="mt-2 grid gap-1 text-xs leading-5 text-slate-500">
                                  {bookingDetail.map((detail: string) => (
                                    <p key={detail}>
                                      {detail}
                                    </p>
                                  ))}
                                </div>
                              )}

                              {mode === 'clients' && clientDetail.length > 0 && (
                                <div className="mt-2 grid gap-1 text-xs leading-5 text-slate-500">
                                  {clientDetail.map((detail: string) => (
                                    <p key={detail}>
                                      {detail}
                                    </p>
                                  ))}
                                </div>
                              )}
                            </td>

                            <td className="px-5 py-4 text-slate-600">
                              {contact}
                            </td>

                            <td className="px-5 py-4">
                              <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${rowBadgeClass(row.status)}`}>
                                {row.willImport ? 'Will import' : row.status === 'error' ? 'Error' : 'Will skip'}
                              </span>
                            </td>

                            <td className="px-5 py-4 text-xs leading-5 text-slate-500">
                              {[...row.errors, ...row.warnings].length > 0 ? (
                                <ul className="grid gap-1">
                                  {[...row.errors, ...row.warnings].map((message) => (
                                    <li key={message}>
                                      {message}
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                'Ready'
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {preview.rows.length === 0 && (
                  <div className="p-8 text-center">
                    <p className="text-sm font-semibold text-slate-950">
                      No data rows found
                    </p>

                    <p className="mt-2 text-sm text-slate-500">
                      The CSV has headers but no records to import.
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="text-xs text-slate-500">
            <Link href="/dashboard/settings" className="font-semibold text-slate-700 hover:text-slate-950">
              Back to settings
            </Link>
          </div>
        </div>
      </div>
    </div>
  )
}

function SummaryPill({
  label,
  value,
  tone = 'slate',
}: {
  label: string
  value: number
  tone?: 'slate' | 'green' | 'amber' | 'red'
}) {
  const toneClass = {
    slate: 'bg-slate-50 text-slate-700 border-slate-100',
    green: 'bg-emerald-50 text-emerald-700 border-emerald-100',
    amber: 'bg-amber-50 text-amber-700 border-amber-100',
    red: 'bg-red-50 text-red-700 border-red-100',
  }[tone]

  return (
    <div className={`rounded-xl border p-3 ${toneClass}`}>
      <p className="text-xs font-medium">
        {label}
      </p>

      <p className="mt-1 text-xl font-semibold">
        {value}
      </p>
    </div>
  )
}
