'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import { supabase } from '@/lib/supabaseClient'
import ClientPicker from '../ClientPicker'
import SearchableSelect from '../../components/SearchableSelect'

const input = 'w-full min-w-0 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm'
const button = 'rounded-md bg-slate-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50'

export function AddReservedPlaces({ booking, organisationId, onSaved }: { booking:any; organisationId:string; onSaved:()=>void }) {
  const [count,setCount] = useState('1'), [clientId,setClientId] = useState(booking.course_delivery_type === 'public' ? '' : booking.client_id || '')
  const [name,setName] = useState(booking.course_delivery_type === 'public' ? '' : booking.booking_contact_name || '')
  const [email,setEmail] = useState(booking.course_delivery_type === 'public' ? '' : booking.booking_contact_email || '')
  const [phone,setPhone] = useState(booking.course_delivery_type === 'public' ? '' : booking.booking_contact_phone || '')
  const [price,setPrice] = useState(''), [message,setMessage] = useState(''), [busy,setBusy] = useState(false), [uncertain,setUncertain] = useState(false)
  const lock=useRef(false), requestId=useRef<string|null>(null)
  const save=async()=>{
    if (lock.current || uncertain) return
    const quantity=Number(count), amount=price.trim() ? Number(price) : null
    if (!Number.isInteger(quantity)||quantity<1||quantity>500|| (amount!==null&&(!Number.isFinite(amount)||amount<0))) { setMessage('Enter 1-500 places and a valid optional price.'); return }
    if (!requestId.current) requestId.current=crypto.randomUUID()
    lock.current=true;setBusy(true);setMessage('')
    try {
      const result=await supabase.rpc('reserve_booking_places',{ p_booking_id:booking.id,p_count:quantity,p_request_id:requestId.current,p_client_id:clientId||null,p_booker_name:name||null,p_booker_email:email||null,p_booker_phone:phone||null,p_unit_price:amount })
      if (result.error) throw result.error
      requestId.current=null;setMessage(`${quantity} reserved place(s) added. No learner contacts or emails created.`);onSaved()
    } catch { setUncertain(true);setMessage('Could not confirm the result. Refresh and review existing places before adding again. No emails were sent.') }
    finally { lock.current=false;setBusy(false) }
  }
  return <details className="rounded-lg border border-slate-200 bg-white p-4">
    <summary className="cursor-pointer text-sm font-semibold">Reserve unnamed places</summary>
    <div className="mt-4 grid gap-3 sm:grid-cols-2">
      <label className="text-xs text-slate-500">Number of places<input className={input} type="number" min="1" max="500" value={count} onChange={(event)=>setCount(event.target.value)} disabled={busy||uncertain}/></label>
      <label className="text-xs text-slate-500">Price per place (optional)<input className={input} type="number" min="0" step="0.01" value={price} onChange={(event)=>setPrice(event.target.value)} disabled={busy||uncertain}/></label>
      {booking.course_delivery_type==='public'&&<ClientPicker organisationId={organisationId} clients={[]} value={clientId} onChange={setClientId} inputClass={input} placeholder="Client for these places (optional)" disabled={busy||uncertain}/>}
      <input className={input} aria-label="Reserved places booker name" placeholder="Booking contact name" value={name} onChange={(event)=>setName(event.target.value)} disabled={busy||uncertain}/>
      <input className={input} type="email" aria-label="Reserved places booker email" placeholder="Booking contact email" value={email} onChange={(event)=>setEmail(event.target.value)} disabled={busy||uncertain}/>
      <input className={input} aria-label="Reserved places booker phone" placeholder="Booking contact phone" value={phone} onChange={(event)=>setPhone(event.target.value)} disabled={busy||uncertain}/>
    </div>
    <button className={`${button} mt-3`} disabled={busy||uncertain} onClick={save}>{busy?'Saving...':'Add reserved places'}</button>
    {message&&<p className="mt-3 text-sm text-slate-600" role="status">{message}</p>}
  </details>
}

