import { inflateSync } from 'node:zlib'

// Inspect the generated PDF's non-image streams, whether compressed or plain.
export function pdfContentText(buffer) {
  const raw = Buffer.from(buffer).toString('latin1')
  return [...raw.matchAll(/(\d+ \d+ obj[\s\S]*?)stream\r?\n([\s\S]*?)\r?\nendstream/g)]
    .filter((match) => !match[1].includes('/Subtype /Image'))
    .map((match) => match[1].includes('/FlateDecode') ? inflateSync(Buffer.from(match[2], 'latin1')).toString('latin1') : match[2]).join('\n')
}
