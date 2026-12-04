// Renders each page with a fake Supabase so the layout can be checked without a real database.
// node tests/ui/preview.mjs  → screenshots in tests/ui/shots/
import { createRequire } from 'module';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
import fs from 'fs'; import path from 'path';
const root = path.resolve('docs'); const out = path.resolve('tests/ui/shots'); fs.mkdirSync(out, { recursive: true });

const STUB = `export function createClient(){ const M = window.__MOCK || {rpc:{},tables:{}};
  const q = t => { const c = { _s:false, select(){return c}, eq(){return c}, order(){return c}, limit(){return c}, gte(){return c}, lte(){return c},
    single(){c._s=true;return c}, maybeSingle(){c._s=true;return c}, or(){return c}, in(){return c}, update(){return c}, insert(){return c}, delete(){return c},
    then(r,j){ let d = M.tables[t] || []; if (c._s) d = d[0]; return Promise.resolve({data:d,error:null}).then(r,j); } }; return c; };
  return { auth:{ getSession: async()=>({data:{session:M.session||null}}), getUser: async()=>({data:{user:M.session?.user}}), onAuthStateChange(){},
    signOut: async()=>({}), signInWithPassword: async()=>({data:{},error:null}), signUp: async()=>({data:{},error:null}) },
    rpc: async(n,a)=>({data: typeof M.rpc[n]==='function' ? M.rpc[n](a) : M.rpc[n], error:null}), from: q,
    storage: { from: () => ({ upload: async()=>({data:{},error:null}), remove: async()=>({data:[],error:null}), createSignedUrls: async ps=>({data:ps.map((x,i)=>({signedUrl:'data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%22120%22 height=%22120%22><rect width=%22120%22 height=%22120%22 fill=%22'+['%23e9c46a','%2384a59d','%23f4a261'][i%3]+'%22/></svg>'})),error:null}), getPublicUrl: p => ({data:{publicUrl:'data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2240%22 height=%2240%22><rect width=%2240%22 height=%2240%22 fill=%22%23c9ded9%22/></svg>'}}), createSignedUrl: async()=>({data:{signedUrl:'#'},error:null}) }) },
    functions: { invoke: async()=>({data:{added:0},error:null}) } }; }`;
const CONFIG = `export const SUPABASE_URL='https://demo.supabase.co'; export const SUPABASE_ANON_KEY='demo'; export const SITE_URL='https://example.org';`;

const today = new Date(); const iso = d => new Date(d.getTime() - d.getTimezoneOffset()*6e4).toISOString().slice(0,10);
const days = n => { const d = new Date(today); d.setDate(d.getDate()+n); return iso(d); };
const roles = [{id:1,name:'Foodbank team',start:'10:00',end:'16:00',min:5,max:7},{id:2,name:'Community Hub',start:'09:30',end:'16:00',min:2,max:4},{id:4,name:'Barber',start:'11:00',end:'14:00',min:1,max:2}];
const names = ['Amira','Tom','Priya','John','Fatima','Grace','Ali'];
const rota = []; for (let i=0;i<14;i++){ const d=days(i); const dow=new Date(d+'T12:00').getDay(); if(dow===0) continue;
  roles.forEach((r,k)=>{ if(r.id===4 && dow!==6) return; const c=[3,6,7,2,5,1,4][(i+k)%7] % (r.max+1); rota.push({date:d,role_id:r.id,role:r.name,start:r.start,end:r.end,min:r.min,max:r.max,count:c,mine:(i===2&&k===0)?55:null,names:names.slice(0,c)}); }); }
