// Secured invoices must never fall back to mutable live records.
export function invoiceSnapshotPayload(invoice: any) {
  const snapshot = invoice.secured_snapshot
  if (!invoice.secured_at || snapshot?.version !== 2 || !snapshot.invoice || !snapshot.organisation ||
    snapshot.invoice.id !== invoice.id || snapshot.invoice.organisation_id !== invoice.organisation_id) {
    throw new Error('This secured invoice needs a valid stored snapshot before it can be downloaded or sent.')
  }
  const stored = snapshot.invoice
  const business = snapshot.organisation
  return {
    invoiceNumber: stored.invoice_number || stored.id,
    recipientName: stored.recipient_name || snapshot.client?.company || stored.client_name || snapshot.client?.name || snapshot.delegate?.full_name || 'Recipient',
    recipientEmail: stored.recipient_email || (stored.invoice_target_type === 'custom' ? '' : stored.invoice_target_type === 'delegate' ? snapshot.delegate?.email : snapshot.client?.email) || '',
    courseName: snapshot.booking?.course_name || 'Training course delivery',
    amount: Number(stored.amount || 0), vatAmount: Number(stored.vat_amount || 0),
    totalAmount: Number(stored.total_amount ?? stored.amount ?? 0),
    dueDate: stored.due_date || '', invoiceDate: String(stored.created_at || '').slice(0, 10),
    poNumber: stored.po_number || '', status: stored.status_at_securing || 'draft',
    businessName: business.name || 'Training Provider', businessEmail: business.email || '',
    businessPhone: business.phone || '', businessAddress: business.address || '',
    recipientAddress: snapshot.client?.address || '',
    paymentDetails: business.invoice_payment_details || '', settings: business,
    lineItems: snapshot.line_items || [], courseSessions: snapshot.course_sessions || [],
  }
}
