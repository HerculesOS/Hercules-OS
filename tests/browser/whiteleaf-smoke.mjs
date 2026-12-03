// Local-only browser tests. Every Supabase request is intercepted with synthetic data.
import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { migrationSevenFiles } from '../support/administrateFixtures.mjs'

const origin = process.env.WHITELEAF_TEST_URL || 'http://127.0.0.1:3108'
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Browser smoke tests require a local loopback application URL')
const browser = await chromium.launch({ channel: 'msedge', headless: true, chromiumSandbox: true })
const user = { id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email:'synthetic@example.test', aud:'authenticated', role:'authenticated' }
const org = { id:'11111111-1111-4111-8111-111111111111',name:'Synthetic Test Workspace',timezone:'Europe/London',date_format:'DD/MM/YYYY',automatic_emails_enabled:false,public_request_slug:'synthetic' }
const profile = { id:user.id,organisation_id:org.id }
const client = { id:'22222222-2222-4222-8222-222222222222',organisation_id:org.id,company:'Beyond Thousand Synthetic',name:'Synthetic Contact',email:'office@example.test',phone:'012345',address:'Synthetic Venue A' }
const course = {id:'77777777-7777-4777-8777-777777777777',organisation_id:org.id,name:'Synthetic Reserved Course',certificate_validity_years:1}
const booking = {id:'33333333-3333-4333-8333-333333333333',organisation_id:org.id,course_template_id:course.id,course_name:'Synthetic Reserved Course',course_delivery_type:'public',date:'2027-01-04',end_date:'2027-01-04',status:'scheduled',price:null}
const placeLinks = [{id:'44444444-4444-4444-8444-444444444444',organisation_id:org.id,booking_id:booking.id,delegate_id:null,client_id:client.id,source_registration_id:'SYNTHETIC-REG-1',unit_price:50,attendance_status:'not_marked',result_status:'not_assessed'}]
const people = []
const jwt = [Buffer.from('{}').toString('base64url'),Buffer.from(JSON.stringify({ sub:user.id,exp:Math.floor(Date.now()/1000)+3600,aud:'authenticated' })).toString('base64url'),'synthetic'].join('.')
const session = { access_token:jwt,refresh_token:'synthetic-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user }
const context = await browser.newContext()
const requests = []
const errors = []
try {
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin === origin) return route.continue()
    if (url.origin !== 'http://127.0.0.1:54321') return route.abort('blockedbyclient')
    requests.push(url)
    if (url.pathname === '/auth/v1/user') return route.fulfill({ json:user })
    if (url.pathname.startsWith('/auth/')) return route.fulfill({ json:session })
    let data = []
    if (url.pathname.endsWith('/profiles')) data = [profile]
    if (url.pathname.endsWith('/organisations')) data = [org]
    if (url.pathname.endsWith('/course_templates')) data = [course]
    if (url.pathname.endsWith('/clients') && url.searchParams.has('or')) data = [client]
    if (url.pathname.endsWith('/clients') && url.searchParams.has('id')) data = [client]
    if (url.pathname.endsWith('/bookings') && url.searchParams.get('id')===`eq.${booking.id}`) data = [booking]
    if (url.pathname.endsWith('/booking_delegates') && url.searchParams.get('booking_id')===`eq.${booking.id}`) data = placeLinks
    if (url.pathname.endsWith('/delegates')) data = people
    if (url.pathname.endsWith('/rpc/reserve_booking_places')) {
      const body=route.request().postDataJSON()
      assert.equal(body.p_booking_id,booking.id);assert.equal(body.p_count,3)
      const added=Array.from({length:3},(_,i)=>({id:`55555555-5555-4555-8555-55555555555${i}`,organisation_id:org.id,booking_id:booking.id,delegate_id:null,client_id:null,unit_price:null}))
      placeLinks.push(...added);data=added.map((place)=>place.id)
    }
    if (url.pathname.endsWith('/rpc/assign_booking_place')) {
      const body=route.request().postDataJSON()
      assert.equal(body.p_place_id,placeLinks[0].id);assert.equal(body.p_full_name,'Synthetic Named Learner')
      const person={id:'66666666-6666-4666-8666-666666666666',organisation_id:org.id,client_id:client.id,full_name:body.p_full_name,email:body.p_email,phone:body.p_phone}
      people.push(person);placeLinks[0].delegate_id=person.id;data=placeLinks[0]
    }
    if (url.pathname.endsWith('/rpc/whiteleaf_import_batch')) {
      const body = route.request().postDataJSON()
      data = body.p_rows.map((row) => ({ row:row.row,status:'created',sessions_created:row.data.sessions?.length || 0 }))
    }
    const single = (route.request().headers().accept || '').includes('vnd.pgrst.object')
    return route.fulfill({ status:200,headers:{ 'content-type':'application/json','content-range':`0-${Math.max(0,data.length-1)}/${data.length}` },body:JSON.stringify(single ? data[0] || null : data) })
  })
  const page = await context.newPage()
  page.on('pageerror',(error) => errors.push(error.message))
  await page.goto(`${origin}/dashboard/bookings`)
  await page.waitForURL('**/login')
  console.log('PASS: protected dashboard redirects without a session')
  await context.addInitScript((stored) => localStorage.setItem('sb-127-auth-token',JSON.stringify(stored)),session)
  await page.goto(`${origin}/dashboard/import`)
  await page.getByRole('button',{ name:'Administrate migration',exact:true }).click()
  await page.getByText('Destination: Synthetic Test Workspace',{ exact:true }).waitFor()
  await page.locator('input[type=file]').setInputFiles(Object.entries(migrationSevenFiles()).map(([name,content]) => ({ name:`synthetic-${name}.csv`,mimeType:'text/csv',buffer:Buffer.from(content) })))
  await page.getByRole('button',{ name:'Build preview',exact:true }).click()
  await page.getByText('Preview ready. No records have been saved.',{ exact:true }).waitFor()
  assert.equal(requests.filter((url) => url.pathname.endsWith('/rpc/whiteleaf_import_batch')).length,0)
  await page.getByLabel('I have checked the destination workspace and reviewed the preview.').check()
  page.once('dialog',(dialog) => dialog.accept())
  await page.getByRole('button',{ name:'Confirm import',exact:true }).click()
  await page.getByRole('heading',{ name:'Results',exact:true }).waitFor()
  await page.getByRole('button',{ name:'Individual CSV imports',exact:true }).waitFor({ state:'visible' })
  await page.waitForFunction(() => !document.querySelector('nav[aria-label="Import workflow"] button')?.disabled)
  console.log('PASS: seven synthetic CSVs preview without writes, then import through confirmed dependency batches')
  await page.goto(`${origin}/dashboard/bookings`)
  const picker = page.getByRole('combobox',{ name:'Search clients...' }).first()
  await picker.fill('Beyond Thousand')
  await page.getByRole('option',{ name:/Beyond Thousand Synthetic/ }).click()
  await page.getByPlaceholder('Location').waitFor()
  assert.equal(await page.getByPlaceholder('Location').first().inputValue(),'Synthetic Venue A')
  const clientQuery = requests.findLast((url) => url.pathname.endsWith('/clients') && url.searchParams.get('or')?.includes('Beyond Thousand'))
  assert.ok(clientQuery); assert.equal(clientQuery.searchParams.get('limit'),'20'); assert.equal(clientQuery.searchParams.get('organisation_id'),`eq.${org.id}`)
  await page.getByRole('button',{ name:'Clear selected client',exact:true }).first().click()
  assert.equal(await page.getByPlaceholder('Location').first().inputValue(),'')
  await picker.fill('Beyond')
  await page.getByRole('option',{ name:/Beyond Thousand Synthetic/ }).waitFor()
  await page.getByRole('heading',{ name:'Bookings',exact:true }).click()
  await page.getByRole('listbox').waitFor({ state:'hidden' })
  await picker.click()
  await page.getByRole('listbox').waitFor({ state:'visible' })
  console.log('PASS: organisation-scoped on-demand client search, selection, location clearing and click-away/reopen')
  await page.setViewportSize({ width:390,height:844 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true)
  await fs.mkdir('tmp/browser',{ recursive:true })
  await page.screenshot({ path:'tmp/browser/bookings-mobile-synthetic.png',fullPage:true })
  assert.deepEqual(errors,[])
  console.log('PASS: mobile booking view has no horizontal overflow or page errors')
  await page.setViewportSize({width:1280,height:900})
  await page.goto(`${origin}/dashboard/bookings/${booking.id}`)
  await page.getByText('1 places · 1 awaiting details',{exact:true}).waitFor()
  const issueInput=page.locator('div').filter({has:page.locator('label').getByText('Issue date',{exact:true})}).locator('input[type=date]').first()
  const expiryInput=page.locator('label').getByText('Expiry date',{exact:true}).locator('..').locator('input[type=date]')
  await issueInput.fill('2028-02-29')
  assert.equal(await expiryInput.inputValue(),'2029-02-28')
  await expiryInput.fill('2030-06-01')
  await issueInput.fill('2028-03-01')
  assert.equal(await expiryInput.inputValue(),'2030-06-01')
  console.log('PASS: stable course validity, leap-day expiry and explicit expiry override preservation')
  await page.getByText('Reserve unnamed places',{exact:true}).click()
  await page.getByLabel('Number of places',{exact:true}).fill('3')
  await page.getByRole('button',{name:'Add reserved places',exact:true}).click()
  await page.getByText('4 places · 4 awaiting details',{exact:true}).waitFor()
  assert.equal(people.length,0)
  await page.getByText('Assign delegate details',{exact:true}).first().click()
  await page.getByLabel('New delegate',{exact:true}).first().check()
  await page.getByPlaceholder('Actual delegate name').first().fill('Synthetic Named Learner')
  await page.getByRole('button',{name:'Name this place',exact:true}).first().click()
  await page.getByText('4 places · 3 awaiting details',{exact:true}).waitFor()
  assert.equal(people.length,1);assert.equal(placeLinks[0].source_registration_id,'SYNTHETIC-REG-1');assert.equal(placeLinks[0].unit_price,50)
  await page.getByRole('link',{name:'Synthetic Named Learner',exact:true}).waitFor()
  await page.setViewportSize({width:390,height:844})
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  await page.screenshot({path:'tmp/browser/reserved-places-mobile-synthetic.png',fullPage:true})
  assert.deepEqual(errors,[])
  console.log('PASS: unnamed places counted without dummy contacts; naming preserves place identity/price/history and mobile layout')
} catch (error) {
  console.error('Synthetic browser diagnostics:', JSON.stringify({ errors, requests:requests.map((url) => url.pathname) }))
  const page = context.pages()[0]
  if (page) console.error((await page.locator('body').innerText({ timeout:1000 }).catch(() => 'Body unavailable')).slice(0,1600))
  throw error
} finally { await context.close(); await browser.close() }
