import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renderCertificatePdf } from '@/lib/certificatePdf'

export async function generateCertificatePdfBuffer(payload: Parameters<typeof renderCertificatePdf>[0]) {
  const background = payload.design === 'whiteleaf-v1'
    ? new Uint8Array(await readFile(join(process.cwd(), 'public/certificate-backgrounds/whiteleaf-print.png')))
    : undefined
  const doc = await renderCertificatePdf({ ...payload, background })
  return Buffer.from(doc.output('arraybuffer'))
}
