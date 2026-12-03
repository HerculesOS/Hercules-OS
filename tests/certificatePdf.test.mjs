import assert from 'node:assert/strict'
import fs from 'node:fs'
import { describe, it } from 'node:test'
import { loadTs } from './support/phaseOneHarness.mjs'
import { pdfContentText } from './support/pdfInspection.mjs'
import { businessHarness, fixture, ids } from './support/phaseOneHarness.mjs'
process.env.EMAIL_FROM='Synthetic <certificates@example.test>'
process.env.EMAIL_REPLY_TO='office@example.test'
process.env.RESEND_API_KEY='mock-resend-key'
process.env.NEXT_PUBLIC_SITE_URL='https://example.invalid'
process.env.AUTOMATIC_EMAILS_ENABLED='false'
const { renderCertificatePdf } = loadTs('lib/certificatePdf.ts')
const { certificateDocumentPayload } = loadTs('lib/certificateDocument.ts')
const background = new Uint8Array(fs.readFileSync('public/certificate-backgrounds/whiteleaf-print.png'))
const values = { learnerName:'Synthetic Learner',courseName:'Synthetic Course',issueDate:'01/12/2026',certificateNumber:'SYNTHETIC-001',verificationUrl:'https://example.test/verify/synthetic' }
describe('shared certificate PDF rendering', () => {
  it('keeps a full-colour 300-DPI print asset and the original high-resolution master', () => {
    const print=Buffer.from(background),master=fs.readFileSync('public/certificate-backgrounds/whiteleaf.png')
    assert.equal(print.readUInt32BE(16),3508);assert.equal(print.readUInt32BE(20),2480)
    assert.equal(print[24],8);assert.equal(print[25],2)
    assert.equal(master.readUInt32BE(16),6250);assert.equal(master.readUInt32BE(20),4419)
  })
  it('renders the approved Whiteleaf artwork on one landscape A4 page with verification and no invented expiry', async () => {
    const doc = await renderCertificatePdf({ ...values, design:'whiteleaf-v1',background,qualificationText:'SYNTHETIC PREVIEW - owner-approved wording required' })
    assert.equal(doc.getNumberOfPages(),1)
    assert.ok(Math.abs(doc.internal.pageSize.getWidth()-297)<0.1)
    const pdf = pdfContentText(doc.output('arraybuffer'))
    assert.ok(pdf.includes('Synthetic Learner')); assert.ok(pdf.includes('SYNTHETIC-001'))
    assert.ok(!pdf.includes('Expires:')); assert.ok(doc.output().includes('/Subtype /Image'))
    assert.ok(doc.output('arraybuffer').byteLength < 1_000_000)
  })
  it('fits long learner/course names without adding pages, and fails safely on extreme text', async () => {
    const doc = await renderCertificatePdf({ ...values,design:'whiteleaf-v1',background,qualificationText:'SYNTHETIC PREVIEW',learnerName:'Alexandra Synthetic Learner With A Deliberately Long Family Name',courseName:'Synthetic Emergency First Aid Training for Education and Community Settings' })
    assert.equal(doc.getNumberOfPages(),1)
    await assert.rejects(renderCertificatePdf({ ...values,design:'whiteleaf-v1',background,qualificationText:'SYNTHETIC',learnerName:'Very long name '.repeat(200) }),/too long/)
  })
  it('does not invent a qualification or silently omit the background, and keeps generic templates usable', async () => {
    await assert.rejects(renderCertificatePdf({ ...values,design:'whiteleaf-v1',background }),/qualification/)
    await assert.rejects(renderCertificatePdf({ ...values,design:'whiteleaf-v1',qualificationText:'SYNTHETIC' }),/artwork/)
    const generic = await renderCertificatePdf({ ...values,certificateTitle:'Synthetic Custom Title',certificateBody:'Synthetic Custom Body' })
    const text = pdfContentText(generic.output('arraybuffer'))
    assert.ok(text.includes('Synthetic Custom Title')); assert.ok(text.includes('Synthetic Custom Body'))
  })
  it('uses stored design and qualification fields and the organisation date format for both send and download', () => {
    const payload = certificateDocumentPayload({ learner_name:'Synthetic Learner',course_name:'Synthetic Course',issue_date:'2026-12-01',expiry_date:null,pdf_design:'whiteleaf-v1',qualification_text:'Approved synthetic wording' },{ date_format:'DD/MM/YYYY' },values.verificationUrl)
    assert.equal(payload.design,'whiteleaf-v1'); assert.equal(payload.issueDate,'01/12/2026'); assert.equal(payload.expiryDate,''); assert.equal(payload.qualificationText,'Approved synthetic wording')
  })
  it('keeps both owner-requested sample names below 1 MB with compressed images and full text', async () => {
    for (const [learnerName,courseName] of [['James Smith','Emergency First Aid at Work'],['Alexander Christopher Montgomery-Williams','First Aid at Work']]) {
      const doc=await renderCertificatePdf({...values,learnerName,courseName,design:'whiteleaf-v1',background,qualificationText:'SYNTHETIC SAMPLE ONLY',expiryDate:'02/12/2029'})
      const bytes=doc.output('arraybuffer'),text=pdfContentText(bytes)
      assert.ok(bytes.byteLength<1_000_000,`${learnerName}: ${bytes.byteLength} bytes`)
      assert.ok(text.includes(learnerName));assert.ok(text.includes(courseName));assert.ok(text.includes('Expires: 02/12/2029'))
      assert.ok(doc.output().includes('/FlateDecode'));assert.equal(doc.getNumberOfPages(),1)
    }
  })
  it('creates the real compressed certificate attachment through the email route without contacting a provider', async () => {
    const data=fixture()
    Object.assign(data.certificates[0],{pdf_design:'whiteleaf-v1',qualification_text:'SYNTHETIC SAMPLE ONLY',learner_name:'Synthetic Attachment Learner',issue_date:'2026-12-02',expiry_date:'2029-12-02'})
    const harness=businessHarness(data)
    const {generateCertificatePdfBuffer}=loadTs('lib/server/certificatePdf.ts')
    const business=loadTs('lib/server/businessEmail.ts',{...harness.mocks,'@/lib/server/certificatePdf':{generateCertificatePdfBuffer}})
    const response=await business.emailPost('certificate_email')(harness.request({certificateId:ids.certificate}))
    assert.equal(response.status,200);assert.equal(harness.sent.length,1)
    const attachment=harness.sent[0].message.attachments[0]
    assert.equal(attachment.filename,'certificate.pdf');assert.ok(Buffer.isBuffer(attachment.content))
    assert.ok(attachment.content.length<1_000_000);assert.equal(attachment.content.subarray(0,5).toString(),'%PDF-')
    assert.ok(pdfContentText(attachment.content).includes('Synthetic Attachment Learner'))
    assert.deepEqual(Buffer.from(attachment.content.toString('base64'),'base64'),attachment.content)
    assert.ok(harness.db.state.certificates[0].certificate_emailed_at)
  })
  it('uses the same print asset and compressed renderer for browser PDF downloads', async () => {
    let saved,requested
    const {downloadCertificate}=loadTs('lib/downloadCertificate.ts',{
      '@/lib/certificatePdf':{renderCertificatePdf:async(payload)=>{
        const doc=await renderCertificatePdf(payload)
        return {save:(filename)=>{saved={filename,bytes:Buffer.from(doc.output('arraybuffer'))}}}
      }},
    },{fetch:async(url)=>{requested=url;return new Response(background)}})
    await downloadCertificate({learner_name:'Synthetic Download Learner',course_name:'Synthetic Course',certificate_number:'SAMPLE-DOWNLOAD',pdf_design:'whiteleaf-v1',qualification_text:'SAMPLE ONLY',issue_date:'2026-12-02'}, {date_format:'DD/MM/YYYY'},values.verificationUrl)
    assert.equal(requested,'/certificate-backgrounds/whiteleaf-print.png')
    assert.ok(saved.bytes.length<1_000_000);assert.ok(saved.filename.endsWith('.pdf'))
    assert.ok(pdfContentText(saved.bytes).includes('Synthetic Download Learner'))
  })
})
