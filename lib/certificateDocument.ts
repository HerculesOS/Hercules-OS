import { formatAppDate } from '@/lib/formatters'

export function certificateDocumentPayload(certificate: any, organisation: any, verificationUrl: string) {
  return {
    learnerName: certificate.learner_name || 'Learner', courseName: certificate.course_name || 'Training course',
    issueDate: certificate.issue_date ? formatAppDate(String(certificate.issue_date).slice(0, 10), organisation) : '',
    expiryDate: certificate.expiry_date ? formatAppDate(String(certificate.expiry_date).slice(0, 10), organisation) : '',
    certificateNumber: certificate.certificate_number || '', verificationUrl,
    businessName: organisation?.name || 'Training Provider', design: certificate.pdf_design || 'generic',
    qualificationText: certificate.qualification_text || '', certificateTitle: certificate.certificate_title,
    certificateBody: certificate.certificate_body, certificateFooter: certificate.certificate_footer,
    signatureName: certificate.signature_name, signatureTitle: certificate.signature_title,
  }
}
