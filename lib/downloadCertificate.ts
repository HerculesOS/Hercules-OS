import { certificateDocumentPayload } from '@/lib/certificateDocument'
import { renderCertificatePdf } from '@/lib/certificatePdf'

export async function downloadCertificate(certificate: any, organisation: any, verificationUrl: string) {
  const payload = certificateDocumentPayload(certificate, organisation, verificationUrl)
  let background: Uint8Array | undefined
  if (payload.design === 'whiteleaf-v1') {
    const response = await fetch('/certificate-backgrounds/whiteleaf-print.png')
    if (!response.ok) throw new Error('Whiteleaf certificate artwork is unavailable')
    background = new Uint8Array(await response.arrayBuffer())
  }
  const doc = await renderCertificatePdf({ ...payload, background })
  const filename = `${payload.learnerName}-${payload.certificateNumber}`.replace(/[^a-zA-Z0-9-]/g, '-')
  doc.save(`${filename || 'certificate'}.pdf`)
}
