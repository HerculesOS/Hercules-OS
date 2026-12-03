type Course = { id?: string; name?: string; certificate_validity_years?: number | string | null }
type Booking = { course_template_id?: string | null; course_name?: string | null }

export function findBookingCourse(booking: Booking | null, courses: Course[]) {
  if (booking?.course_template_id) return courses.find((course) => course.id === booking.course_template_id) || null
  const matches = courses.filter((course) => course.name?.trim().toLowerCase() === booking?.course_name?.trim().toLowerCase())
  return matches.length === 1 ? matches[0] : null
}

export function certificateValidityYears(course: Course | null, template: { validity_years?: number | string | null; pdf_design?: string } | null) {
  const configured = course?.certificate_validity_years
  if (configured !== undefined && configured !== null && configured !== '') {
    const years = Number(configured)
    if (!Number.isInteger(years) || years < 1 || years > 20) throw new Error('Course certificate validity must be between 1 and 20 years')
    return years
  }
  if (template?.pdf_design === 'whiteleaf-v1' && !Number(template.validity_years)) return 0
  return Number(template?.validity_years ?? 3)
}

export function addCertificateCalendarYears(date: string, years: number) {
  if (!years) return ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(years) || years < 1 || years > 20) throw new Error('Invalid certificate date or validity')
  const [year, month, day] = date.split('-').map(Number)
  const source = new Date(Date.UTC(year, month - 1, day))
  if (source.toISOString().slice(0, 10) !== date) throw new Error('Invalid certificate date')
  const targetYear = year + years
  const lastDay = new Date(Date.UTC(targetYear, month, 0)).getUTCDate()
  return `${targetYear}-${String(month).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`
}
