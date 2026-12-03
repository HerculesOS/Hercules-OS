import { authenticateEmailRequest, automationAllowed, EmailRequestError, getSenderConfiguration, requireRecordId, validEmail } from '@/lib/emailSecurity'
import { adminDatabase, allRows, scopedRecord } from '@/lib/server/database'
import { deliverEmail } from '@/lib/server/emailDelivery'
import { buildEmailHtml, detailRow, detailsBox, escapeHtml, getEmailTemplate, replacePlaceholders } from '@/lib/emailTemplates'
import { emailTemplateDefaults } from '@/lib/emailTemplateDefaults'
import { getJoiningInstructionDraft, replaceJoiningInstructionPlaceholders } from '@/lib/joiningInstructions'
import { formatAppDate, formatAppTimeRange } from '@/lib/formatters'
import { getBookingSessionDatesText } from '@/lib/bookingSessions'
import { invoiceSnapshotPayload } from '@/lib/invoiceDocument'
import { generateInvoicePdf } from '@/lib/invoicePdf'
import { generateCertificatePdfBuffer } from '@/lib/server/certificatePdf'
import { certificateDocumentPayload } from '@/lib/certificateDocument'
import { publicBookingRecipients } from '@/lib/publicBookingRecipients'

export type EmailKind = 'booking_confirmation' | 'booking_reminder' | 'joining_instructions' | 'invoice_email' | 'certificate_email' | 'certificate_expiry_reminder'
const recordKey = (kind: EmailKind) => kind === 'invoice_email' ? 'invoiceId' : kind.startsWith('certificate') ? 'certificateId' : 'bookingId'
const defaults = {
  booking_confirmation: emailTemplateDefaults.bookingConfirmation,
  booking_reminder: emailTemplateDefaults.bookingReminder,
  invoice_email: emailTemplateDefaults.invoiceEmail,
  certificate_email: emailTemplateDefaults.certificateEmail,
  certificate_expiry_reminder: emailTemplateDefaults.certificateExpiryReminder,
}

