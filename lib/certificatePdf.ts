import jsPDF from 'jspdf'
import QRCode from 'qrcode'

export const renderCertificatePdf = async ({
  learnerName,
  courseName,
  issueDate,
  expiryDate,
  certificateNumber,
  verificationUrl,
  businessName,
  design = 'generic',
  background,
  qualificationText,
  certificateTitle,
  certificateBody,
  certificateFooter,
  signatureName,
  signatureTitle,
}: {
  learnerName: string
  courseName: string
  issueDate?: string
  expiryDate?: string
  certificateNumber?: string
  verificationUrl?: string
  businessName?: string
  design?: string
  background?: Uint8Array
  qualificationText?: string
  certificateTitle?: string
  certificateBody?: string
  certificateFooter?: string
  signatureName?: string
  signatureTitle?: string
}) => {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
    compress: true,
  })

  const providerName = businessName || 'Training Provider'
  const certNumber = certificateNumber || 'N/A'
  const issued = issueDate || 'N/A'
  const expires = expiryDate || 'N/A'

  if (!['generic', 'whiteleaf-v1'].includes(design)) throw new Error('Unknown certificate design')

  let qrDataUrl = ''

  if (verificationUrl) {
    try {
      qrDataUrl = await QRCode.toDataURL(verificationUrl, {
        margin: 4,
        width: 240,
      })
    } catch { throw new Error('Certificate verification QR code could not be generated') }
  }

  if (design === 'whiteleaf-v1') {
    if (!background?.length) throw new Error('Whiteleaf certificate artwork is unavailable')
    if (!qualificationText?.trim()) throw new Error('Confirm the approved qualification wording in the certificate template first')
    doc.addImage(background, 'PNG', 0, 0, 297, 210, undefined, 'SLOW')
    doc.setTextColor(0, 0, 0)
    doc.setFont('helvetica', 'normal')
    const fitted = (text: string, y: number, width: number, size: number, maxLines: number) => {
      let lines: string[] = []
      let font = size
      for (; font >= 8; font -= 0.5) {
        doc.setFontSize(font)
        lines = doc.splitTextToSize(text, width)
        if (lines.length <= maxLines) break
      }
      if (lines.length > maxLines) throw new Error('Certificate text is too long for the selected design')
      const spacing = font * 0.39
      doc.text(lines, 148.5, y - (lines.length - 1) * spacing / 2, { align: 'center', lineHeightFactor: 1.1 })
    }
    fitted(learnerName, 52.5, 162, 21.33, 1)
    fitted(courseName, 74.5, 230, 21.33, 1)
    fitted(qualificationText, 97, 210, 18, 3)
    fitted(issueDate ? `Completed: ${issueDate}` : 'Completion date not set', 129, 205, 16, 1)
    if (expiryDate) fitted(`Expires: ${expiryDate}`, 136, 205, 12, 1)
    doc.setFontSize(8)
    doc.text(`Certificate reference: ${certNumber}`, 20, 162, { maxWidth: 105 })
    if (qrDataUrl) {
      doc.addImage(qrDataUrl, 'PNG', 253, 137, 22, 22)
      doc.setFontSize(6); doc.text('Scan to verify', 264, 162, { align: 'center' })
    }
    return doc
  }

  doc.setFillColor(248, 250, 252)
  doc.rect(0, 0, 297, 210, 'F')

  doc.setFillColor(255, 255, 255)
  doc.roundedRect(15, 15, 267, 180, 4, 4, 'F')

  doc.setDrawColor(17, 24, 39)
  doc.setLineWidth(1.2)
  doc.roundedRect(22, 22, 253, 166, 3, 3, 'D')

  doc.setDrawColor(209, 213, 219)
  doc.setLineWidth(0.4)
  doc.roundedRect(28, 28, 241, 154, 2, 2, 'D')

  doc.setTextColor(17, 24, 39)
  doc.setFontSize(16)
  doc.text(providerName, 148.5, 40, { align: 'center' })

  doc.setFontSize(30)
  doc.text(certificateTitle || 'Certificate of Completion', 148.5, 63, { align: 'center' })

  doc.setDrawColor(17, 24, 39)
  doc.setLineWidth(0.5)
  doc.line(80, 72, 217, 72)

  doc.setFontSize(13)
  doc.setTextColor(75, 85, 99)
  doc.text('Presented to', 148.5, 86, { align: 'center' })

  doc.setFontSize(28)
  doc.setTextColor(17, 24, 39)
  doc.text(learnerName, 148.5, 103, { align: 'center' })

  doc.setFontSize(12)
  doc.setTextColor(75, 85, 99)

  const body = certificateBody || `This is to certify that ${learnerName} has successfully completed ${courseName}.`
  const bodyLines = doc.splitTextToSize(body, 190)
  doc.text(bodyLines, 148.5, 119, { align: 'center' })

  doc.setFontSize(10)
  doc.setTextColor(55, 65, 81)

  doc.text(`Course: ${courseName}`, 45, 150)
  doc.text(`Issue Date: ${issued}`, 45, 158)
  doc.text(`Expiry Date: ${expires}`, 45, 166)
  doc.text(`Certificate No: ${certNumber}`, 45, 174)

  if (qrDataUrl) {
    doc.addImage(qrDataUrl, 'PNG', 132, 141, 34, 34)

    doc.setFontSize(7)
    doc.setTextColor(107, 114, 128)
    doc.text('Scan to verify', 149, 179, { align: 'center' })
  }

  doc.setDrawColor(17, 24, 39)
  doc.line(198, 153, 255, 153)

  doc.setFontSize(12)
  doc.setTextColor(17, 24, 39)
  doc.text(signatureName || providerName, 226.5, 162, { align: 'center' })

  doc.setFontSize(9)
  doc.setTextColor(75, 85, 99)
  doc.text(signatureTitle || 'Training Provider', 226.5, 169, { align: 'center' })

  doc.setFontSize(8)
  doc.setTextColor(107, 114, 128)

  const footer = certificateFooter || 'This certificate can be verified online using the certificate number or QR code.'
  const footerLines = doc.splitTextToSize(footer, 210)
  doc.text(footerLines, 148.5, 186, { align: 'center' })

  if (verificationUrl) {
    doc.setFontSize(6)
    doc.setTextColor(156, 163, 175)
    doc.text(verificationUrl, 148.5, 201, { align: 'center' })
  }

  return doc
}