const person = {id:'u1',full_name:'Hassan Mohammed',email:'hassan@example.org',phone:'07700 900123',status:'approved',is_admin:true,person_type:'staff',application_completed_at:'2026-12-01',induction_completed_at:null,dob:'1995-03-02',address:'1 High St',postcode:'ST16 2BQ',dbs_status:'have',data_consent:true,photo_consent:true,created_at:'2026-11-30T10:00:00Z',approved_at:'2026-11-30T12:00:00Z'};
const MOCK = { session:{user:{id:'u1',email:'hassan@example.org'}}, tables:{}, rpc:{
  admin_drivers:[{id:'d1',name:'Tom Brown'},{id:'d2',name:'Grace Hill'}],
  driver_offers:{ mine:[{id:7,ref:'GIVE-261204-7',donor:'Corner Bakery',contact:'Sam Baker',phone:'07700900111',address:'12 Greengate Street, Stafford',postcode:'ST16 2HS',
      description:'About 20 loaves and a tray of cakes from today',categories:['bakery'],quantity:'3 crates',use_by:null,photos:['a','b'],notes:'Use the back door on Mill Street',date:days(0),from:'16:00',to:'18:00'}],
    open:[{id:8,ref:'GIVE-261204-8',donor:'A local resident',area:'ST17',description:'Two bags of winter coats (adult) and 3 blankets',categories:['clothes','bedding'],quantity:'2 bags',use_by:null,photos:['c'],date:days(1),from:'10:00',to:'12:00'},
      {id:9,ref:'GIVE-261204-9',donor:'Green Grocer',area:'ST16',description:'Crate of apples and carrots',categories:['fresh'],quantity:'1 crate',use_by:null,photos:[],date:days(1),from:'14:00',to:'15:30'}]},
  public_impact:{enabled:true,year:2026,since:2019,volunteers:34,this_year:{people_fed:1840,parcels:612,volunteer_hours:4210,kg_saved:2350,donations:48},
    all_time:{people_fed:14200,parcels:4890,volunteer_hours:31800,kg_saved:9100,donations:48}},
  admin_impact_live:[{year:2026,people_fed:310,parcels:104,volunteer_hours:286,kg_saved:150,donations:12}],
  is_admin:true, admin_retention_review:[{id:'u9',name:'Daniel Old',status:'inactive',last_seen:'2024-05-10'}],
  my_state:{signed_in:true,registered:true,person:{...person,induction_completed_at:'2026-12-02'},roles:[{id:1,name:'Foodbank team',status:'approved'},{id:8,name:'Collections driver',status:'approved'},{id:4,name:'Barber',status:'requested'}],induction:{required:3,passed:3},can_book:true,today:{date:iso(today),attendance:{check_in:new Date(today.getTime()-3600e3).toISOString(),check_out:null}},month_hours:12.5},
  my_today:{date:iso(today),roles:['Foodbank team'],team_today:['Amira','Tom','Priya'],
    tasks:[{id:1,title:'Phone the bakery about Friday\'s bread',details:'Ask if they can drop off before 10am.',priority:'high',for:'you',done:false},
      {id:2,title:'Sort the Tesco delivery',details:null,priority:'normal',for:'everyone',done:false,overdue:true},
      {id:3,title:'Put up the Christmas collection poster',for:'Foodbank team',done:true,done_by:'Amira'}],
    routines:[{id:1,title:'Check and record fridge and freezer temperatures',details:'Tell a manager if a fridge is above 5°C.',for:'Foodbank team',done:true,done_by:'Tom'},
      {id:2,title:'Check use-by dates and rotate stock',for:'Foodbank team',done:false}]},
  certificate_prefill:{name:'Amira Khan',from:'2025-03-01',hours:142.5,shifts:48,roles:'Foodbank team, Community Hub',induction_done:true,signed_off:true,training:['Food Hygiene Level 2']},
  admin_todo:[{kind:'approve',text:'Approve or reject Sarah Jones',link:'approvals'},{kind:'foodbank',text:'Foodbank request SFB-261202-0041 (ALLERGY)',link:'foodbank'},
    {kind:'shift',text:'Foodbank team on Thu 04 Dec needs 3 more',link:'rota'},{kind:'cert',text:'Check Food Hygiene Level 2 certificate from Tom Brown',link:'certificates'},
    {kind:'news',text:'Approve news: Christmas collection',link:'content'},{kind:'ai',text:'Review AI-suggested task: Plan Christmas hamper packing day',link:'tasks'}],
  get_rota: rota,
  get_induction:[{id:1,title:'Welcome to Staffordshire Community Hub',body:'Thank you for volunteering with us.\\n\\nEvery visitor is treated with dignity.',questions:[{q:'What should you do if you cannot make a shift?',options:['Just not turn up','Cancel it as early as possible','Send a friend']}],passed:true},
    {id:2,title:'Health and safety',body:'Lift with your legs.',questions:[{q:'Fire exits should be…',options:['Kept clear','Used for boxes']}],passed:true},
    {id:3,title:'Safeguarding',body:'Tell the safeguarding lead.',questions:[{q:'A visitor tells you something worrying…',options:['Keep it secret','Tell the lead the same day']}],passed:true},
    {id:4,title:'Confidentiality and data protection',body:'Everything is confidential.',questions:[{q:'Photos?',options:['Yes','No']}],passed:false},
    {id:5,title:'Food hygiene',body:'Wash your hands.',questions:[{q:'Past use-by?',options:['Give out','Never give out']}],passed:false}],
  admin_overview:{door_code:'4821',pending_people:2,pending_roles:1,active_people:34,new_requests:3,requests_this_month:41,people_fed_this_month:118,hours_this_month:286.5,
    here_today:[{name:'Amira Khan',in:'09:41',out:null},{name:'Tom Brown',in:'09:55',out:null},{name:'Priya Patel',in:'10:02',out:'13:10'}]}
}};
MOCK.tables = {
  people:[ {...person, person_roles:[{role_id:1,status:'approved',roles:{name:'Foodbank team'}}]},
    {id:'u2',full_name:'Sarah Jones',email:'sarah@example.org',phone:'07700 900456',status:'pending',is_admin:false,person_type:'volunteer',created_at:'2026-12-02T09:12:00Z',person_roles:[{role_id:1,status:'requested',roles:{name:'Foodbank team'}},{role_id:5,status:'requested',roles:{name:'IT'}}]},
    {id:'u3',full_name:'Daniel Okafor',email:'dan@example.org',phone:'07700 900789',status:'pending',is_admin:false,person_type:'volunteer',created_at:'2026-12-02T11:40:00Z',person_roles:[{role_id:4,status:'requested',roles:{name:'Barber'}}]}],
  person_roles:[{person_id:'u4',role_id:3,status:'requested',people:{full_name:'Grace Hill',status:'approved'},roles:{name:'Workshop'}}],
  impact_years:[{year:2026,kind:'manual',people_fed:1530,parcels:508,volunteer_hours:3924,kg_saved:2200,donations:36},{year:2019,kind:'manual',people_fed:1200,parcels:400,volunteer_hours:3000,kg_saved:0,donations:0}],
  surplus_offers:[
    {id:9,ref:'GIVE-261204-9',created_at:'2026-12-04T15:10:00Z',donor_type:'individual',business_name:null,contact_name:'Helen Carter',phone:'07700900333',email:'helen@example.org',address:'5 Rowley Avenue, Stafford',postcode:'ST17 9AA',
      description:'Two bags of winter coats (adult sizes), 3 blankets and a sleeping bag – all washed',categories:['clothes','bedding'],quantity:'2 bags',use_by:null,photos:['a','b','c'],handover:'collect',collect_date:days(1),collect_from:'10:00:00',collect_to:'12:00:00',notes:'Ring the bell twice',status:'pending'},
    {id:8,ref:'GIVE-261204-8',created_at:'2026-12-04T11:02:00Z',donor_type:'business',business_name:'Corner Bakery',contact_name:'Sam Baker',phone:'07700900111',address:'12 Greengate Street, Stafford',postcode:'ST16 2HS',
      description:'About 20 loaves and a tray of cakes from today',categories:['bakery'],quantity:'3 crates',use_by:null,photos:['a'],handover:'collect',collect_date:days(0),collect_from:'16:00:00',collect_to:'18:00:00',status:'claimed',driver_id:'d1',driver:{full_name:'Tom Brown'}},
    {id:7,ref:'GIVE-261203-7',created_at:'2026-12-03T09:40:00Z',donor_type:'individual',business_name:null,contact_name:'Raj Patel',phone:'07700900444',postcode:null,
      description:'Toiletries: shampoo, toothpaste, soap (new, sealed)',categories:['toiletries'],quantity:'1 box',photos:[],handover:'dropoff',status:'collected',collected_at:'2026-12-03T14:00:00Z',collected_kg:4}],
  foodbank_requests:[
    {id:3,ref:'SFB-261202-0041',created_at:'2026-12-02T10:14:00Z',full_name:'Jane Smith',postcode:'ST16 2AB',phone:'07700900123',household:4,allergies:true,limit_alert:false,stage:'Visit 2 – offer organiser support',status:'new',submitted_by:'self'},
    {id:2,ref:'SFB-261202-0040',created_at:'2026-12-02T09:02:00Z',full_name:'Mark Evans',postcode:'ST17 4AW',phone:'07700900555',household:1,allergies:false,limit_alert:true,stage:'LIMIT reached: visit 6 of 6',status:'new',submitted_by:'referrer',referrer_org:'Citizens Advice'},
    {id:1,ref:'SFB-261201-0039',created_at:'2026-12-01T15:40:00Z',full_name:'Olena Kovalenko',postcode:'ST16 3DD',phone:'07700900999',household:3,allergies:false,limit_alert:false,stage:'Visit 1 – emergency hamper',status:'new',submitted_by:'referrer',referrer_org:'Refugee Action'}],
  settings:[{hub_lat:52.8061,hub_lng:-2.1173,checkin_radius_m:150,door_code_mode:'auto',door_code_manual:null,site_url:'https://staffordshirecommunityhub.org',foodbank_max_visits:6,foodbank_window_months:6,admin_emails:['manager@staffordshirecommunityhub.org'],foodbank_email:'staffordfoodbank@staffordshirecommunityhub.org',welcome:{enabled:true,kicker:'New to Stafford?',title:'Refugees and people seeking asylum are welcome here',lead:'Whatever your situation, you can come to us.',tiles:[{title:'Emergency food',text:'Free and confidential.'},{title:'Good food at low prices',text:'Our Community Social Supermarket.'},{title:'Help to move forward',text:'Our organisers can sit down with you.'}],note:'A support worker or charity can also fill in the form for you.',languages:[{label:'العربية · Arabic',text:'أهلاً بكم في ستافورد.'}]}}],
  roles:[{id:1,name:'Foodbank team',days:[1,2,3,4,5,6],start_time:'10:00:00',end_time:'16:00:00',min_per_day:5,max_per_day:7,bookable:true,active:true},
    {id:2,name:'Community Hub',days:[2,3,4,5],start_time:'09:30:00',end_time:'16:00:00',min_per_day:2,max_per_day:4,bookable:true,active:true},
    {id:4,name:'Barber',days:[6],start_time:'11:00:00',end_time:'14:00:00',min_per_day:1,max_per_day:2,bookable:true,active:true},
    {id:7,name:'Manager',days:[1,2,3,4,5,6],start_time:'09:30:00',end_time:'16:00:00',min_per_day:0,max_per_day:3,bookable:false,active:true}],
  induction_modules:[{id:1,title:'Code of Conduct',questions:[{}, {}],role_id:null,active:true},{id:5,title:'Essentials of Food Hygiene',questions:[{}],role_id:null,active:true}],
  tasks:[{id:1,title:'Plan Christmas hamper packing day',details:'Pick a date and ask for 8 volunteers.',status:'suggested',source:'ai',priority:'normal',due_date:days(2)},
    {id:2,title:'Phone the bakery about Friday\'s bread',status:'open',source:'admin',priority:'high',due_date:days(0),assignee:{full_name:'Hassan Mohammed'}},
    {id:3,title:'Sort the Tesco delivery',status:'open',source:'admin',priority:'normal',due_date:days(-1)},
    {id:4,title:'Put up the Christmas poster',status:'done',source:'admin',priority:'normal',due_date:days(-1),role:{name:'Foodbank team'},doer:{full_name:'Amira Khan'},done_note:'In the window'}],
  routine_tasks:[{id:1,title:'Check and record fridge and freezer temperatures',details:'Tell a manager if above 5°C.',role_id:1,days:[1,2,3,4,5,6],active:true},{id:2,title:'Open up: lights on, signs out, door code on the board',role_id:2,days:[2,3,4,5],active:true}],
  certificates:[{id:1,cert_type:'Food Hygiene Level 2',issuer:'Highfield',issued_on:'2025-01-10',expires_on:days(20),status:'verified',file_path:'u1/a.pdf',person:{full_name:'Tom Brown'}},
    {id:2,cert_type:'Emergency First Aid at Work',issuer:'St John Ambulance',issued_on:'2026-11-01',expires_on:'2029-11-01',status:'pending',file_path:'u1/b.pdf',person:{full_name:'Amira Khan'}}],
  news:[{id:1,title:'Christmas collection starts Monday',body:'We are collecting tins, toiletries and treats for Christmas hampers. Drop them at 18 Gaolgate Street, Tuesday to Friday.',status:'pending',created_at:'2026-12-02T18:00:00Z',author:{full_name:'Amira Khan'}}],
  team_profiles:[{person_id:'u2',display_name:'Amira',job_title:'Foodbank volunteer',bio:'I joined in 2024 and love meeting everyone on Tuesdays.',status:'pending',show_on_site:true,consent_signature:'Amira Khan',photo_path:'u2/a.jpg',person:{full_name:'Amira Khan',status:'approved'}}],
  volunteer_certificates:[{id:1,cert_no:'SCH-2026-0001',issued_at:'2026-12-03T09:00:00Z',verify_code:'a1b2c3d4e5f6',revoked:false}],
  induction_progress:[{passed_at:'2026-12-02T20:00:00Z',signature:'Hassan Mohammed',induction_modules:{title:'Code of Conduct'}}],
};

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const errors = [];
async function shot(page, url, file, { w = 390, h = 844, full = true, mock = true, before } = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(file + ': ' + e.message));
  p.on('console', m => { if (m.type() === 'error' && !/fonts\.g|net::ERR/.test(m.text())) errors.push(file + ' console: ' + m.text()); });
  await p.route('**/*', r => {
    const u = r.request().url();
    if (u.includes('supabase-js')) return r.fulfill({ contentType: 'text/javascript', body: STUB });
    if (mock && u.endsWith('/assets/js/config.js')) return r.fulfill({ contentType: 'text/javascript', body: CONFIG });
    if (u.includes('/rest/v1/rpc/')) { const n = u.split('/rpc/')[1].split('?')[0]; return r.fulfill({ contentType: 'application/json', body: JSON.stringify(MOCK.rpc[n] ?? []) }); }
    if (u.startsWith('http://local/')) { const f = path.join(root, decodeURIComponent(new URL(u).pathname)); const ff = fs.existsSync(f) && fs.statSync(f).isDirectory() ? path.join(f, 'index.html') : f;
      if (fs.existsSync(ff)) return r.fulfill({ path: ff, contentType: ff.endsWith('.js') ? 'text/javascript' : undefined }); return r.fulfill({ status: 404, body: '' }); }
    return r.abort();
  });
  await p.addInitScript(m => { window.__MOCK = m; window.__CERT = { cert_no:'SCH-2026-0001', name:'Amira Khan', from:'2025-03-01', to:null, hours:142.5, roles:'Foodbank team',
    skills:['Reliable and punctual','Works well in a team','Food hygiene and safe food handling','Customer service'],
    statement:'Amira has been a reliable and valued member of our Foodbank team since March 2025. She is always kind and respectful with visitors, follows food hygiene rules carefully and is happy to help new volunteers settle in.',
    signatory:'Eileen Jordan', signatory_title:'Hub Manager', issued:'2026-12-03T09:00:00Z', revoked:false }; }, MOCK);
  await p.goto('http://local' + url); await p.waitForTimeout(700);
  if (before) { await before(p); await p.waitForTimeout(500); }
  const wide = await p.evaluate(() => { const W = document.documentElement.clientWidth; return [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > W + 1 && getComputedStyle(e).position !== 'fixed' && !e.closest('.tabs,.tablewrap')).slice(0, 4).map(e => e.tagName + '.' + e.className + ' ' + Math.round(e.getBoundingClientRect().right)); });
  if (wide.length) errors.push(file + ' overflow: ' + wide.join(' | '));
  await p.screenshot({ path: path.join(out, file), fullPage: full });
  await ctx.close();
}
await shot(null, '/give/', 'give-phone.png', { w: 390, h: 844, full: true, before: async p => {
  await p.click('text=A shop, café or business'); await p.click('text=Bread and bakery'); await p.click('text=Clothes and shoes');
  await p.click('text=Please collect it'); } });
