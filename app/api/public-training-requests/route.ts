import { adminDatabase } from '@/lib/server/database'
import { publicEnquiryValues } from '@/lib/publicEnquiry'

export async function POST(request: Request) {
  try {
    const text = await request.text()
    if (text.length > 16000) return Response.json({ error: 'This request is too large.' }, { status: 413 })
    const body = JSON.parse(text)
    const slug = typeof body.slug === 'string' ? body.slug.trim() : ''
    if (!slug || slug.length > 200) return Response.json({ error: 'Request form not found.' }, { status: 404 })
    const values = publicEnquiryValues(body)
    const db = adminDatabase()
    const lookup = await db.rpc('get_public_organisation_by_slug', { p_slug: slug })
    if (lookup.error || !Array.isArray(lookup.data) || lookup.data.length !== 1 || !lookup.data[0]?.id) {
      return Response.json({ error: 'Request form not found.' }, { status: 404 })
    }
    // Explicit allowlist: no incoming org, owner, status, booking or client IDs.
    const result = await db.from('training_requests').insert({ ...values, organisation_id: lookup.data[0].id })
    if (result.error) return Response.json({ error: 'Could not save your enquiry. Please contact the training provider.' }, { status: 500 })
    return Response.json({ success: true })
  } catch {
    return Response.json({ error: 'Please check the required fields, email, preferred date and number of learners.' }, { status: 400 })
  }
}
