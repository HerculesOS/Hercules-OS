import jsPDF from 'jspdf'
import { formatAppDate, formatAppTimeRange } from '@/lib/formatters'

// One renderer for browser downloads and email attachments; all lines are retained.
export function generateInvoicePdf(payload: any) {
  const doc = new jsPDF()
  let y = 24
  const ensureSpace = (height = 12) => {
    if (y + height > 278) { doc.addPage(); y = 24 }
  }
  const text = (value: unknown, size = 10) => {
    doc.setFontSize(size)
    const lines: string[] = doc.splitTextToSize(String(value ?? ''), 174)
    for (const line of lines) { ensureSpace(6); doc.text(line, 18, y); y += 6 }
  }
  doc.setTextColor(17, 24, 39)
  text('INVOICE', 24)
  y += 6
  text(payload.businessName, 14)
  if (payload.businessAddress) text(payload.businessAddress)
  if (payload.businessEmail) text(payload.businessEmail)
  if (payload.businessPhone) text(payload.businessPhone)
  y += 6
  text(`Invoice No: ${payload.invoiceNumber}`)
  text(`Invoice date: ${formatAppDate(payload.invoiceDate, payload.settings)}`)
  text(`Due date: ${formatAppDate(payload.dueDate, payload.settings)}`)
  if (payload.poNumber) text(`PO No: ${payload.poNumber}`)
  y += 6
  text(`Bill to: ${payload.recipientName}`, 12)
  if (payload.recipientAddress) text(payload.recipientAddress)
  text(`Course: ${payload.courseName}`)
  for (const session of payload.courseSessions || []) {
    text(`${formatAppDate(session.session_date, payload.settings)} | ${formatAppTimeRange(session.start_time, session.end_time, payload.settings)}`, 9)
  }
  y += 8
  const items = payload.lineItems?.length ? payload.lineItems : [{ description: payload.courseName, amount: payload.amount }]
  for (const item of items) {
    ensureSpace(20)
    doc.setDrawColor(229, 231, 235); doc.line(18, y - 3, 192, y - 3)
    text(item.description)
    const net = Number(item.amount || 0)
    const vat = net * (payload.amount > 0 ? payload.vatAmount / payload.amount : 0)
    text(`Net: GBP ${net.toFixed(2)}     VAT: GBP ${vat.toFixed(2)}     Total: GBP ${(net + vat).toFixed(2)}`, 9)
    y += 4
  }
  ensureSpace(36); y += 4
  text(`Net amount: GBP ${Number(payload.amount).toFixed(2)}`)
  text(`VAT: GBP ${Number(payload.vatAmount).toFixed(2)}`)
  text(`Total: GBP ${Number(payload.totalAmount).toFixed(2)}`, 14)
  if (payload.paymentDetails) { y += 8; text('Payment details', 12); text(payload.paymentDetails) }
  return doc
}
