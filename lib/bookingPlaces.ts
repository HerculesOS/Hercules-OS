export const isUnnamedPlace = (row: { is_unnamed?: boolean; delegate_id?: string | null }) =>
  row.is_unnamed === true || row.delegate_id === null

export function bookingPlaceRows(links: any[], delegates: any[], booking?: any) {
  const people = new Map(delegates.map((person) => [person.id,person]))
  return links.map((link) => {
    const person = link.delegate_id ? people.get(link.delegate_id) : null
    if (link.delegate_id && !person) throw new Error('A linked delegate could not be loaded')
    return { ...person, ...link, id:person?.id || `place:${link.id}`,delegate_id:link.delegate_id || null,
      booking_delegate_id:link.id,is_unnamed:!link.delegate_id,full_name:person?.full_name || 'Unnamed Delegate',
      client_id:link.client_id || person?.client_id || (booking?.course_delivery_type !== 'public' ? booking?.client_id : null) || null,
      email:person?.email || '',phone:person?.phone || '',notes:person?.notes || '',
      unit_price:link.unit_price == null ? null : Number(link.unit_price),
      stored_unit_price:link.unit_price == null ? null : Number(link.unit_price),
      attendance_status:link.attendance_status || 'not_marked',result_status:link.result_status || 'not_assessed',
      attendance_notes:link.attendance_notes || '' }
  })
}
