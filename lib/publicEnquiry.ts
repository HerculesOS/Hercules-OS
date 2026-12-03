export function publicEnquiryValues(body: Record<string, unknown>) {
  const field = (name: string, required = false, limit = 250) => {
    const value = typeof body[name] === 'string' ? (body[name] as string).trim() : ''
    if ((required && !value) || value.length > limit) throw new Error(`Please check ${name.replaceAll('_', ' ')}.`)
    return value
  }
  const email = field('email', true)
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) throw new Error('Enter a valid email address.')
  const learnerCount = body.learner_count == null || body.learner_count === '' ? null : Number(body.learner_count)
  if (learnerCount !== null && (!Number.isSafeInteger(learnerCount) || learnerCount < 1 || learnerCount > 100000)) throw new Error('Enter a valid number of learners.')
  const preferredDate = field('preferred_date')
  if (preferredDate && (!/^\d{4}-\d{2}-\d{2}$/.test(preferredDate) || new Date(`${preferredDate}T12:00:00Z`).toISOString().slice(0, 10) !== preferredDate)) throw new Error('Enter a valid preferred date.')
  const notes = field('notes', false, 8000)
  return {
    company_name: field('company_name', true), contact_name: field('contact_name', true), email,
    phone: field('phone'), course_name: field('course_name', true), preferred_date: preferredDate || null,
    learner_count: learnerCount, location: field('location', false, 1000),
    notes: `Request type: ${body.request_type === 'public' ? 'Public/open course enquiry' : 'Private/in-house course enquiry'}${notes ? `\n\nNotes: ${notes}` : ''}`,
    status: 'new',
  }
}
