import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { initialInvoiceView, historicalInvoiceSearch, historicalInvoiceAmount } from '../lib/invoiceViews.ts'

describe('operational and historical invoice views', () => {
  it('opens historical invoices when only historical records exist', () => {
    assert.equal(initialInvoiceView(0, 50), 'historical')
  })
  it('keeps operational invoices first when operational records exist', () => {
    assert.equal(initialInvoiceView(1, 50), 'operational')
  })
  it('keeps the creation workflow for an empty workspace or an unavailable count', () => {
    assert.equal(initialInvoiceView(0, 0), 'operational')
    assert.equal(initialInvoiceView(null, 50), 'operational')
    assert.equal(initialInvoiceView(0, null), 'operational')
  })
  it('preserves operational booking/search/status links', () => {
    assert.equal(initialInvoiceView(0, 50, true), 'operational')
  })
  it('searches original invoice number, client and PO on the server', () => {
    assert.equal(historicalInvoiceSearch('  INV-123  '), 'source_number.ilike.%INV-123%,client_name.ilike.%INV-123%,po_number.ilike.%INV-123%')
    assert.ok(historicalInvoiceSearch('Synthetic School').includes('client_name.ilike.%Synthetic School%'))
  })
  it('removes filter grammar and wildcard characters without constructing extra conditions', () => {
    assert.equal(historicalInvoiceSearch('  %_,()."\\*  '), '')
    const filter = historicalInvoiceSearch('Example, (School)')
    assert.equal(filter.split(',').length, 3)
    assert.ok(filter.includes('%Example School%'))
  })
  it('does not turn missing historical amounts into zero', () => {
    for (const value of [null, undefined, '', ' ', 'invalid']) assert.equal(historicalInvoiceAmount(value), 'Not supplied')
    assert.equal(historicalInvoiceAmount(0), '\u00a30.00')
    assert.equal(historicalInvoiceAmount('123.45'), '\u00a3123.45')
  })
})
