'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { supabase } from '@/lib/supabaseClient'
import { authenticatedFetch } from '@/lib/authenticatedFetch'
import { sendBookingEmail } from '@/lib/bookingEmailRequest'
import { getOrCreateAccount } from '@/lib/account'
import { formatAppDate, formatAppTimeRange } from '@/lib/formatters'
import { parseOptionalNonNegativeNumber } from '@/lib/numberValidation'
import { getCourseDurationDays } from '@/lib/bookingDates'
import {
  createDefaultBookingSessions,
  getBookingLegacyDateFieldsFromSessions,
  getBookingSessionDateSummary,
  getBookingSessionDatesText,
  getBookingSessionPayload,
  normalizeBookingSessions,
  type BookingSession,
} from '@/lib/bookingSessions'
import { fetchPaginatedImportRecords } from '@/lib/importCsv'
import { getComputedBookingStatus } from '@/lib/bookingStatus'
import { getDefaultBookingContactFromClient } from '@/lib/bookingEmailRecipients'
import ClientPicker from './ClientPicker'
import CourseSessionsEditor from './CourseSessionsEditor'
import SearchableSelect from '../components/SearchableSelect'

const BOOKINGS_PAGE_SIZE = 50

const cleanSearchTerm = (value: string) =>
  value.trim().replace(/[%_,]/g, ' ')

const getLocalDateValue = (date: Date) => {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')

  return `${year}-${month}-${day}`
}

const getLocalTimeValue = (date: Date) =>
  `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`

