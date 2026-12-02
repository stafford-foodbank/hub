// Renders each page with a fake Supabase so the layout can be checked without a real database.
// node tests/ui/preview.mjs  → screenshots in tests/ui/shots/
import { createRequire } from 'module';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
import fs from 'fs'; import path from 'path';
const root = path.resolve('docs'); const out = path.resolve('tests/ui/shots'); fs.mkdirSync(out, { recursive: true });

const STUB = `export function createClient(){ const M = window.__MOCK || {rpc:{},tables:{}};
  const q = t => { const c = { _s:false, select(){return c}, eq(){return c}, order(){return c}, limit(){return c}, gte(){return c}, lte(){return c},
    single(){c._s=true;return c}, update(){return c}, insert(){return c}, delete(){return c},
    then(r,j){ let d = M.tables[t] || []; if (c._s) d = d[0]; return Promise.resolve({data:d,error:null}).then(r,j); } }; return c; };
  return { auth:{ getSession: async()=>({data:{session:M.session||null}}), getUser: async()=>({data:{user:M.session?.user}}), onAuthStateChange(){},
    signOut: async()=>({}), signInWithPassword: async()=>({data:{},error:null}), signUp: async()=>({data:{},error:null}) },
    rpc: async(n,a)=>({data: typeof M.rpc[n]==='function' ? M.rpc[n](a) : M.rpc[n], error:null}), from: q }; }`;
const CONFIG = `export const SUPABASE_URL='https://demo.supabase.co'; export const SUPABASE_ANON_KEY='demo'; export const SITE_URL='https://example.org';`;

const today = new Date(); const iso = d => new Date(d.getTime() - d.getTimezoneOffset()*6e4).toISOString().slice(0,10);
const days = n => { const d = new Date(today); d.setDate(d.getDate()+n); return iso(d); };
const roles = [{id:1,name:'Foodbank team',start:'10:00',end:'16:00',min:5,max:7},{id:2,name:'Community Hub',start:'09:30',end:'16:00',min:2,max:4},{id:4,name:'Barber',start:'11:00',end:'14:00',min:1,max:2}];
const names = ['Amira','Tom','Priya','John','Fatima','Grace','Ali'];
const rota = []; for (let i=0;i<14;i++){ const d=days(i); const dow=new Date(d+'T12:00').getDay(); if(dow===0) continue;
  roles.forEach((r,k)=>{ if(r.id===4 && dow!==6) return; const c=[3,6,7,2,5,1,4][(i+k)%7] % (r.max+1); rota.push({date:d,role_id:r.id,role:r.name,start:r.start,end:r.end,min:r.min,max:r.max,count:c,mine:(i===2&&k===0)?55:null,names:names.slice(0,c)}); }); }
