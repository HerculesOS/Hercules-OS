export type InvoiceView = 'operational' | 'historical'

export const initialInvoiceView = (
  operationalCount: number | null,
  historicalCount: number | null,
  hasOperationalContext = false
): InvoiceView =>
  !hasOperationalContext && operationalCount === 0 && (historicalCount ?? 0) > 0
    ? 'historical'
    : 'operational'

export const historicalInvoiceSearch = (input: string) => {
  const term = input.replace(/[%_,()."\\*]/g, ' ').replace(/\s+/g, ' ').trim()
  return term
    ? `source_number.ilike.%${term}%,client_name.ilike.%${term}%,po_number.ilike.%${term}%`
    : ''
}

export const historicalInvoiceAmount = (value: number | string | null | undefined) =>
  value == null || String(value).trim() === '' || !Number.isFinite(Number(value))
    ? 'Not supplied'
    : new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(Number(value))
