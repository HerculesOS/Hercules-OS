// Local-only UI checks: synthetic sessions/data, no production requests or writes.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { chromium } from '@playwright/test'

const origin=process.env.WHITELEAF_TEST_URL||'http://127.0.0.1:3119'
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw Error('Loopback test server required')
const browser=await chromium.launch({channel:'msedge',headless:true,chromiumSandbox:true})
const user={id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',email:'owner@example.test',aud:'authenticated',role:'authenticated'}
const org={id:'11111111-1111-4111-8111-111111111111',name:'Synthetic Invoice Workspace',timezone:'Europe/London',date_format:'DD/MM/YYYY',automatic_emails_enabled:false}
const jwt=[Buffer.from('{}').toString('base64url'),Buffer.from(JSON.stringify({sub:user.id,exp:Math.floor(Date.now()/1000)+3600,aud:'authenticated'})).toString('base64url'),'synthetic'].join('.')
const session={access_token:jwt,refresh_token:'synthetic',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user}
const historical=Array.from({length:25},(_,i)=>({id:`synthetic-history-${i}`,organisation_id:org.id,source_number:`OLD-${String(i+1).padStart(4,'0')}`,source_id:`source-${i}`,client_name:i===24?'Beyond First Page School':'Synthetic Client',source_status:'Final',source_date_basis:'tax_point',reference_date:'2026-10-01',tax_point_date:'2026-10-01',invoice_date:null,payment_status:'unknown',gross_total:i===0?null:120,net_total:100,tax_total:20,po_number:null,date_finalised:null}))
let operational=[]
let unavailable=false
const requests=[]
const writes=[]
const errors=[]
const context=await browser.newContext()
try{
  await context.addInitScript(stored=>localStorage.setItem('sb-127-auth-token',JSON.stringify(stored)),session)
  await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url())
    if(url.origin===origin){if(request.method()!=='GET')writes.push(url.pathname);return route.continue()}
    if(url.origin!=='http://127.0.0.1:54321')return route.abort('blockedbyclient')
    requests.push({path:url.pathname,query:url.searchParams,method:request.method()})
    if(!['GET','HEAD'].includes(request.method()))writes.push(url.pathname)
    if(url.pathname==='/auth/v1/user')return route.fulfill({json:user})
    if(url.pathname.startsWith('/auth/'))return route.fulfill({json:session})
    let data=[]
    if(url.pathname.endsWith('/profiles'))data=[{id:user.id,organisation_id:org.id,role:'owner'}]
    if(url.pathname.endsWith('/organisations'))data=[org]
    if(url.pathname.endsWith('/invoices'))data=operational
    if(url.pathname.endsWith('/historical_invoices')){
      assert.equal(url.searchParams.get('organisation_id'),`eq.${org.id}`)
      if(unavailable&&request.method()==='GET')return route.fulfill({status:503,json:{message:'Synthetic unavailable'}})
      data=historical
      const filter=url.searchParams.get('or')
      if(filter){const term=filter.match(/ilike\.%([^%]*)%/)?.[1]?.toLowerCase()||'';data=data.filter(r=>[r.source_number,r.client_name,r.po_number||''].some(v=>v.toLowerCase().includes(term)))}
    }
    const total=data.length
    const offset=Number(url.searchParams.get('offset')||0),limit=Number(url.searchParams.get('limit')||data.length)
    data=data.slice(offset,offset+limit)
    const single=(request.headers().accept||'').includes('vnd.pgrst.object')
    return route.fulfill({status:200,headers:{'content-type':'application/json','access-control-expose-headers':'content-range','content-range':`${data.length?offset:0}-${Math.max(offset,offset+data.length-1)}/${total}`},body:request.method()==='HEAD'?'':JSON.stringify(single?data[0]||null:data)})
  })
  const page=await context.newPage()
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(`${origin}/dashboard/invoices`)
  const historyTab=page.getByRole('tab',{name:'Historical (25)',exact:true})
  await historyTab.waitFor()
  await page.waitForFunction(()=>document.getElementById('historical-invoice-tab')?.getAttribute('aria-selected')==='true')
  await page.getByText('Showing 1\u201320 of 25 historical invoices',{exact:true}).waitFor()
  assert.equal(await page.getByText('Operational financial summary',{exact:true}).isVisible(),false)
  const panel=page.getByRole('tabpanel',{name:'Historical (25)',exact:true})
  assert.equal(await panel.getByText('Payment unknown',{exact:true}).count(),20)
  assert.equal(await panel.getByRole('button',{name:/send|edit|paid|secure|delete/i}).count(),0)
  await panel.locator('summary').first().click()
  await panel.getByText('Not exported',{exact:true}).first().waitFor()
  assert.ok(await panel.getByText('Not supplied',{exact:true}).count()>0)
  await panel.getByRole('button',{name:'Next',exact:true}).click()
  await page.getByText('Showing 21\u201325 of 25 historical invoices',{exact:true}).waitFor()
  await page.getByLabel('Search historical invoices').fill('Beyond First Page')
  await page.getByText('Showing 1\u20131 of 1 historical invoices',{exact:true}).waitFor()
  assert.ok(requests.some(r=>r.path.endsWith('/historical_invoices')&&r.query.get('or')?.includes('Beyond First Page')&&r.query.get('offset')==='0'))
  await page.getByLabel('Search historical invoices').fill('OLD-0003')
  await page.getByText('Showing 1\u20131 of 1 historical invoices',{exact:true}).waitFor()
  await panel.getByText('OLD-0003',{exact:true}).waitFor()
  await page.getByLabel('Search historical invoices').fill('no-match')
  await page.getByText('No historical invoices match',{exact:true}).waitFor()
  await page.getByLabel('Search historical invoices').fill('')
  await page.getByText('Showing 1\u201320 of 25 historical invoices',{exact:true}).waitFor()
  await page.setViewportSize({width:390,height:844})
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  await fs.mkdir('tmp/browser',{recursive:true})
  await page.screenshot({path:'tmp/browser/invoices-historical-mobile-synthetic.png',fullPage:true})
  await page.setViewportSize({width:1280,height:900})
  await page.screenshot({path:'tmp/browser/invoices-historical-desktop-synthetic.png',fullPage:true})
  await page.getByRole('tab',{name:'Operational (0)',exact:true}).click()
  await page.getByText('Operational financial summary',{exact:true}).waitFor()
  await page.getByText('No invoices to show',{exact:true}).waitFor()
  await page.getByRole('tab',{name:'Operational (0)',exact:true}).press('ArrowRight')
  assert.equal(await historyTab.getAttribute('aria-selected'),'true')
  await page.reload()
  await historyTab.waitFor()
  await page.getByText('Showing 1\u201320 of 25 historical invoices',{exact:true}).waitFor()
  console.log('PASS: historical default/counts, read-only/payment-unknown display, invoice/client search across pages, pagination, missing fields, manual and keyboard tabs, mobile/desktop layouts; no writes.')

  await page.goto(`${origin}/dashboard/invoices?search=SYNTHETIC`)
  await historyTab.waitFor()
  assert.equal(await page.getByRole('tab',{name:'Operational (0)',exact:true}).getAttribute('aria-selected'),'true')
  operational=[{id:'synthetic-live',organisation_id:org.id,invoice_number:'LIVE-001',recipient_name:'Synthetic Operational Recipient',invoice_target_type:'custom',amount:100,total_amount:120,vat_amount:20,status:'draft',due_date:null,secured_at:null}]
  await page.goto(`${origin}/dashboard/invoices`)
  await page.getByRole('tab',{name:'Operational (1)',exact:true}).waitFor()
  assert.equal(await page.getByRole('tab',{name:'Operational (1)',exact:true}).getAttribute('aria-selected'),'true')
  await page.getByText('LIVE-001',{exact:true}).waitFor()
  console.log('PASS: operational URL search and operational-record default remain intact.')
  unavailable=true
  await historyTab.click()
  await page.getByRole('alert').filter({hasText:'Historical invoices are unavailable'}).waitFor()
  assert.deepEqual(errors,[])
  assert.deepEqual(writes,[])
  console.log('PASS: historical query errors are visible; no browser errors, data mutations or email requests.')
}catch(error){
  console.error('Synthetic invoice diagnostics:',JSON.stringify({errors,requests:requests.map(r=>({path:r.path,method:r.method,query:r.query.toString()}))}))
  console.error(await context.pages()[0]?.locator('body').innerText().catch(()=>''))
  throw error
}finally{await context.close();await browser.close()}