const person = {id:'u1',full_name:'Hassan Mohammed',email:'hassan@example.org',phone:'07700 900123',status:'approved',is_admin:true,person_type:'staff',application_completed_at:'2026-12-01',induction_completed_at:null,dob:'1995-03-02',address:'1 High St',postcode:'ST16 2BQ',dbs_status:'have',data_consent:true,photo_consent:true,created_at:'2026-11-30T10:00:00Z',approved_at:'2026-11-30T12:00:00Z'};
const MOCK = { session:{user:{id:'u1',email:'hassan@example.org'}}, tables:{}, rpc:{
  is_admin:true,
  my_state:{signed_in:true,registered:true,person,roles:[{id:1,name:'Foodbank team',status:'approved'},{id:4,name:'Barber',status:'requested'}],induction:{required:5,passed:3},can_book:false,today:{date:iso(today),attendance:null},month_hours:12.5},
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
  foodbank_requests:[
    {id:3,ref:'SFB-261202-0041',created_at:'2026-12-02T10:14:00Z',full_name:'Jane Smith',postcode:'ST16 2AB',phone:'07700900123',household:4,allergies:true,limit_alert:false,stage:'Visit 2 – offer organiser support',status:'new',submitted_by:'self'},
    {id:2,ref:'SFB-261202-0040',created_at:'2026-12-02T09:02:00Z',full_name:'Mark Evans',postcode:'ST17 4AW',phone:'07700900555',household:1,allergies:false,limit_alert:true,stage:'LIMIT reached: visit 6 of 6',status:'new',submitted_by:'referrer',referrer_org:'Citizens Advice'},
    {id:1,ref:'SFB-261201-0039',created_at:'2026-12-01T15:40:00Z',full_name:'Olena Kovalenko',postcode:'ST16 3DD',phone:'07700900999',household:3,allergies:false,limit_alert:false,stage:'Visit 1 – emergency hamper',status:'new',submitted_by:'referrer',referrer_org:'Refugee Action'}],
  settings:[{hub_lat:52.8061,hub_lng:-2.1173,checkin_radius_m:150,door_code_mode:'auto',door_code_manual:null,site_url:'https://staffordshirecommunityhub.org',foodbank_max_visits:6,foodbank_window_months:6,admin_emails:['staffordshirecommunityhub@gmail.com']}],
  roles:[{id:1,name:'Foodbank team',days:[1,2,3,4,5,6],start_time:'10:00:00',end_time:'16:00:00',min_per_day:5,max_per_day:7,bookable:true,active:true},
    {id:2,name:'Community Hub',days:[2,3,4,5],start_time:'09:30:00',end_time:'16:00:00',min_per_day:2,max_per_day:4,bookable:true,active:true},
    {id:4,name:'Barber',days:[6],start_time:'11:00:00',end_time:'14:00:00',min_per_day:1,max_per_day:2,bookable:true,active:true},
    {id:7,name:'Manager',days:[1,2,3,4,5,6],start_time:'09:30:00',end_time:'16:00:00',min_per_day:0,max_per_day:3,bookable:false,active:true}],
  induction_modules:[{id:1,title:'Welcome to Staffordshire Community Hub',questions:[{}, {}],role_id:null,active:true},{id:5,title:'Food hygiene',questions:[{}],role_id:1,active:true}],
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
    if (u.startsWith('http://local/')) { const f = path.join(root, decodeURIComponent(new URL(u).pathname)); const ff = fs.existsSync(f) && fs.statSync(f).isDirectory() ? path.join(f, 'index.html') : f;
      if (fs.existsSync(ff)) return r.fulfill({ path: ff, contentType: ff.endsWith('.js') ? 'text/javascript' : undefined }); return r.fulfill({ status: 404, body: '' }); }
    return r.abort();
  });
  await p.addInitScript(m => { window.__MOCK = m; }, MOCK);
  await p.goto('http://local' + url); await p.waitForTimeout(700);
  if (before) { await before(p); await p.waitForTimeout(500); }
  const wide = await p.evaluate(() => { const W = document.documentElement.clientWidth; return [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > W + 1 && getComputedStyle(e).position !== 'fixed' && !e.closest('.tabs,.tablewrap')).slice(0, 4).map(e => e.tagName + '.' + e.className + ' ' + Math.round(e.getBoundingClientRect().right)); });
  if (wide.length) errors.push(file + ' overflow: ' + wide.join(' | '));
  await p.screenshot({ path: path.join(out, file), fullPage: full });
  await ctx.close();
}
await shot(null, '/foodbank/', 'foodbank-phone.png', { mock: false, before: async p => { await p.check('input[value=referrer]'); } });
await shot(null, '/foodbank/', 'foodbank-desktop.png', { w: 1280, h: 900, full: false, mock: false });
await shot(null, '/volunteer/', 'vol-home-phone.png');
await shot(null, '/volunteer/', 'vol-rota-phone.png', { before: async p => { await p.click('[data-tab=rota]'); } });
await shot(null, '/volunteer/', 'vol-induction-phone.png', { before: async p => { await p.click('[data-tab=induction]'); } });
await shot(null, '/volunteer/', 'vol-details-phone.png', { before: async p => { await p.click('[data-tab=details]'); } });
await shot(null, '/admin/', 'admin-overview.png', { w: 1280, h: 900 });
await shot(null, '/admin/#approvals', 'admin-approvals.png', { w: 1280, h: 900 });
await shot(null, '/admin/#foodbank', 'admin-foodbank.png', { w: 1280, h: 900 });
await shot(null, '/admin/#settings', 'admin-settings.png', { w: 1280, h: 900 });
await shot(null, '/admin/', 'admin-overview-phone.png');
await shot(null, '/', 'site-phone.png', { full: false, mock: false });
await browser.close();
console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'No page errors');