export async function dispatchBusinessEmail(db: any, kind: EmailKind, organisationId: string, body: any, automatic = false) {
  const id = requireRecordId(body[recordKey(kind)])
  const orgResult = await db.from('organisations').select('*').eq('id', organisationId).single()
  if (orgResult.error || !orgResult.data) throw new EmailRequestError('Workspace not found', 403)
  const org = orgResult.data
  if (automatic && !automationAllowed(process.env, org)) return { disabled: true, sent: 0, failed: 0 }
  const table = kind === 'invoice_email' ? 'invoices' : kind.startsWith('certificate') ? 'certificates' : 'bookings'
  const record = await scopedRecord(db, table, id, organisationId)
  if (!record) throw new EmailRequestError('Record not found in your workspace', 404)
  if (record.status === 'cancelled' || record.status === 'void' || (table === 'certificates' && record.status === 'revoked')) {
    throw new EmailRequestError('Email is not available for this record status')
  }
  // A new generation is always an explicit, authenticated resend, never a retry.
  const generation = !automatic && body.force === true ? requireRecordId(body.requestId) : 'initial'
  getSenderConfiguration(process.env)
  let invoicePayload: any
  let recipients: { id: string; name: string; email: string; clientName?: string; delegateNames?: string[] }[] = []
  let skippedMissingEmail = 0
  let courseDates = ''
  let trainerName = ''
  let template: { subject: string; body: string }
  let attachments: { filename: string; content: Buffer }[] | undefined
  let verificationUrl = ''
  const date = (value?: string | null) => formatAppDate(value?.slice(0, 10), org)

  if (table === 'bookings') {
    record.booking_sessions = await allRows(() => db.from('booking_sessions').select('session_date,start_time,end_time,sort_order')
      .eq('organisation_id', organisationId).eq('booking_id', id).order('session_date').order('sort_order'))
    courseDates = getBookingSessionDatesText(record, date, (start, end) => formatAppTimeRange(start, end, org))
    if (record.trainer_id) trainerName = (await scopedRecord(db, 'trainers', record.trainer_id, organisationId))?.name || ''
    if (record.course_delivery_type === 'public') {
      const links = await allRows(() => db.from('booking_delegates').select('id,delegate_id,client_id,booker_name,booker_email').eq('organisation_id', organisationId).eq('booking_id', id).order('id'))
      const delegates: any[] = []
      for (let offset = 0; offset < links.length; offset += 100) {
        const ids = links.slice(offset,offset+100).map((link) => link.delegate_id).filter(Boolean)
        if (!ids.length) continue
        const result = await db.from('delegates').select('id,full_name,email,client_id')
          .eq('organisation_id', organisationId).in('id', ids)
        if (result.error) throw new Error('Booking recipients could not be verified')
        delegates.push(...(result.data || []))
      }
      const resolved = publicBookingRecipients(links, delegates)
      recipients = resolved.recipients
      skippedMissingEmail += resolved.skippedMissingEmail
    } else {
      if (validEmail(record.booking_contact_email)) recipients = [{ id: 'booking-contact', name: record.booking_contact_name || record.client_name || 'Booking contact', email: record.booking_contact_email }]
      else skippedMissingEmail++
    }
  } else if (table === 'invoices') {
    if (!record.secured_at) throw new EmailRequestError('Secure this invoice before sending so it cannot be changed after it has been sent.')
    invoicePayload = invoiceSnapshotPayload(record)
    if (validEmail(invoicePayload.recipientEmail)) recipients = [{ id: 'invoice-recipient', name: invoicePayload.recipientName, email: invoicePayload.recipientEmail }]
    else skippedMissingEmail++
    courseDates = invoicePayload.courseSessions.map((session: any) => formatAppDate(session.session_date, invoicePayload.settings)).join(', ')
    attachments = [{ filename: 'invoice.pdf', content: Buffer.from(generateInvoicePdf(invoicePayload).output('arraybuffer')) }]
  } else {
    const delegate = record.delegate_id ? await scopedRecord(db, 'delegates', record.delegate_id, organisationId) : null
    if (delegate && validEmail(delegate.email)) recipients = [{ id: delegate.id, name: record.learner_name || delegate.full_name || 'Delegate', email: delegate.email }]
    else skippedMissingEmail++
    if (kind === 'certificate_expiry_reminder' && record.expiry_reminder_sent_at && generation === 'initial') {
      return { sent: 0, failed: 0, alreadySent: true, skippedAlreadySent: 1, skippedMissingEmail, sentAt: record.expiry_reminder_sent_at as string }
    }
    const site = process.env.NEXT_PUBLIC_SITE_URL
    if (!site || !/^https?:\/\//.test(site)) throw new EmailRequestError('NEXT_PUBLIC_SITE_URL must be configured', 503)
    if (!record.verification_id) throw new EmailRequestError('Certificate verification ID is missing', 409)
    verificationUrl = `${site.replace(/\/$/, '')}/verify/${encodeURIComponent(record.verification_id)}`
    if (kind === 'certificate_email') attachments = [{ filename: 'certificate.pdf', content: await generateCertificatePdfBuffer(
      certificateDocumentPayload({ ...record, learner_name: record.learner_name || delegate?.full_name }, org, verificationUrl)
    ) }]
  }
  if (kind === 'joining_instructions') {
    const templates = await allRows(() => db.from('joining_instruction_templates').select('id,name,subject,body,is_default,archived_at')
      .eq('organisation_id', organisationId).is('archived_at', null).order('name').order('id'))
    template = getJoiningInstructionDraft(record, templates)
  } else template = await getEmailTemplate(kind, organisationId, defaults[kind])
  if (!recipients.length) throw new EmailRequestError(table === 'bookings'
    ? 'Add a booking contact email for private bookings, or delegate emails for public bookings, before sending.'
    : 'No valid email address is saved for this recipient.')

  let sent = 0, failed = 0, skippedAlreadySent = 0
  const errors: string[] = []
  let lastSentAt: string | undefined
  let disabled = false
  for (const recipient of recipients) {
    if (automatic) {
      const control = await db.from('organisations').select('automatic_emails_enabled').eq('id', organisationId).single()
      if (control.error || !control.data || !automationAllowed(process.env, control.data)) { disabled = true; break }
    }
    const business = invoicePayload || { businessName: org.name, businessEmail: org.email, businessPhone: org.phone }
    const values: Record<string, string> = {
      clientName: recipient.clientName || recipient.name, learnerName: recipient.name, delegateName: recipient.name,
      courseName: invoicePayload?.courseName || record.course_name || '', date: courseDates, bookingDate: courseDates,
      startTime: formatAppTimeRange(record.start_time, null, org), endTime: formatAppTimeRange(record.end_time, null, org),
      bookingStartTime: formatAppTimeRange(record.start_time, null, org), bookingEndTime: formatAppTimeRange(record.end_time, null, org),
      location: record.location || 'Not set', bookingLocation: record.location || 'Not set', trainerName: trainerName || 'To be confirmed',
      expiryDate: date(record.expiry_date), issueDate: date(record.issue_date), certificateNumber: record.certificate_number || '',
      verificationUrl, invoiceNumber: invoicePayload?.invoiceNumber || '',
      invoiceAmount: invoicePayload ? `GBP ${invoicePayload.totalAmount.toFixed(2)}` : '',
      dueDate: invoicePayload ? formatAppDate(invoicePayload.dueDate, invoicePayload.settings) : '', poNumber: invoicePayload?.poNumber || '',
      businessName: business.businessName || 'Training Provider', businessEmail: business.businessEmail || '', businessPhone: business.businessPhone || '',
      organisationName: org.name || '', organisationEmail: org.email || '', organisationPhone: org.phone || '', paymentDetails: invoicePayload?.paymentDetails || '',
    }
    // Retain camelCase and snake_case template contracts.
    for (const [key, value] of Object.entries(values)) values[key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)] = value
    values.booking_date = courseDates; values.delegate_name = recipient.name
    const render = (value: string) => kind === 'joining_instructions'
      ? replaceJoiningInstructionPlaceholders(value, values) : replacePlaceholders(value, values)
    const subject = render(template.subject).replace(/[\r\n]/g, ' ')
    const details = [detailRow('Course', values.courseName)]
    if (courseDates) details.push(detailRow('Course dates', courseDates))
    if (table === 'bookings') details.push(detailRow('Location', values.location), detailRow('Trainer', values.trainerName))
    if (recipient.delegateNames?.length) details.push(detailRow('Delegates', recipient.delegateNames.join(', ')))
    if (table === 'certificates') details.push(detailRow('Certificate No', values.certificateNumber), detailRow('Issue date', values.issueDate), detailRow('Expiry date', values.expiryDate))
    if (invoicePayload) details.push(detailRow('Invoice No', values.invoiceNumber), detailRow('Total', values.invoiceAmount), detailRow('Due date', values.dueDate), ...(values.poNumber ? [detailRow('PO No', values.poNumber)] : []))
    try {
      const result = await deliverEmail(db, { organisationId, type: kind, recordId: id, recipientId: recipient.id, generation }, {
        to: recipient.email, subject, attachments,
        html: buildEmailHtml({ subject, body: render(template.body), detailsHtml: detailsBox(details.join('')),
          actionHtml: verificationUrl ? `<p><a href="${escapeHtml(verificationUrl)}">Verify certificate</a></p>` : '',
          footerHtml: `${escapeHtml(values.businessName)}<br>${escapeHtml(values.businessEmail)}<br>${escapeHtml(values.businessPhone)}` }),
      })
      if (result.sent) sent++; else skippedAlreadySent++
      lastSentAt = result.sentAt || lastSentAt
    } catch (error) {
      failed++
      errors.push(error instanceof Error ? error.message : 'Email delivery failed')
    }
  }
  // Legacy aggregate timestamps are written only after the relevant deliveries
  // have succeeded. The recipient ledger remains authoritative for partial sends.
  if (lastSentAt) {
    const update = async (values: any) => {
      const result = await db.from(table).update(values).eq('id', id).eq('organisation_id', organisationId)
      if (result.error) throw new Error('Email delivery is recorded, but the record timestamp could not be updated. Retry safely to reconcile.')
    }
    if (kind === 'invoice_email') {
      await update({ sent_at: lastSentAt })
      const result = await db.from('invoices').update({ status: 'sent' }).eq('id', id).eq('organisation_id', organisationId).not('status', 'in', '(paid,cancelled,void)')
      if (result.error) throw new Error('Email was accepted; invoice payment state needs reconciliation. Do not resend.')
    }
    if (kind === 'certificate_email') await update({ certificate_emailed_at: lastSentAt })
    if (kind === 'certificate_expiry_reminder') await update({ expiry_reminder_sent_at: lastSentAt })
    if (kind === 'joining_instructions' && !failed && !skippedMissingEmail && !disabled) await update({ joining_instructions_sent_at: lastSentAt })
  }
  return { recipientMode: record.course_delivery_type === 'public' ? 'public' : 'private', sent, failed, skippedAlreadySent, skippedMissingEmail, errors, disabled, sentAt: lastSentAt }
}

export function emailPost(kind: EmailKind) {
  return async (request: Request) => {
    try {
      const db = adminDatabase()
      const actor = await authenticateEmailRequest(request, db)
      const body = await request.json()
      if (body.organisationId && body.organisationId !== actor.organisationId) throw new EmailRequestError('Workspace is not authorised', 403)
      const summary = await dispatchBusinessEmail(db, kind, actor.organisationId, body)
      return Response.json({ success: !summary.failed, summary, error: summary.failed ? summary.errors?.[0] : undefined }, { status: summary.failed && !summary.sent ? 502 : 200 })
    } catch (error) {
      return Response.json({ error: error instanceof EmailRequestError ? error.message : 'Email could not be processed safely. Check configuration and delivery tracking before retrying.' }, { status: error instanceof EmailRequestError ? error.status : 500 })
    }
  }
}
