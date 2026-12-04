'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { supabase } from '@/lib/supabaseClient'

type Props = {
  clients: any[]; value: string; onChange: (id: string, client?: any) => void
  inputClass: string; placeholder?: string; disabled?: boolean
  organisationId?: string; onClientLoaded?: (client: any) => void
}
const label = (client: any) => [client?.company, client?.name].filter(Boolean).join(' - ') || 'Unnamed client'

export default function ClientPicker({ clients, value, onChange, inputClass, placeholder = 'Search clients...', disabled = false, organisationId, onClientLoaded }: Props) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [remote, setRemote] = useState<any[]>([])
  const [selectedRemote, setSelectedRemote] = useState<any>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const root = useRef<HTMLDivElement>(null)
  const listId = useId()
  const selected = clients.find((client) => client.id === value && (!organisationId || !client.organisation_id || client.organisation_id === organisationId)) ||
    (selectedRemote?.id === value && (!organisationId || selectedRemote.organisation_id === organisationId) ? selectedRemote : null)
  useEffect(() => { if (selected) setQuery(label(selected)); else if (!value) setQuery('') }, [selected, value])
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) { setOpen(false); setQuery(selected ? label(selected) : '') } }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open, selected])
  useEffect(() => {
    if (!organisationId || !value || selected) return
    let current = true
    void supabase.from('clients').select('id,organisation_id,company,name,email,phone,address').eq('organisation_id', organisationId).eq('id', value).maybeSingle().then(({ data }) => { if (current) setSelectedRemote(data) })
    return () => { current = false }
  }, [organisationId, value, selected])
  useEffect(() => {
    if (!organisationId || !open) return
    let current = true
    setLoading(true); setError(false); setActiveIndex(-1)
    const timer = setTimeout(async () => {
      const term = query.trim().replace(/[%_,()."\\]/g, ' ')
      let request = supabase.from('clients').select('id,organisation_id,company,name,email,phone,address').eq('organisation_id', organisationId)
      if (term) request = request.or(`company.ilike.%${term}%,name.ilike.%${term}%,email.ilike.%${term}%,phone.ilike.%${term}%`)
      const result = await request.order('company').order('id').limit(20)
      if (current) { setRemote(result.data || []); setError(Boolean(result.error)); setLoading(false) }
    }, 250)
    return () => { current = false; clearTimeout(timer) }
  }, [organisationId, open, query])
  const matches = organisationId ? remote : clients.filter((client) => `${client.company} ${client.name} ${client.email} ${client.phone}`.toLowerCase().includes(query.trim().toLowerCase())).slice(0,20)
  const select = (client: any) => {
    setSelectedRemote(client); onClientLoaded?.(client); onChange(client.id, client); setQuery(label(client)); setOpen(false)
  }
  return <div className="relative" ref={root}>
    <div className="flex gap-2">
      <input className={`${inputClass} min-w-0 flex-1`} role="combobox" aria-label={placeholder} aria-expanded={open} aria-controls={listId} aria-autocomplete="list" placeholder={placeholder} value={query} disabled={disabled}
        onFocus={() => { setOpen(true); if (value) setQuery('') }}
        onChange={(event) => { setQuery(event.target.value); setOpen(true) }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setOpen(false)
          if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); setActiveIndex(Math.min(matches.length - 1, activeIndex + 1)) }
          if (event.key === 'ArrowUp') { event.preventDefault(); setActiveIndex(Math.max(0, activeIndex - 1)) }
          if (event.key === 'Enter' && open && activeIndex >= 0 && matches[activeIndex]) { event.preventDefault(); select(matches[activeIndex]) }
        }} />
      {value && <button type="button" className="rounded-md border border-slate-200 px-3 text-slate-600" title="Clear selected client" aria-label="Clear selected client" disabled={disabled} onClick={() => { onChange(''); setQuery(''); setSelectedRemote(null); setOpen(false) }}><X size={16} /></button>}
    </div>
    {open && !disabled && <div id={listId} role="listbox" className="absolute z-30 mt-2 max-h-64 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
      {loading ? <p className="p-3 text-sm text-slate-500">Searching clients...</p> : error ? <p className="p-3 text-sm text-red-700">Client search unavailable. Try again.</p> : matches.length ? matches.map((client, index) => <button key={client.id} type="button" role="option" aria-selected={value === client.id} className={`block w-full border-b border-slate-100 px-3 py-3 text-left text-sm hover:bg-slate-50 ${activeIndex === index ? 'bg-slate-50' : ''}`} onMouseDown={(event) => event.preventDefault()} onClick={() => select(client)}><span className="font-medium text-slate-900">{client.company || client.name}</span><span className="block text-xs text-slate-500">{[client.name,client.email].filter(Boolean).join(' - ')}</span></button>) : <p className="p-3 text-sm text-slate-500">No clients found</p>}
    </div>}
  </div>
}