export function UnnamedPlaceCard({ place,organisationId,isPublic,onSaved,invoiceSelected,onToggleInvoice,onPriceChange,invoiceNumber }: { place:any;organisationId:string;isPublic:boolean;onSaved:()=>void;invoiceSelected:boolean;onToggleInvoice:()=>void;onPriceChange:(price:string)=>void;invoiceNumber?:string }) {
  const [mode,setMode]=useState<'existing'|'new'>('existing'), [query,setQuery]=useState(''), [options,setOptions]=useState<any[]>([]), [personId,setPersonId]=useState('')
  const [name,setName]=useState(''), [email,setEmail]=useState(place.pending_email||''), [phone,setPhone]=useState(''), [message,setMessage]=useState(''), [busy,setBusy]=useState(false)
  const priceDirty = place.unit_price == null || place.unit_price === '' ? place.stored_unit_price != null
    : place.stored_unit_price == null || Number(place.unit_price)!==Number(place.stored_unit_price)
  const search=async()=>{
    const term=query.trim().replace(/[%_,()."\\]/g,' ')
    if (!term) return
    const result=await supabase.from('delegates').select('id,full_name,email,phone').eq('organisation_id',organisationId).or(`full_name.ilike.%${term}%,email.ilike.%${term}%,phone.ilike.%${term}%`).order('full_name').order('id').limit(20)
    if (result.error) setMessage('Delegate search unavailable');else setOptions(result.data||[])
  }
  const save=async()=>{
    if (busy) return
    if (priceDirty) {setMessage('Save prices before naming this place.');return}
    if (mode==='existing'&&!personId) {setMessage('Select an existing delegate.');return}
    setBusy(true);setMessage('')
    const result=await supabase.rpc('assign_booking_place',{ p_place_id:place.booking_delegate_id,p_delegate_id:mode==='existing'?personId:null,p_full_name:mode==='new'?name:null,p_email:mode==='new'?email:null,p_phone:mode==='new'?phone:null })
    setBusy(false)
    if (result.error) setMessage(result.error.message);else onSaved()
  }
  const updateClient=async(clientId:string)=>{
    if (priceDirty) {setMessage('Save prices before changing the client.');return}
    const result=await supabase.from('booking_delegates').update({client_id:clientId||null}).eq('id',place.booking_delegate_id).eq('organisation_id',organisationId)
    if (result.error) setMessage(result.error.message);else onSaved()
  }
  return <div className="space-y-3 border-b border-slate-100 p-4">
    <div className="flex flex-wrap items-center gap-3"><strong className="text-sm">Unnamed Delegate</strong><span className="text-xs text-amber-800">Awaiting details</span>{place.source_registration_id&&<span className="text-xs text-slate-500">Registration {place.source_registration_id}</span>}
      {place.invoice_id&&invoiceNumber&&<Link className="text-xs text-slate-600" href={`/dashboard/invoices?search=${encodeURIComponent(invoiceNumber)}`}>View invoice {invoiceNumber}</Link>}</div>
    {isPublic&&<div className="grid gap-3 sm:grid-cols-2"><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={invoiceSelected} onChange={onToggleInvoice} disabled={!!place.invoice_id}/>Include in client invoice</label><input className={input} aria-label={`Price for reserved place ${place.booking_delegate_id}`} type="number" min="0" step="0.01" value={String(place.unit_price??'')} onChange={(event)=>onPriceChange(event.target.value)} disabled={!!place.invoice_id}/>
      {!place.invoice_id&&<ClientPicker organisationId={organisationId} clients={[]} value={place.client_id||''} onChange={(id)=>void updateClient(id)} inputClass={input} placeholder="Client for this reserved place"/>}</div>}
    <details><summary className="cursor-pointer text-sm text-slate-700">Assign delegate details</summary><div className="mt-3 space-y-3">
      <div className="flex gap-4 text-sm"><label><input type="radio" checked={mode==='existing'} onChange={()=>setMode('existing')}/> Existing delegate</label><label><input type="radio" checked={mode==='new'} onChange={()=>setMode('new')}/> New delegate</label></div>
      {mode==='existing'?<><div className="flex gap-2"><input className={input} placeholder="Search delegates..." value={query} onChange={(event)=>setQuery(event.target.value)} onKeyDown={(event)=>{if(event.key==='Enter'){event.preventDefault();void search()}}}/><button className={button} onClick={search}>Search</button></div><SearchableSelect options={options.map((person)=>({ value:person.id,label:person.full_name,detail:[person.email||'No email',person.phone,'Record '+person.id].filter(Boolean).join(' - ') }))} value={personId} onChange={setPersonId} inputClass={input} placeholder="Select delegate..."/></>:<div className="grid gap-3 sm:grid-cols-3"><input className={input} placeholder="Actual delegate name" value={name} onChange={(event)=>setName(event.target.value)}/><input className={input} type="email" placeholder="Email (optional)" value={email} onChange={(event)=>setEmail(event.target.value)}/><input className={input} placeholder="Phone (optional)" value={phone} onChange={(event)=>setPhone(event.target.value)}/></div>}
      <button className={button} disabled={busy} onClick={save}>{busy?'Saving...':'Name this place'}</button>
    </div></details>
    {message&&<p role="status" className="text-sm text-red-700">{message}</p>}
  </div>
}