await shot(null, '/give/', 'give-errors.png', { w: 390, h: 844, before: async p => { await p.click('#send'); await p.waitForTimeout(600); } });
await shot(null, '/', 'home-donate.png', { w: 1280, h: 800, full: false, before: async p => { await p.evaluate(() => document.getElementById('donate').scrollIntoView()); await p.waitForTimeout(400); } });
await shot(null, '/admin/#offers', 'admin-offers.png', { w: 1280, h: 900, full: false, before: async p => { await p.waitForTimeout(500); } });
await shot(null, '/admin/#offers', 'admin-offer-drawer.png', { w: 1280, h: 1100, full: false, before: async p => { await p.waitForTimeout(500); await p.click('[data-oid]'); await p.waitForTimeout(600); } });
await shot(null, '/volunteer/', 'vol-collections.png', { w: 390, h: 844, before: async p => { await p.waitForTimeout(500); await p.click('[data-tab=collections]'); await p.waitForTimeout(700); } });
await shot(null, '/', 'home-impact.png', { w: 1280, h: 760, full: false, before: async p => { await p.waitForTimeout(600); await p.evaluate(() => document.getElementById('impact').scrollIntoView()); await p.waitForTimeout(300); } });
await shot(null, '/', 'home-impact-phone.png', { w: 390, h: 844, full: false, before: async p => { await p.waitForTimeout(600); await p.evaluate(() => document.getElementById('impact').scrollIntoView()); await p.waitForTimeout(300); } });
await shot(null, '/admin/#settings', 'admin-impact.png', { w: 1280, h: 900, full: false, before: async p => { await p.waitForTimeout(800); await p.evaluate(() => document.getElementById('impactCard').scrollIntoView()); await p.waitForTimeout(300); } });
await shot(null, '/foodbank/', 'foodbank-phone.png', { mock: false, before: async p => { await p.check('input[value=referrer]'); } });
await shot(null, '/foodbank/', 'foodbank-desktop.png', { w: 1280, h: 900, full: false, mock: false });
await shot(null, '/volunteer/', 'vol-home-phone.png');
await shot(null, '/volunteer/', 'vol-rota-phone.png', { before: async p => { await p.click('[data-tab=rota]'); } });
await shot(null, '/volunteer/', 'vol-certs-phone.png', { before: async p => { await p.click('[data-tab=certs]'); } });
await shot(null, '/volunteer/', 'vol-profile-phone.png', { before: async p => { await p.click('[data-tab=profile]'); } });
await shot(null, '/volunteer/', 'vol-news-phone.png', { before: async p => { await p.click('[data-tab=news]'); } });
await shot(null, '/admin/#tasks', 'admin-tasks.png', { w: 1280, h: 900 });
await shot(null, '/admin/#certificates', 'admin-certs.png', { w: 1280, h: 900 });
await shot(null, '/admin/#content', 'admin-content.png', { w: 1280, h: 900 });
await shot(null, '/admin/#people', 'admin-person.png', { w: 1280, h: 900, before: async p => { await p.click('[data-pid]'); } });
await shot(null, '/certificate/', 'certificate.png', { w: 1100, h: 860, full: false, mock: false });
await shot(null, '/certificate/', 'certificate-phone.png', { mock: false });
await shot(null, '/admin/#people', 'admin-issue.png', { w: 1280, h: 1400, before: async p => { await p.click('[data-pid]'); await p.waitForTimeout(600); await p.click('#d_issue'); } });
await shot(null, '/volunteer/', 'vol-induction-phone.png', { before: async p => { await p.click('[data-tab=induction]'); } });
const drawSig = async (p, sel) => { const c = p.locator(sel); await c.scrollIntoViewIfNeeded(); const b = await c.boundingBox();
  await p.mouse.move(b.x + 30, b.y + 100); await p.mouse.down(); for (let i = 0; i <= 30; i++) await p.mouse.move(b.x + 30 + i * 9, b.y + 95 - Math.sin(i / 2.5) * 30); await p.mouse.up(); };
await shot(null, '/volunteer/', 'vol-module-phone.png', { before: async p => { await p.click('[data-tab=induction]'); await p.waitForTimeout(400); await p.click('[data-mod]'); await p.waitForTimeout(400); await drawSig(p, '#modSig'); } });
await shot(null, '/volunteer/', 'vol-details-phone.png', { before: async p => { await p.click('[data-tab=details]'); await p.waitForTimeout(400); await drawSig(p, '#agSig'); } });
await shot(null, '/admin/', 'admin-overview.png', { w: 1280, h: 900 });
await shot(null, '/admin/#approvals', 'admin-approvals.png', { w: 1280, h: 900 });
await shot(null, '/admin/#foodbank', 'admin-foodbank.png', { w: 1280, h: 900 });
await shot(null, '/admin/#settings', 'admin-settings.png', { w: 1280, h: 900 });
await shot(null, '/admin/', 'admin-overview-phone.png');
await shot(null, '/', 'site-phone.png', { full: false, mock: false });
await shot(null, '/privacy/', 'privacy-phone.png', { mock: false });
await shot(null, '/privacy/', 'privacy-desktop.png', { w: 1280, h: 900, mock: false });
await browser.close();
console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'No page errors');