export default function BookingsPage() {
  const [bookings, setBookings] = useState<any[]>([])
  const [bookingLocations, setBookingLocations] = useState<string[]>([])
  const [clients, setClients] = useState<any[]>([])
  const [trainers, setTrainers] = useState<any[]>([])
  const [courseTemplates, setCourseTemplates] = useState<any[]>([])
  const [certificateTemplates, setCertificateTemplates] = useState<any[]>([])
  const [organisation, setOrganisation] = useState<any>(null)
  const [organisationId, setOrganisationId] = useState('')
  const [loading, setLoading] = useState(true)
  const [currentPage, setCurrentPage] = useState(1)
  const [totalBookings, setTotalBookings] = useState(0)
  const [matchingBookings, setMatchingBookings] = useState(0)
  const [privateBookingsCount, setPrivateBookingsCount] = useState(0)
  const [publicBookingsCount, setPublicBookingsCount] = useState(0)
  const [scheduledBookingsCount, setScheduledBookingsCount] = useState(0)
  const [cancelledBookingsCount, setCancelledBookingsCount] = useState(0)

  const [courseDeliveryType, setCourseDeliveryType] = useState('private')
  const [clientId, setClientId] = useState('')
  const [trainerId, setTrainerId] = useState('')
  const [courseTemplateId, setCourseTemplateId] = useState('')
  const [certificateTemplateId, setCertificateTemplateId] = useState('')
  const [courseName, setCourseName] = useState('')
  const [date, setDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [startTime, setStartTime] = useState('')
  const [endTime, setEndTime] = useState('')
  const [courseSessions, setCourseSessions] = useState<BookingSession[]>(
    createDefaultBookingSessions('', 1)
  )
  const [location, setLocation] = useState('')
  const [autoFilledLocation, setAutoFilledLocation] = useState('')
  const [bookingContactName, setBookingContactName] = useState('')
  const [bookingContactEmail, setBookingContactEmail] = useState('')
  const [bookingContactPhone, setBookingContactPhone] = useState('')
  const [autoFilledBookingContact, setAutoFilledBookingContact] = useState(false)
  const [price, setPrice] = useState('')
  const [reservedPlaceCount,setReservedPlaceCount]=useState('0')
  const [creatingBooking,setCreatingBooking]=useState(false)
  const createLock=useRef(false)
  const [notes, setNotes] = useState('')

  const [recipientEmails, setRecipientEmails] = useState<Record<string, string>>({})
  const [sendingId, setSendingId] = useState('')
  const [remindingId, setRemindingId] = useState('')

  const [editingId, setEditingId] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)

  const [editCourseDeliveryType, setEditCourseDeliveryType] = useState('private')
  const [editClientId, setEditClientId] = useState('')
  const [editTrainerId, setEditTrainerId] = useState('')
  const [editCourseTemplateId, setEditCourseTemplateId] = useState('')
  const [editCertificateTemplateId, setEditCertificateTemplateId] = useState('')
  const [editCourseName, setEditCourseName] = useState('')
  const [editDate, setEditDate] = useState('')
  const [editEndDate, setEditEndDate] = useState('')
  const [editStartTime, setEditStartTime] = useState('')
  const [editEndTime, setEditEndTime] = useState('')
  const [editCourseSessions, setEditCourseSessions] = useState<BookingSession[]>(
    createDefaultBookingSessions('', 1)
  )
  const [editLocation, setEditLocation] = useState('')
  const [editAutoFilledLocation, setEditAutoFilledLocation] = useState('')
  const [editBookingContactName, setEditBookingContactName] = useState('')
  const [editBookingContactEmail, setEditBookingContactEmail] = useState('')
  const [editBookingContactPhone, setEditBookingContactPhone] = useState('')
  const [editAutoFilledBookingContact, setEditAutoFilledBookingContact] = useState(false)
  const [editPrice, setEditPrice] = useState('')
  const [editNotes, setEditNotes] = useState('')

  const [search, setSearch] = useState('')
  const [deliveryTypeFilter, setDeliveryTypeFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [trainerFilter, setTrainerFilter] = useState('all')
  const [dateSort, setDateSort] = useState('descending')

  const inputClass =
    'border border-slate-200 bg-white px-3 py-2 rounded-md text-sm outline-none focus:border-slate-400 focus:ring-2 focus:ring-slate-100'

  const buttonSecondary =
    'border border-slate-200 px-3 py-2 rounded-md text-sm font-medium hover:bg-slate-50 disabled:bg-slate-50 disabled:text-slate-400'

  const buttonPrimary =
    'bg-slate-950 text-white px-3 py-2 rounded-md text-sm font-medium hover:bg-slate-800 disabled:bg-slate-400'

  const getMatchingIds = async (
    table: 'clients' | 'trainers',
    organisationIdValue: string,
    searchTerm: string
  ) => {
    const cleanTerm = cleanSearchTerm(searchTerm)

    if (!cleanTerm) return []

    const term = `%${cleanTerm}%`
    const searchFilter =
      table === 'clients'
        ? `company.ilike.${term},name.ilike.${term},email.ilike.${term}`
        : `name.ilike.${term},email.ilike.${term}`

    return fetchPaginatedImportRecords<any>(
      async (from, to) =>
        await supabase
          .from(table)
          .select('id')
          .eq('organisation_id', organisationIdValue)
          .or(searchFilter)
          .range(from, to)
    )
  }

  const applyBookingFilters = (
    query: any,
    searchTerm: string,
    matchingClientIds: string[],
    matchingTrainerIds: string[]
  ) => {
    let nextQuery = query

    if (deliveryTypeFilter !== 'all') {
      nextQuery = nextQuery.eq('course_delivery_type', deliveryTypeFilter)
    }

    if (statusFilter === 'completed') {
      const now = new Date()
      const today = getLocalDateValue(now)
      const currentTime = getLocalTimeValue(now)

      nextQuery = nextQuery
        .neq('status', 'cancelled')
        .or(
          [
            'status.eq.completed',
            `end_date.lt.${today}`,
            `and(end_date.is.null,date.lt.${today})`,
            `and(end_date.eq.${today},end_time.lt.${currentTime})`,
            `and(end_date.is.null,date.eq.${today},end_time.lt.${currentTime})`,
          ].join(',')
        )
    } else if (statusFilter !== 'all') {
      nextQuery = nextQuery.eq('status', statusFilter)
    }

    if (trainerFilter !== 'all') {
      nextQuery = nextQuery.eq('trainer_id', trainerFilter)
    }

    const cleanTerm = cleanSearchTerm(searchTerm)

    if (!cleanTerm) return nextQuery

    const term = `%${cleanTerm}%`
    const filters = [
      `course_name.ilike.${term}`,
      `client_name.ilike.${term}`,
      `location.ilike.${term}`,
      `notes.ilike.${term}`,
      `status.ilike.${term}`,
      `course_delivery_type.ilike.${term}`,
    ]

    if (matchingClientIds.length > 0) {
      filters.push(`client_id.in.(${matchingClientIds.join(',')})`)
    }

    if (matchingTrainerIds.length > 0) {
      filters.push(`trainer_id.in.(${matchingTrainerIds.join(',')})`)
    }

    return nextQuery.or(filters.join(','))
  }

  const load = async (page = currentPage, searchTerm = search) => {
    setLoading(true)

    const profile = await getOrCreateAccount()

    setOrganisationId(profile.organisation_id)

    const { data: organisationData } = await supabase
      .from('organisations')
      .select('*')
      .eq('id', profile.organisation_id)
      .single()

    const { data: trainersData } = await supabase
      .from('trainers')
      .select('*')
      .eq('organisation_id', profile.organisation_id)
      .order('name', { ascending: true })

    const { data: courseTemplatesData } = await supabase
      .from('course_templates')
      .select('*')
      .eq('organisation_id', profile.organisation_id)
      .order('name', { ascending: true })

    const { data: certificateTemplatesData } = await supabase
      .from('certificate_templates')
      .select('*')
      .eq('organisation_id', profile.organisation_id)
      .order('is_default', { ascending: false })
      .order('name', { ascending: true })

    const matchingClients = await getMatchingIds('clients', profile.organisation_id, searchTerm)
    const matchingTrainers = await getMatchingIds('trainers', profile.organisation_id, searchTerm)
    const from = (page - 1) * BOOKINGS_PAGE_SIZE
    const to = from + BOOKINGS_PAGE_SIZE - 1
    let bookingQuery = supabase
      .from('bookings')
      .select('*, booking_sessions:booking_sessions!wl_link_booking_sessions_booking_id_23a82d3c(*)', { count: 'exact' })
      .eq('organisation_id', profile.organisation_id)
      .range(from, to)

    bookingQuery = applyBookingFilters(
      bookingQuery,
      searchTerm,
      matchingClients.map((client) => client.id),
      matchingTrainers.map((trainer) => trainer.id)
    )

    const sortAscending = dateSort === 'ascending'
    const { data: bookingsData, count: bookingsCount, error: bookingsError } =
      await bookingQuery
        .order('date', { ascending: sortAscending })
        .order('created_at', { ascending: sortAscending })

    if (bookingsError) {
      alert(bookingsError.message)
      setLoading(false)
      return
    }

    const { count: allCount } = await supabase
      .from('bookings')
      .select('id', { count: 'exact', head: true })
      .eq('organisation_id', profile.organisation_id)

    const getBookingCount = async (column: string, value: string) => {
      const { count } = await supabase
        .from('bookings')
        .select('id', { count: 'exact', head: true })
        .eq('organisation_id', profile.organisation_id)
        .eq(column, value)

      return count || 0
    }

    const locationRows = await fetchPaginatedImportRecords<{ location?: string | null }>(
      async (fromIndex, toIndex) =>
        await supabase
          .from('bookings')
          .select('location')
          .eq('organisation_id', profile.organisation_id)
          .not('location', 'is', null)
          .range(fromIndex, toIndex)
    )

    setOrganisation(organisationData || null)
    const clientIds = [...new Set((bookingsData || []).map((booking: any) => booking.client_id).filter(Boolean))]
    const { data: pageClients } = clientIds.length
      ? await supabase.from('clients').select('*').eq('organisation_id', profile.organisation_id).in('id', clientIds)
      : { data: [] }
    setClients((current) => [...current.filter((client) => !clientIds.includes(client.id)), ...(pageClients || [])])
    setTrainers(trainersData || [])
    setCourseTemplates(courseTemplatesData || [])
    setCertificateTemplates(certificateTemplatesData || [])
    setBookings(bookingsData || [])
    setBookingLocations(
      locationRows
        .map((row) => String(row.location || '').trim())
        .filter(Boolean)
    )
    setMatchingBookings(bookingsCount || 0)
    setTotalBookings(allCount || 0)
    setPrivateBookingsCount(await getBookingCount('course_delivery_type', 'private'))
    setPublicBookingsCount(await getBookingCount('course_delivery_type', 'public'))
    setScheduledBookingsCount(await getBookingCount('status', 'scheduled'))
    setCancelledBookingsCount(await getBookingCount('status', 'cancelled'))
    setLoading(false)
  }

  useEffect(() => {
    load(1, '')
  }, [])

  useEffect(() => {
    if (!organisationId) return

    const timeout = window.setTimeout(() => {
      setCurrentPage(1)
      load(1, search)
    }, 250)

    return () => window.clearTimeout(timeout)
  }, [search, deliveryTypeFilter, statusFilter, trainerFilter, dateSort, organisationId])

  const getFormattedDate = (dateValue: string | null | undefined) => {
    return formatAppDate(dateValue, organisation)
  }

  const getFormattedTimeRange = (
    startTimeValue: string | null | undefined,
    endTimeValue: string | null | undefined
  ) => {
    return formatAppTimeRange(startTimeValue, endTimeValue, organisation)
  }

  const getFormattedDateRange = (booking: any) => {
    return getBookingSessionDateSummary(booking, getFormattedDate)
  }

  const getFormattedCourseDays = (booking: any) => {
    return getBookingSessionDatesText(
      booking,
      getFormattedDate,
      getFormattedTimeRange
    )
  }

  const getCertificateTemplateLabel = (template: any) => {
    const linkedCourse = courseTemplates.find(
      (course) => course.id === template.course_template_id
    )

    const parts = [
      template.name,
      template.is_default ? 'Default' : '',
      linkedCourse ? linkedCourse.name : 'Any course',
    ].filter(Boolean)

    return parts.join(' · ')
  }

  const trainerOptions = trainers.map((trainer) => ({
    value: trainer.id,
    label: trainer.name || 'Unnamed trainer',
    detail: [trainer.email, trainer.phone].filter(Boolean).join(' - '),
  }))
  const courseTemplateOptions = courseTemplates.map((course) => ({
    value: course.id,
    label: `${course.code ? `${course.code} - ` : ''}${course.name || 'Course template'}`,
    detail: [course.default_start_time, course.default_end_time]
      .filter(Boolean)
      .join(' - '),
    searchText: [course.notes, course.price].filter(Boolean).join(' '),
  }))

  const certificateTemplateOptions = certificateTemplates.map((template) => ({
    value: template.id,
    label: getCertificateTemplateLabel(template),
    detail: template.is_default ? 'Default template' : '',
  }))

  const findMatchingCertificateTemplateForCourse = (courseTemplateIdValue: string) => {
    if (!courseTemplateIdValue) return null

    return certificateTemplates.find(
      (template) => template.course_template_id === courseTemplateIdValue
    )
  }

  const getCertificateTemplateForBooking = (booking: any) => {
    if (!booking?.certificate_template_id) return null

    return certificateTemplates.find(
      (template) => template.id === booking.certificate_template_id
    )
  }

  const getClientForBooking = (booking: any) => {
    if (!booking?.client_id) return null

    return clients.find((client) => client.id === booking.client_id)
  }

  const getBookingClientDisplay = (booking: any) => {
    const client = getClientForBooking(booking)

    if (client?.company) return client.company

    if (booking.course_delivery_type === 'public') return 'Public course'

    return booking.client_name || 'No client'
  }

  const getLocationSuggestions = () => {
    return Array.from(
      new Set(
        bookingLocations
      )
    ).sort((a, b) => a.localeCompare(b))
  }

  const syncCourseSessions = (sessions: BookingSession[]) => {
    const selectedCourse = courseTemplates.find((course) => course.id === courseTemplateId)
    const durationDays = getCourseDurationDays(selectedCourse)
    const shouldGenerateTemplateSessions =
      sessions.length === 1 &&
      Boolean(sessions[0]?.session_date) &&
      !date &&
      durationDays > 1
    const normalizedSessions = normalizeBookingSessions({
      booking_sessions: shouldGenerateTemplateSessions
        ? createDefaultBookingSessions(
            sessions[0].session_date || '',
            durationDays,
            sessions[0].start_time || startTime,
            sessions[0].end_time || endTime
          )
        : sessions.length > 0
          ? sessions
          : createDefaultBookingSessions(date, 1, startTime, endTime),
    })

    setCourseSessions(normalizedSessions)

    const legacyFields = getBookingLegacyDateFieldsFromSessions(normalizedSessions)
    setDate(legacyFields.date)
    setEndDate(legacyFields.end_date)
    setStartTime(legacyFields.start_time || '')
    setEndTime(legacyFields.end_time || '')
  }

  const syncEditCourseSessions = (sessions: BookingSession[]) => {
    const selectedCourse = courseTemplates.find((course) => course.id === editCourseTemplateId)
    const durationDays = getCourseDurationDays(selectedCourse)
    const shouldGenerateTemplateSessions =
      sessions.length === 1 &&
      Boolean(sessions[0]?.session_date) &&
      !editDate &&
      durationDays > 1
    const normalizedSessions = normalizeBookingSessions({
      booking_sessions:
        shouldGenerateTemplateSessions
          ? createDefaultBookingSessions(
              sessions[0].session_date || '',
              durationDays,
              sessions[0].start_time || editStartTime,
              sessions[0].end_time || editEndTime
            )
          : sessions.length > 0
          ? sessions
          : createDefaultBookingSessions(editDate, 1, editStartTime, editEndTime),
    })

    setEditCourseSessions(normalizedSessions)

    const legacyFields = getBookingLegacyDateFieldsFromSessions(normalizedSessions)
    setEditDate(legacyFields.date)
    setEditEndDate(legacyFields.end_date)
    setEditStartTime(legacyFields.start_time || '')
    setEditEndTime(legacyFields.end_time || '')
  }

  const setClientAndMaybeLocation = (selectedClientId: string, loadedClient?: any) => {
    const previousAutoFill = autoFilledLocation

    if (!selectedClientId) {
      setClientId('')

      if (previousAutoFill && location === previousAutoFill) {
        setLocation('')
      }

      if (autoFilledBookingContact) {
        setBookingContactName('')
        setBookingContactEmail('')
        setBookingContactPhone('')
        setAutoFilledBookingContact(false)
      }

      setAutoFilledLocation('')
      return
    }

    setClientId(selectedClientId)

    const selectedClient = loadedClient || clients.find((client) => client.id === selectedClientId)
    const selectedAddress = selectedClient?.address || ''

    if (
      selectedAddress &&
      (courseDeliveryType === 'private' || courseDeliveryType === 'public') &&
      (!location.trim() || (previousAutoFill && location === previousAutoFill))
    ) {
      setLocation(selectedAddress)
      setAutoFilledLocation(selectedAddress)
    }

    const contactDefaults = getDefaultBookingContactFromClient(selectedClient)

    if (
      courseDeliveryType === 'private' &&
      (autoFilledBookingContact ||
        (!bookingContactName.trim() &&
          !bookingContactEmail.trim() &&
          !bookingContactPhone.trim()))
    ) {
      setBookingContactName(contactDefaults.name)
      setBookingContactEmail(contactDefaults.email)
      setBookingContactPhone(contactDefaults.phone)
      setAutoFilledBookingContact(true)
    }
  }

  const setEditClientAndMaybeLocation = (selectedClientId: string, loadedClient?: any) => {
    const previousAutoFill = editAutoFilledLocation

    if (!selectedClientId) {
      setEditClientId('')

      if (previousAutoFill && editLocation === previousAutoFill) {
        setEditLocation('')
      }

      if (editAutoFilledBookingContact) {
        setEditBookingContactName('')
        setEditBookingContactEmail('')
        setEditBookingContactPhone('')
        setEditAutoFilledBookingContact(false)
      }

      setEditAutoFilledLocation('')
      return
    }

    setEditClientId(selectedClientId)

    const selectedClient = loadedClient || clients.find((client) => client.id === selectedClientId)
    const selectedAddress = selectedClient?.address || ''

    if (
      selectedAddress &&
      (editCourseDeliveryType === 'private' || editCourseDeliveryType === 'public') &&
      (!editLocation.trim() || (previousAutoFill && editLocation === previousAutoFill))
    ) {
      setEditLocation(selectedAddress)
      setEditAutoFilledLocation(selectedAddress)
    }

    const contactDefaults = getDefaultBookingContactFromClient(selectedClient)

    if (
      editCourseDeliveryType === 'private' &&
      (editAutoFilledBookingContact ||
        (!editBookingContactName.trim() &&
          !editBookingContactEmail.trim() &&
          !editBookingContactPhone.trim()))
    ) {
      setEditBookingContactName(contactDefaults.name)
      setEditBookingContactEmail(contactDefaults.email)
      setEditBookingContactPhone(contactDefaults.phone)
      setEditAutoFilledBookingContact(true)
    }
  }

  const updateDateWithTemplateDuration = (nextDate: string) => {
    const selectedCourse = courseTemplates.find((course) => course.id === courseTemplateId)
    const durationDays = getCourseDurationDays(selectedCourse)
    const nextSessions = createDefaultBookingSessions(
      nextDate,
      durationDays,
      startTime,
      endTime
    )

    syncCourseSessions(nextSessions)
  }

  const updateEditDateWithTemplateDuration = (nextDate: string) => {
    const selectedCourse = courseTemplates.find((course) => course.id === editCourseTemplateId)
    const durationDays = getCourseDurationDays(selectedCourse)
    const nextSessions = createDefaultBookingSessions(
      nextDate,
      durationDays,
      editStartTime,
      editEndTime
    )

    syncEditCourseSessions(nextSessions)
  }

  const applyCourseTemplate = (templateId: string) => {
    setCourseTemplateId(templateId)

    const selectedCourse = courseTemplates.find(
      (course) => course.id === templateId
    )

    if (!selectedCourse) return

    setCourseName(selectedCourse.name || '')

    if (selectedCourse.default_price) {
      setPrice(String(selectedCourse.default_price))
    }

    if (selectedCourse.default_start_time) {
      setStartTime(String(selectedCourse.default_start_time).slice(0, 5))
    }

    if (selectedCourse.default_end_time) {
      setEndTime(String(selectedCourse.default_end_time).slice(0, 5))
    }

    const durationDays = getCourseDurationDays(selectedCourse)
    const templateStartTime = selectedCourse.default_start_time
      ? String(selectedCourse.default_start_time).slice(0, 5)
      : startTime
    const templateEndTime = selectedCourse.default_end_time
      ? String(selectedCourse.default_end_time).slice(0, 5)
      : endTime

    if (date) {
      syncCourseSessions(
        createDefaultBookingSessions(
          date,
          durationDays,
          templateStartTime,
          templateEndTime
        )
      )
    }

    if (selectedCourse.notes && !notes) {
      setNotes(selectedCourse.notes)
    }

    const matchingCertificateTemplate =
      findMatchingCertificateTemplateForCourse(templateId)

    if (matchingCertificateTemplate && !certificateTemplateId) {
      setCertificateTemplateId(matchingCertificateTemplate.id)
    }
  }

  const applyEditCourseTemplate = (templateId: string) => {
    setEditCourseTemplateId(templateId)

    const selectedCourse = courseTemplates.find(
      (course) => course.id === templateId
    )

    if (!selectedCourse) return

    setEditCourseName(selectedCourse.name || '')

    if (selectedCourse.default_price) {
      setEditPrice(String(selectedCourse.default_price))
    }

    if (selectedCourse.default_start_time) {
      setEditStartTime(String(selectedCourse.default_start_time).slice(0, 5))
    }

    if (selectedCourse.default_end_time) {
      setEditEndTime(String(selectedCourse.default_end_time).slice(0, 5))
    }

    const durationDays = getCourseDurationDays(selectedCourse)
    const templateStartTime = selectedCourse.default_start_time
      ? String(selectedCourse.default_start_time).slice(0, 5)
      : editStartTime
    const templateEndTime = selectedCourse.default_end_time
      ? String(selectedCourse.default_end_time).slice(0, 5)
      : editEndTime

    if (editDate) {
      syncEditCourseSessions(
        createDefaultBookingSessions(
          editDate,
          durationDays,
          templateStartTime,
          templateEndTime
        )
      )
    }

    if (selectedCourse.notes && !editNotes) {
      setEditNotes(selectedCourse.notes)
    }

    const matchingCertificateTemplate =
      findMatchingCertificateTemplateForCourse(templateId)

    if (matchingCertificateTemplate && !editCertificateTemplateId) {
      setEditCertificateTemplateId(matchingCertificateTemplate.id)
    }
  }

  const addBooking = async () => {
    if (createLock.current) return
    const normalizedSessions = normalizeBookingSessions({
      booking_sessions: courseSessions,
    })
    const legacyFields = getBookingLegacyDateFieldsFromSessions(normalizedSessions)

    if (courseDeliveryType === 'private' && !clientId) {
      alert('Private bookings require a client')
      return
    }

    if (!courseName || !legacyFields.date || normalizedSessions.length === 0) {
      alert('Course and at least one course day are required')
      return
    }

    if (normalizedSessions.some((session) => !session.session_date)) {
      alert('Each course day needs a date')
      return
    }

    const parsedPrice = parseOptionalNonNegativeNumber(price, 'Price')

    if (parsedPrice.error) {
      alert(parsedPrice.error)
      return
    }

    const placeCount=Number(reservedPlaceCount)
    if (!Number.isInteger(placeCount) || placeCount<0 || placeCount>500) { alert('Choose 0-500 reserved places');return }
    createLock.current=true;setCreatingBooking(true)
    try {
    const { data: userData } = await supabase.auth.getUser()

    const selectedClient = clients.find((c) => c.id === clientId)

    const { data: bookingData, error } = await supabase.from('bookings').insert({
      user_id: userData.user?.id,
      organisation_id: organisationId,
      course_delivery_type: courseDeliveryType,
      client_id: clientId || null,
      trainer_id: trainerId || null,
      certificate_template_id: certificateTemplateId || null,
      client_name:
        courseDeliveryType === 'public' && !selectedClient
          ? 'Public course'
          : selectedClient?.name || null,
      course_name: courseName,
      course_template_id: courseTemplateId || null,
      date: legacyFields.date,
      end_date: legacyFields.end_date || legacyFields.date,
      start_time: legacyFields.start_time,
      end_time: legacyFields.end_time,
      location,
      booking_contact_name:
        courseDeliveryType === 'private' ? bookingContactName.trim() || null : null,
      booking_contact_email:
        courseDeliveryType === 'private' ? bookingContactEmail.trim() || null : null,
      booking_contact_phone:
        courseDeliveryType === 'private' ? bookingContactPhone.trim() || null : null,
      price: parsedPrice.value,
      notes,
      status: 'scheduled',
    }).select('id').single()

    if (error) {
      alert(error.message)
      return
    }

    const { error: sessionError } = await supabase.from('booking_sessions').insert(
      getBookingSessionPayload(bookingData.id, organisationId, normalizedSessions)
    )

    if (sessionError) {
      await supabase.from('bookings').delete().eq('id', bookingData.id)
      alert(`Booking was not created because course days could not be saved: ${sessionError.message}`)
      return
    }

    if (placeCount>0) {
      const result=await supabase.rpc('reserve_booking_places',{p_booking_id:bookingData.id,p_count:placeCount,p_request_id:crypto.randomUUID(),p_client_id:clientId||null,
        p_booker_name:courseDeliveryType==='private'?bookingContactName||null:null,p_booker_email:courseDeliveryType==='private'?bookingContactEmail||null:null,p_booker_phone:courseDeliveryType==='private'?bookingContactPhone||null:null})
      if(result.error) alert('Booking created, but reserved places could not be confirmed. Open the booking and review its places before adding any more.')
    }
    setReservedPlaceCount('0')
    setCourseDeliveryType('private')
    setClientId('')
    setTrainerId('')
    setCourseTemplateId('')
    setCertificateTemplateId('')
    setCourseName('')
    setDate('')
    setEndDate('')
    setStartTime('')
    setEndTime('')
    setCourseSessions(createDefaultBookingSessions('', 1))
    setLocation('')
    setAutoFilledLocation('')
    setBookingContactName('')
    setBookingContactEmail('')
    setBookingContactPhone('')
    setAutoFilledBookingContact(false)
    setPrice('')
    setNotes('')

    setCurrentPage(1)
    load(1, search)
    } finally { createLock.current=false;setCreatingBooking(false) }
  }

  const startEditing = (booking: any) => {
    setEditingId(booking.id)
    setEditCourseDeliveryType(booking.course_delivery_type || 'private')
    setEditClientId(booking.client_id || '')
    setEditTrainerId(booking.trainer_id || '')
    setEditCourseTemplateId(booking.course_template_id || '')
    setEditCertificateTemplateId(booking.certificate_template_id || '')
    setEditCourseName(booking.course_name || '')
    setEditDate(booking.date || '')
    setEditEndDate(booking.end_date || booking.date || '')
    setEditStartTime(booking.start_time || '')
    setEditEndTime(booking.end_time || '')
    setEditCourseSessions(normalizeBookingSessions(booking))
    setEditLocation(booking.location || '')
    setEditAutoFilledLocation('')
    setEditBookingContactName(booking.booking_contact_name || '')
    setEditBookingContactEmail(booking.booking_contact_email || '')
    setEditBookingContactPhone(booking.booking_contact_phone || '')
    setEditAutoFilledBookingContact(false)
    setEditPrice(booking.price ? String(booking.price) : '')
    setEditNotes(booking.notes || '')
  }

  const cancelEditing = () => {
    setEditingId('')
    setEditCourseDeliveryType('private')
    setEditClientId('')
    setEditTrainerId('')
    setEditCourseTemplateId('')
    setEditCertificateTemplateId('')
    setEditCourseName('')
    setEditDate('')
    setEditEndDate('')
    setEditStartTime('')
    setEditEndTime('')
    setEditCourseSessions(createDefaultBookingSessions('', 1))
    setEditLocation('')
    setEditAutoFilledLocation('')
    setEditBookingContactName('')
    setEditBookingContactEmail('')
    setEditBookingContactPhone('')
    setEditAutoFilledBookingContact(false)
    setEditPrice('')
    setEditNotes('')
  }

  const saveBookingEdit = async (bookingId: string) => {
    const normalizedSessions = normalizeBookingSessions({
      booking_sessions: editCourseSessions,
    })
    const legacyFields = getBookingLegacyDateFieldsFromSessions(normalizedSessions)

    if (editCourseDeliveryType === 'private' && !editClientId) {
      alert('Private bookings require a client')
      return
    }

    if (!editCourseName || !legacyFields.date || normalizedSessions.length === 0) {
      alert('Course and at least one course day are required')
      return
    }

    if (normalizedSessions.some((session) => !session.session_date)) {
      alert('Each course day needs a date')
      return
    }

    const parsedPrice = parseOptionalNonNegativeNumber(editPrice, 'Price')

    if (parsedPrice.error) {
      alert(parsedPrice.error)
      return
    }

    setSavingEdit(true)

    const selectedClient = clients.find((c) => c.id === editClientId)

    const { error } = await supabase
      .from('bookings')
      .update({
        course_delivery_type: editCourseDeliveryType,
        client_id: editClientId || null,
        trainer_id: editTrainerId || null,
        certificate_template_id: editCertificateTemplateId || null,
        client_name:
          editCourseDeliveryType === 'public' && !selectedClient
            ? 'Public course'
            : selectedClient?.name || null,
        course_name: editCourseName,
        course_template_id: editCourseTemplateId || null,
        date: legacyFields.date,
        end_date: legacyFields.end_date || legacyFields.date,
        start_time: legacyFields.start_time,
        end_time: legacyFields.end_time,
        location: editLocation,
        booking_contact_name:
          editCourseDeliveryType === 'private'
            ? editBookingContactName.trim() || null
            : null,
        booking_contact_email:
          editCourseDeliveryType === 'private'
            ? editBookingContactEmail.trim() || null
            : null,
        booking_contact_phone:
          editCourseDeliveryType === 'private'
            ? editBookingContactPhone.trim() || null
            : null,
        price: parsedPrice.value,
        notes: editNotes,
      })
      .eq('id', bookingId)

    if (error) {
      setSavingEdit(false)
      alert(error.message)
      return
    }

    const { error: deleteSessionsError } = await supabase
      .from('booking_sessions')
      .delete()
      .eq('booking_id', bookingId)
      .eq('organisation_id', organisationId)

    if (deleteSessionsError) {
      setSavingEdit(false)
      alert(deleteSessionsError.message)
      return
    }

    const { error: insertSessionsError } = await supabase
      .from('booking_sessions')
      .insert(getBookingSessionPayload(bookingId, organisationId, normalizedSessions))

    setSavingEdit(false)

    if (insertSessionsError) {
      alert(insertSessionsError.message)
      return
    }

    cancelEditing()
    load(currentPage, search)
  }

  const updateBookingStatus = async (
    bookingId: string,
    newStatus: string
  ) => {
    const { error } = await supabase
      .from('bookings')
      .update({
        status: newStatus,
      })
      .eq('id', bookingId)

    if (error) {
      alert(error.message)
      return
    }

    load(currentPage, search)
  }

  const deleteBooking = async (bookingId: string) => {
    const confirmDelete = confirm(
      'Are you sure you want to delete this booking? This cannot be undone.'
    )

    if (!confirmDelete) return

    const { error } = await supabase
      .from('bookings')
      .delete()
      .eq('id', bookingId)

    if (error) {
      alert(`Could not delete booking: ${error.message}`)
      return
    }

    load(currentPage, search)
  }

  const getTrainerForBooking = (booking: any) => {
    return trainers.find((trainer) => trainer.id === booking.trainer_id)
  }

  const getRecipientEmailForBooking = (booking: any) => {
    const client = getClientForBooking(booking)
    return recipientEmails[booking.id] || booking.booking_contact_email || client?.email || ''
  }

  const sendBookingConfirmation = async (booking: any) => {
    if (
      booking.course_delivery_type !== 'public' &&
      !booking.booking_contact_email
    ) {
      alert('Add a booking contact email before sending.')
      return
    }

    setSendingId(booking.id)

    const response = await sendBookingEmail('confirmation', booking.id)

    const result = await response.json()

    setSendingId('')

    if (!response.ok) {
      alert(result.error?.message || result.error || 'Email failed')
      return
    }

    const summary = result.summary || {}

    if (summary.recipientMode === 'public') {
      alert(
        `Booking confirmation sent to ${summary.sent || 0} delegate email address(es). Missing email: ${summary.skippedMissingEmail || 0}. Failed: ${summary.failed || 0}.`
      )
    } else {
      alert(summary.skippedAlreadySent && !summary.sent ? 'Already sent; no duplicate confirmation was sent.' : 'Booking confirmation sent to the booking contact.')
    }

    setRecipientEmails((previous) => ({
      ...previous,
      [booking.id]: '',
    }))
  }

  const sendBookingReminder = async (booking: any) => {
    const trainer = getTrainerForBooking(booking)
    setRemindingId(booking.id)

    const response = await sendBookingEmail('reminder', booking.id)

    const result = await response.json()

    setRemindingId('')

    if (!response.ok) {
      alert(result.error?.message || result.error || 'Reminder email failed')
      return
    }

    alert(result.summary?.skippedAlreadySent && !result.summary?.sent ? 'Already sent; no duplicate reminder was sent.' : 'Booking reminder sent')

    setRecipientEmails((previous) => ({
      ...previous,
      [booking.id]: '',
    }))
  }

  const clearFilters = () => {
    setSearch('')
    setDeliveryTypeFilter('all')
    setStatusFilter('all')
    setTrainerFilter('all')
    setDateSort('descending')
  }

  const estimatedValue = bookings.reduce(
    (sum, booking) => sum + Number(booking.price || 0),
    0
  )

  const totalPages = Math.max(1, Math.ceil(matchingBookings / BOOKINGS_PAGE_SIZE))
  const pageStart = matchingBookings === 0 ? 0 : (currentPage - 1) * BOOKINGS_PAGE_SIZE + 1
  const pageEnd = Math.min(currentPage * BOOKINGS_PAGE_SIZE, matchingBookings)

  const goToPage = (page: number) => {
    const nextPage = Math.min(Math.max(page, 1), totalPages)

    setCurrentPage(nextPage)
    load(nextPage, search)
  }

  const getStatusStyle = (status: string) => {
    if (status === 'completed') {
      return 'bg-emerald-50 text-emerald-700 border-emerald-100'
    }

    if (status === 'cancelled') {
      return 'bg-red-50 text-red-700 border-red-100'
    }

    return 'bg-blue-50 text-blue-700 border-blue-100'
  }

  const getDeliveryTypeStyle = (type: string) => {
    if (type === 'public') {
      return 'bg-purple-50 text-purple-700 border-purple-100'
    }

    return 'bg-slate-50 text-slate-700 border-slate-200'
  }

  const StatCard = ({
    label,
    value,
    detail,
  }: {
    label: string
    value: string | number
    detail?: string
  }) => (
    <div className="bg-white border border-slate-200 rounded-lg p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
        {label}
      </p>

      <h2 className="text-2xl font-semibold tracking-tight text-slate-950 mt-2">
        {value}
      </h2>

      {detail && (
        <p className="text-xs text-slate-500 mt-1">
          {detail}
        </p>
      )}
    </div>
  )

  return (
    <div>
      <div className="grid grid-cols-1 md:grid-cols-5 gap-4 mb-4">
        <StatCard
          label="Total bookings"
          value={totalBookings}
          detail="All bookings recorded"
        />

        <StatCard
          label="Private"
          value={privateBookingsCount}
          detail="Client-specific courses"
        />

        <StatCard
          label="Public"
          value={publicBookingsCount}
          detail="Open courses"
        />

        <StatCard
          label="Scheduled"
          value={scheduledBookingsCount}
          detail="Upcoming or planned"
        />

        <StatCard
          label="Estimated value"
          value={`£${estimatedValue.toFixed(2)}`}
          detail="Visible page value"
        />
      </div>

      <div className="bg-white border border-slate-200 rounded-lg mb-4">
        <div className="px-4 py-3 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-950">
            Filters
          </h2>

          <p className="text-xs text-slate-500 mt-0.5">
            Search and sort bookings by client, course, delivery type, trainer, certificate template or status.
          </p>
        </div>

        <div className="p-4">
          <div className="grid grid-cols-1 md:grid-cols-6 gap-3">
            <input
              className={`${inputClass} md:col-span-2`}
              placeholder="Search bookings..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />

            <select
              className={inputClass}
              value={deliveryTypeFilter}
              onChange={(e) => setDeliveryTypeFilter(e.target.value)}
            >
              <option value="all">All courses</option>
              <option value="private">Private only</option>
              <option value="public">Public only</option>
            </select>

            <select
              className={inputClass}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="all">All statuses</option>
              <option value="scheduled">Scheduled</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </select>

            <SearchableSelect
              options={trainerOptions}
              value={trainerFilter === 'all' ? '' : trainerFilter}
              onChange={(value) => setTrainerFilter(value || 'all')}
              inputClass={inputClass}
              placeholder="All trainers"
              emptyMessage="No trainers found"
            />

            <select
              className={inputClass}
              value={dateSort}
              onChange={(e) => setDateSort(e.target.value)}
            >
              <option value="descending">Newest first</option>
              <option value="ascending">Oldest first</option>
            </select>
          </div>

          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 mt-4">
            <p className="text-xs text-slate-500">
              {loading
                ? 'Loading bookings...'
                : `Showing ${pageStart}-${pageEnd} of ${matchingBookings} matching bookings. Total bookings: ${totalBookings}.`}
            </p>

            <button
              className={buttonSecondary}
              onClick={clearFilters}
            >
              Clear filters
            </button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div id="create-booking" className="xl:col-span-4 bg-white border border-slate-200 rounded-lg h-fit">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-950">
              Create booking
            </h2>

            <p className="text-xs text-slate-500 mt-0.5">
              Choose whether this is a private client course or a public open course.
            </p>
          </div>

          <div className="p-4 flex flex-col gap-3">
            <select
              className={inputClass}
              value={courseDeliveryType}
              onChange={(e) => {
                const selectedType = e.target.value

                setCourseDeliveryType(selectedType)

                if (selectedType === 'public') {
                  setClientAndMaybeLocation('')
                } else if (clientId) {
                  const selectedClient = clients.find((client) => client.id === clientId)
                  const contactDefaults = getDefaultBookingContactFromClient(selectedClient)

                  setBookingContactName(contactDefaults.name)
                  setBookingContactEmail(contactDefaults.email)
                  setBookingContactPhone(contactDefaults.phone)
                  setAutoFilledBookingContact(true)
                }
              }}
            >
              <option value="private">Private course</option>
              <option value="public">Public course</option>
            </select>

            <ClientPicker
              organisationId={organisationId}
              onClientLoaded={(client) => setClients((current) => [...current.filter((item) => item.id !== client.id), client])}
              clients={clients}
              value={clientId}
              onChange={setClientAndMaybeLocation}
              inputClass={inputClass}
              placeholder={
                courseDeliveryType === 'public'
                  ? 'Search optional main client...'
                  : 'Search clients...'
              }
            />

            {courseDeliveryType === 'private' && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-xs font-semibold text-slate-950">
                  Booking contact
                </p>

                <p className="mt-1 text-xs text-slate-500">
                  Booking confirmations and joining instructions for private courses are sent to this contact.
                </p>

                <div className="mt-3 grid grid-cols-1 gap-3">
                  <input
                    className={inputClass}
                    placeholder="Booking contact name"
                    value={bookingContactName}
                    onChange={(e) => {
                      setBookingContactName(e.target.value)
                      setAutoFilledBookingContact(false)
                    }}
                  />

                  <input
                    className={inputClass}
                    placeholder="Booking contact email"
                    value={bookingContactEmail}
                    onChange={(e) => {
                      setBookingContactEmail(e.target.value)
                      setAutoFilledBookingContact(false)
                    }}
                  />

                  <input
                    className={inputClass}
                    placeholder="Booking contact phone optional"
                    value={bookingContactPhone}
                    onChange={(e) => {
                      setBookingContactPhone(e.target.value)
                      setAutoFilledBookingContact(false)
                    }}
                  />
                </div>
              </div>
            )}

            <SearchableSelect
              options={trainerOptions}
              value={trainerId}
              onChange={setTrainerId}
              inputClass={inputClass}
              placeholder="Search trainers..."
              emptyMessage="No trainers found"
            />

            <SearchableSelect
              options={courseTemplateOptions}
              value={courseTemplateId}
              onChange={applyCourseTemplate}
              inputClass={inputClass}
              placeholder="Search course templates..."
              emptyMessage="No course templates found"
            />

            <SearchableSelect
              options={certificateTemplateOptions}
              value={certificateTemplateId}
              onChange={setCertificateTemplateId}
              inputClass={inputClass}
              placeholder="Search certificate templates..."
              emptyMessage="No certificate templates found"
            />

            <input
              className={inputClass}
              placeholder="Course name"
              value={courseName}
              onChange={(e) => setCourseName(e.target.value)}
            />

            <CourseSessionsEditor
              sessions={
                courseSessions.length > 0
                  ? courseSessions
                  : createDefaultBookingSessions(date, 1, startTime, endTime)
              }
              onChange={syncCourseSessions}
              inputClass={inputClass}
            />

            <input
              className={inputClass}
              placeholder="Location"
              list="booking-location-suggestions"
              value={location}
              onChange={(e) => {
                setLocation(e.target.value)
                setAutoFilledLocation('')
              }}
            />

            <datalist id="booking-location-suggestions">
              {getLocationSuggestions().map((suggestion) => (
                <option key={suggestion} value={suggestion} />
              ))}
            </datalist>

            <input
              className={inputClass}
              placeholder="Price"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
            />

            <textarea
              className={`${inputClass} min-h-24`}
              placeholder="Notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />

            <label className="text-xs text-slate-500">Reserved places (awaiting delegate details)<input className={`${inputClass} w-full`} type="number" min="0" max="500" value={reservedPlaceCount} onChange={(event)=>setReservedPlaceCount(event.target.value)} disabled={creatingBooking}/></label>

            {courseDeliveryType === 'public' && (
              <div className="bg-purple-50 border border-purple-100 rounded-md p-3 text-xs text-purple-700">
                Public courses can have delegates from multiple clients. The main client can be left blank.
              </div>
            )}

            {courseTemplateId && (
              <div className="bg-slate-50 border border-slate-200 rounded-md p-3 text-xs text-slate-600">
                Course template applied. If a matching certificate template exists, it has been selected automatically.
              </div>
            )}

            <button
              className={buttonPrimary}
              onClick={addBooking}
              disabled={creatingBooking}
            >
              Create booking
            </button>
          </div>
        </div>

        <div className="xl:col-span-8 bg-white border border-slate-200 rounded-lg">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-950">
                Booking list
              </h2>

              <p className="text-xs text-slate-500 mt-0.5">
                Manage existing bookings and client communication.
              </p>
            </div>

            {cancelledBookingsCount > 0 && (
              <p className="text-xs text-slate-500">
                Cancelled: {cancelledBookingsCount}
              </p>
            )}
          </div>

          <div className="divide-y divide-slate-100">
            {bookings.map((booking) => {
              const trainer = getTrainerForBooking(booking)
              const client = getClientForBooking(booking)
              const savedClientEmail = booking.booking_contact_email || client?.email || ''
              const bookingContactName = booking.booking_contact_name || client?.name || ''
              const isEditing = editingId === booking.id
              const certificateTemplate = getCertificateTemplateForBooking(booking)
              const bookingDeliveryType = booking.course_delivery_type || 'private'
              const displayStatus = getComputedBookingStatus(booking)

              return (
                <div
                  key={booking.id}
                  className="p-4"
                >
                  {!isEditing ? (
                    <>
                      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-semibold text-slate-950">
                              {booking.course_name}
                            </h3>

                            <span
                              className={`border px-2.5 py-1 rounded-md text-xs font-medium ${getStatusStyle(
                                displayStatus
                              )}`}
                            >
                              {displayStatus}
                            </span>

                            <span
                              className={`border px-2.5 py-1 rounded-md text-xs font-medium ${getDeliveryTypeStyle(
                                bookingDeliveryType
                              )}`}
                            >
                              {bookingDeliveryType === 'public'
                                ? 'Public'
                                : 'Private'}
                            </span>
                          </div>

                          <p className="text-sm text-slate-600 mt-1">
                            {getBookingClientDisplay(booking)}
                          </p>

                          <p className="text-xs text-slate-500 mt-1">
                            {getFormattedDateRange(booking)}
                          </p>

                          {client?.name && (
                            <p className="text-xs text-slate-500 mt-1">
                              Primary contact: {client.name}
                            </p>
                          )}

                          {bookingDeliveryType !== 'public' && (
                            <p className="text-xs text-slate-500 mt-1">
                              Booking contact:{' '}
                              {bookingContactName || 'Not set'}
                              {booking.booking_contact_email
                                ? ` - ${booking.booking_contact_email}`
                                : ''}
                            </p>
                          )}

                          <p className="text-xs text-slate-500 mt-1">
                            Certificate template:{' '}
                            <span className="font-medium text-slate-700">
                              {certificateTemplate?.name || 'Automatic'}
                            </span>
                          </p>
                        </div>

                        <Link
                          href={`/dashboard/bookings/${booking.id}`}
                          className={buttonPrimary}
                        >
                          View booking
                        </Link>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 mt-4 text-xs text-slate-600">
                        <div>
                          <p className="text-slate-400">Course days</p>
                          <p className="font-medium text-slate-800 mt-1">
                            {getFormattedDateRange(booking)}
                          </p>
                        </div>

                        <div>
                          <p className="text-slate-400">Time</p>
                          <p className="font-medium text-slate-800 mt-1">
                            {getFormattedTimeRange(booking.start_time, booking.end_time)}
                          </p>
                        </div>

                        <div>
                          <p className="text-slate-400">Trainer</p>
                          <p className="font-medium text-slate-800 mt-1">
                            {trainer?.name || 'Unassigned'}
                          </p>
                        </div>

                        <div>
                          <p className="text-slate-400">Price</p>
                          <p className="font-medium text-slate-800 mt-1">
                            {booking.price == null ? 'Price requires review' : `£${Number(booking.price).toFixed(2)}`}
                          </p>
                        </div>
                      </div>

                      {(normalizeBookingSessions(booking).length > 1 ||
                        booking.location ||
                        booking.notes) && (
                        <div className="mt-3 text-xs text-slate-600">
                          {normalizeBookingSessions(booking).length > 1 && (
                            <p>
                              <span className="text-slate-400">Dates:</span> {getFormattedCourseDays(booking)}
                            </p>
                          )}

                          {booking.location && (
                            <p className={normalizeBookingSessions(booking).length > 1 ? 'mt-1' : ''}>
                              <span className="text-slate-400">Location:</span> {booking.location}
                            </p>
                          )}

                          {booking.notes && (
                            <p className="mt-1">
                              <span className="text-slate-400">Notes:</span> {booking.notes}
                            </p>
                          )}
                        </div>
                      )}

                      <div className="mt-4 border-t border-slate-100 pt-4">
                        <input
                          className={`${inputClass} w-full`}
                          aria-label="Saved reminder recipients"
                          value={bookingDeliveryType === 'public' ? 'Attached delegates with a saved email address' : booking.booking_contact_email || 'No booking contact email saved'}
                          readOnly
                        />

                        {savedClientEmail && (
                          <p className="text-xs text-slate-500 mt-2">
                            Private reminders use the booking contact; public reminders use attached delegates.
                          </p>
                        )}

                        <div className="flex flex-wrap gap-2 mt-3">
                          <button
                            className={buttonSecondary}
                            onClick={() => sendBookingConfirmation(booking)}
                            disabled={sendingId === booking.id}
                          >
                            {sendingId === booking.id
                              ? 'Sending...'
                              : 'Send confirmation'}
                          </button>

                          <button
                            className={buttonSecondary}
                            onClick={() => sendBookingReminder(booking)}
                            disabled={remindingId === booking.id}
                          >
                            {remindingId === booking.id
                              ? 'Sending...'
                              : 'Send reminder'}
                          </button>

                          <button
                            className={buttonSecondary}
                            onClick={() => startEditing(booking)}
                          >
                            Edit
                          </button>

                          {displayStatus !== 'scheduled' && (
                            <button
                              className={buttonSecondary}
                              onClick={() =>
                                updateBookingStatus(
                                  booking.id,
                                  'scheduled'
                                )
                              }
                            >
                              Mark scheduled
                            </button>
                          )}

                          {displayStatus !== 'completed' && (
                            <button
                              className={buttonSecondary}
                              onClick={() =>
                                updateBookingStatus(
                                  booking.id,
                                  'completed'
                                )
                              }
                            >
                              Mark completed
                            </button>
                          )}

                          {displayStatus !== 'cancelled' && (
                            <button
                              className={buttonSecondary}
                              onClick={() =>
                                updateBookingStatus(
                                  booking.id,
                                  'cancelled'
                                )
                              }
                            >
                              Cancel
                            </button>
                          )}

                          <button
                            className="border border-red-200 text-red-700 px-3 py-2 rounded-md text-sm font-medium hover:bg-red-50"
                            onClick={() => deleteBooking(booking.id)}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="mb-4">
                        <h3 className="text-sm font-semibold text-slate-950">
                          Edit booking
                        </h3>

                        <p className="text-xs text-slate-500 mt-1">
                          Update session type, client, details and certificate template.
                        </p>
                      </div>

                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 mb-4">
                        <p className="text-xs font-medium uppercase tracking-wide text-slate-500 mb-2">
                          Course type
                        </p>

                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            className={
                              editCourseDeliveryType === 'private'
                                ? buttonPrimary
                                : buttonSecondary
                            }
                            onClick={() => {
                              setEditCourseDeliveryType('private')

                              if (editClientId) {
                                const selectedClient = clients.find(
                                  (client) => client.id === editClientId
                                )
                                const contactDefaults =
                                  getDefaultBookingContactFromClient(selectedClient)

                                setEditBookingContactName(contactDefaults.name)
                                setEditBookingContactEmail(contactDefaults.email)
                                setEditBookingContactPhone(contactDefaults.phone)
                                setEditAutoFilledBookingContact(true)
                              }
                            }}
                          >
                            Private
                          </button>

                          <button
                            type="button"
                            className={
                              editCourseDeliveryType === 'public'
                                ? buttonPrimary
                                : buttonSecondary
                            }
                            onClick={() => {
                              setEditCourseDeliveryType('public')
                              setEditClientAndMaybeLocation('')
                            }}
                          >
                            Public
                          </button>
                        </div>

                        <p className="text-xs text-slate-500 mt-2">
                          Private courses require one client. Public courses can have delegates from multiple clients.
                        </p>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <ClientPicker
                          organisationId={organisationId}
                          onClientLoaded={(client) => setClients((current) => [...current.filter((item) => item.id !== client.id), client])}
                          clients={clients}
                          value={editClientId}
                          onChange={setEditClientAndMaybeLocation}
                          inputClass={inputClass}
                          placeholder={
                            editCourseDeliveryType === 'public'
                              ? 'Search optional main client...'
                              : 'Search clients...'
                          }
                        />

                        {editCourseDeliveryType === 'private' && (
                          <div className="md:col-span-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                            <p className="text-xs font-semibold text-slate-950">
                              Booking contact
                            </p>

                            <p className="mt-1 text-xs text-slate-500">
                              Booking confirmations and joining instructions for private courses are sent to this contact.
                            </p>

                            <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                              <input
                                className={inputClass}
                                placeholder="Booking contact name"
                                value={editBookingContactName}
                                onChange={(e) => {
                                  setEditBookingContactName(e.target.value)
                                  setEditAutoFilledBookingContact(false)
                                }}
                              />

                              <input
                                className={inputClass}
                                placeholder="Booking contact email"
                                value={editBookingContactEmail}
                                onChange={(e) => {
                                  setEditBookingContactEmail(e.target.value)
                                  setEditAutoFilledBookingContact(false)
                                }}
                              />

                              <input
                                className={inputClass}
                                placeholder="Booking contact phone optional"
                                value={editBookingContactPhone}
                                onChange={(e) => {
                                  setEditBookingContactPhone(e.target.value)
                                  setEditAutoFilledBookingContact(false)
                                }}
                              />
                            </div>
                          </div>
                        )}

                        <SearchableSelect
                          options={trainerOptions}
                          value={editTrainerId}
                          onChange={setEditTrainerId}
                          inputClass={inputClass}
                          placeholder="Search trainers..."
                          emptyMessage="No trainers found"
                        />

                        <SearchableSelect
                          options={courseTemplateOptions}
                          value={editCourseTemplateId}
                          onChange={applyEditCourseTemplate}
                          inputClass={inputClass}
                          placeholder="Search course templates..."
                          emptyMessage="No course templates found"
                          className="md:col-span-2"
                        />

                        <SearchableSelect
                          options={certificateTemplateOptions}
                          value={editCertificateTemplateId}
                          onChange={setEditCertificateTemplateId}
                          inputClass={inputClass}
                          placeholder="Search certificate templates..."
                          emptyMessage="No certificate templates found"
                          className="md:col-span-2"
                        />

                        <input
                          className={inputClass}
                          placeholder="Course name"
                          value={editCourseName}
                          onChange={(e) => setEditCourseName(e.target.value)}
                        />

                        <CourseSessionsEditor
                          sessions={
                            editCourseSessions.length > 0
                              ? editCourseSessions
                              : createDefaultBookingSessions(
                                  editDate,
                                  1,
                                  editStartTime,
                                  editEndTime
                                )
                          }
                          onChange={syncEditCourseSessions}
                          inputClass={inputClass}
                        />

                        <input
                          className={inputClass}
                          placeholder="Location"
                          list="booking-location-suggestions"
                          value={editLocation}
                          onChange={(e) => {
                            setEditLocation(e.target.value)
                            setEditAutoFilledLocation('')
                          }}
                        />

                        <input
                          className={inputClass}
                          placeholder="Price"
                          value={editPrice}
                          onChange={(e) => setEditPrice(e.target.value)}
                        />

                        <textarea
                          className={`${inputClass} md:col-span-2 min-h-24`}
                          placeholder="Notes"
                          value={editNotes}
                          onChange={(e) => setEditNotes(e.target.value)}
                        />
                      </div>

                      {editCourseDeliveryType === 'public' && (
                        <div className="bg-purple-50 border border-purple-100 rounded-md p-3 text-xs text-purple-700 mt-4">
                          Public courses can have delegates from multiple clients. The main client can be left blank.
                        </div>
                      )}

                      {editCourseTemplateId && (
                        <div className="bg-slate-50 border border-slate-200 rounded-md p-3 text-xs text-slate-600 mt-4">
                          Course template applied. If a matching certificate template exists, it has been selected automatically.
                        </div>
                      )}

                      <div className="flex flex-wrap gap-2 mt-4">
                        <button
                          className={buttonPrimary}
                          onClick={() => saveBookingEdit(booking.id)}
                          disabled={savingEdit}
                        >
                          {savingEdit ? 'Saving...' : 'Save changes'}
                        </button>

                        <button
                          className={buttonSecondary}
                          onClick={cancelEditing}
                          disabled={savingEdit}
                        >
                          Cancel
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )
            })}

            {bookings.length === 0 && !loading && (
              <div className="p-6">
                <p className="text-sm font-semibold text-slate-950">
                  No bookings to show
                </p>

                <p className="text-sm text-slate-500 mt-1">
                  Create a private booking or public course, or clear the filters to see more records.
                </p>

                <div className="mt-4 flex flex-wrap gap-2">
                  <a
                    href="#create-booking"
                    className={buttonPrimary}
                  >
                    Create booking
                  </a>

                  <button
                    className={buttonSecondary}
                    onClick={clearFilters}
                  >
                    Clear filters
                  </button>
                </div>
              </div>
            )}
          </div>

          {matchingBookings > BOOKINGS_PAGE_SIZE && (
            <div className="flex flex-col gap-3 border-t border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-slate-500">
                Page {currentPage} of {totalPages}
              </p>

              <div className="flex gap-2">
                <button
                  className={buttonSecondary}
                  onClick={() => goToPage(currentPage - 1)}
                  disabled={currentPage <= 1 || loading}
                >
                  Previous
                </button>

                <button
                  className={buttonSecondary}
                  onClick={() => goToPage(currentPage + 1)}
                  disabled={currentPage >= totalPages || loading}
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
