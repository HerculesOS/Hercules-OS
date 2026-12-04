// Loopback-only acceptance checks with synthetic records and blocked external traffic.
import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

const origin = process.env.WHITELEAF_TEST_URL || 'http://127.0.0.1:3124'
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
const id = digit => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`
const org = { id:id('1'), name:'Synthetic Daily Workspace', timezone:'Europe/London', date_format:'DD/MM/YYYY', automatic_emails_enabled:false, public_request_slug:'synthetic' }
const user = { id:id('2'), email:'operator@example.test', aud:'authenticated', role:'authenticated' }
const client = { id:id('3'), organisation_id:org.id, company:'Beyond Thousand Synthetic', name:'Synthetic Contact', email:'office@example.test', address:'Synthetic Venue' }
const delegate = { id:id('4'), organisation_id:org.id, client_id:client.id, full_name:'Synthetic Daily Learner', email:'learner@example.test' }
const trainer = { id:id('5'), organisation_id:org.id, name:'Synthetic Trainer' }
const course = { id:id('6'), organisation_id:org.id, name:'Synthetic Course', duration_days:2, default_start_time:'09:00', default_end_time:'16:00', certificate_validity_years:3 }
const booking = { id:id('7'), organisation_id:org.id, client_id:client.id, trainer_id:trainer.id, course_template_id:course.id, course_name:course.name, client_name:client.company, course_delivery_type:'private', date:'2027-01-04', end_date:'2027-01-11', start_time:'09:00', end_time:'16:00', status:'confirmed', created_at:'2026-12-01T12:00:00Z' }
const sessions = ['2027-01-04','2027-01-11'].map((session_date,index)=>({ id:id(String(index+8)), organisation_id:org.id, booking_id:booking.id, session_date, start_time:'09:00', end_time:'16:00', sort_order:index }))
booking.booking_sessions=sessions
const place = { id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', organisation_id:org.id, booking_id:booking.id, delegate_id:delegate.id, client_id:client.id, attendance_status:'present', result_status:'passed', unit_price:null }
const tables = { organisations:[org], profiles:[{id:user.id,organisation_id:org.id,role:'owner'}], clients:[client], delegates:[delegate], trainers:[trainer], course_templates:[course], bookings:[booking], booking_sessions:sessions, booking_delegates:[place] }
const jwt=[Buffer.from('{}').toString('base64url'),Buffer.from(JSON.stringify({sub:user.id,exp:Math.floor(Date.now()/1000)+3600,aud:'authenticated'})).toString('base64url'),'synthetic'].join('.')
const session={access_token:jwt,refresh_token:'synthetic-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user}
const browser=await chromium.launch({channel:'msedge',headless:true,chromiumSandbox:true})
const context=await browser.newContext()
const reads=[], writes=[], errors=[], alerts=[]
try {
  await context.route('**/*',async route=>{
    const request=route.request(), url=new URL(request.url())
    if(url.origin===origin) {
      if(url.pathname.startsWith('/api/') && request.method()!=='GET') { errors.push('Unexpected local API write'); return route.abort() }
      return route.continue()
    }
    if(url.origin!=='http://127.0.0.1:54321') { errors.push('External request blocked'); return route.abort() }
    if(url.pathname==='/auth/v1/user') return route.fulfill({json:user})
    if(url.pathname.startsWith('/auth/')) return route.fulfill({json:session})
    const table=url.pathname.split('/').at(-1)
    let data=tables[table] || []
    const readRpc=['get_public_organisation_by_slug','verify_certificate'].includes(table)
    if(table==='get_public_organisation_by_slug') data=[{id:org.id,name:org.name,public_slug:'synthetic'}]
    if(request.method()==='PATCH' && table==='delegates') {
      writes.push({url,body:request.postDataJSON()})
      Object.assign(delegate,request.postDataJSON())
    } else if(!['GET','HEAD'].includes(request.method())&&!readRpc) { errors.push('Unexpected database write'); return route.abort() }
    else reads.push(url)
    for(const field of ['id','client_id','delegate_id','booking_id','trainer_id']) {
      const value=url.searchParams.get(field)
      if(value?.startsWith('eq.')) data=data.filter(row=>row[field]===value.slice(3))
    }
    const single=(request.headers().accept||'').includes('vnd.pgrst.object')
    return route.fulfill({status:200,headers:{'content-type':'application/json','content-range':`0-${Math.max(0,data.length-1)}/${data.length}`,'access-control-expose-headers':'content-range'},body:JSON.stringify(single?data[0]||null:data)})
  })
  await context.addInitScript(stored=>localStorage.setItem('sb-127-auth-token',JSON.stringify(stored)),session)
  const page=await context.newPage()
  page.on('pageerror',error=>errors.push(error.message))
  page.on('dialog',async dialog=>{alerts.push(dialog.message());await dialog.accept()})
  await page.goto(`${origin}/dashboard/delegates/${delegate.id}`)
  await page.getByRole('button',{name:'Edit delegate',exact:true}).waitFor()
  assert.equal(reads.filter(url=>url.pathname.endsWith('/clients')&&!url.searchParams.has('id')).length,0,'Profile must not download an organisation-wide client list')
  await page.getByRole('button',{name:'Edit delegate',exact:true}).click()
  const picker=page.getByRole('combobox',{name:'Search clients...',exact:true})
  const search=page.waitForRequest(request=>request.url().includes('/clients?')&&new URL(request.url()).searchParams.get('or')?.includes('Beyond Thousand'))
  await picker.fill('Beyond Thousand')
  await search
  await page.getByRole('option',{name:/Beyond Thousand Synthetic/}).click()
  const query=reads.findLast(url=>url.pathname.endsWith('/clients')&&url.searchParams.has('or'))
  assert.equal(query.searchParams.get('limit'),'20')
  assert.equal(query.searchParams.get('organisation_id'),`eq.${org.id}`)
  await picker.click()
  await page.getByRole('heading',{name:delegate.full_name,exact:true}).click()
  await page.getByRole('listbox').waitFor({state:'hidden'})
  await page.getByRole('button',{name:'Clear selected client',exact:true}).click()
  await page.getByPlaceholder('Email',{exact:true}).fill('invalid-email')
  await page.getByRole('button',{name:'Save changes',exact:true}).click()
  assert.equal(writes.length,0)
  assert.match(alerts.at(-1),/valid email/)
  await page.getByPlaceholder('Email',{exact:true}).fill('  updated@example.test  ')
  await page.getByRole('button',{name:'Save changes',exact:true}).click()
  await page.getByRole('button',{name:'Edit delegate',exact:true}).waitFor()
  assert.equal(writes.length,1)
  assert.equal(writes[0].body.client_id,null)
  assert.equal(writes[0].body.email,'updated@example.test')
  assert.equal(writes[0].url.searchParams.get('organisation_id'),`eq.${org.id}`)
  assert.equal(writes[0].url.searchParams.get('id'),`eq.${delegate.id}`)
  console.log('PASS: delegate profile searches beyond 1,000 without bulk lookup, closes on click-away, validates email and saves standalone delegates in the correct organisation')

  for(const path of ['/dashboard','/dashboard/clients','/dashboard/delegates','/dashboard/bookings','/dashboard/calendar','/dashboard/trainers','/dashboard/invoices','/dashboard/certificates','/dashboard/renewals','/dashboard/reports','/dashboard/settings','/dashboard/setup',`/dashboard/clients/${client.id}`,`/dashboard/trainers/${trainer.id}`]) {
    await page.goto(origin+path)
    await page.getByRole('button',{name:'Log out',exact:true}).waitFor()
    await page.waitForFunction(()=>!/^Loading|Loading.*\.\.\./m.test(document.querySelector('main')?.innerText||''),{},{timeout:15000})
    assert.equal(await page.locator('main').count(),1)
    assert(!/Application error|Unhandled Runtime Error|not found/i.test(await page.locator('main').innerText()),path)
    assert.deepEqual(errors,[],path)
  }
  assert.equal(writes.length,1,'Navigation must not create or change business data')
  await page.setViewportSize({width:390,height:740})
  await page.goto(`${origin}/dashboard/delegates/${delegate.id}`)
  await page.getByRole('button',{name:'Edit delegate',exact:true}).waitFor()
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  await fs.mkdir('tmp/browser',{recursive:true})
  await page.screenshot({path:'tmp/browser/delegate-profile-mobile-synthetic.png',fullPage:true})
  await page.setViewportSize({width:390,height:500})
  await page.locator('header:visible button').last().click()
  const logout=page.getByRole('button',{name:'Log out',exact:true})
  await logout.waitFor({state:'visible'})
  const logoutBox=await logout.boundingBox()
  assert(logoutBox.y>=0&&logoutBox.y+logoutBox.height<=500,'Mobile logout must stay reachable')
  const navigation=page.locator('.fixed.inset-0 .overflow-y-auto')
  assert(await navigation.evaluate(node=>node.scrollHeight>node.clientHeight),'Short-screen navigation must scroll')
  await page.screenshot({path:'tmp/browser/mobile-menu-short-synthetic.png'})
  assert.deepEqual(errors,[])
  console.log('PASS: 14 daily dashboard/list/detail pages render with synthetic data; navigation performs no writes; mobile profile fits and short-screen menu scrolls with reachable logout')
  await page.goto(`${origin}/request-training/synthetic`)
  await page.getByRole('heading',{name:org.name,exact:true}).waitFor()
  await page.getByRole('button',{name:/Send|Submit/}).waitFor()
  assert.equal(writes.length,1)
  await page.goto(`${origin}/verify/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb`)
  await page.getByRole('heading',{name:'Certificate not found',exact:true}).waitFor()
  assert.deepEqual(errors,[])
  console.log('PASS: public enquiry form loads without submission; an unknown verification token shows a safe not-found state')
} finally { await context.close();await browser.close() }
