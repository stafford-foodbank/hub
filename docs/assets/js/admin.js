// Admin dashboard for Eileen and the managers
import { sb, $, $$, esc, rpc, must, toast, say, busy, configured, fmtDate, fmtLong, fmtDateTime, fmtTime, isoDate, addDays, DAY, downloadCsv, locate, paras } from './lib.js';

const msg = $('#msg');
const TABS = [['overview', 'Overview'], ['approvals', 'Approvals'], ['people', 'People'], ['rota', 'Rota'], ['attendance', 'Attendance'], ['foodbank', 'Foodbank requests'], ['settings', 'Settings']];
let tab = (location.hash.slice(1) || 'overview'), counts = {}, me = null;
if (!configured) $('#notConnected').hidden = false;

/* ---------------- Sign in ---------------- */
$('#signin').addEventListener('submit', async e => {
  e.preventDefault();
  await busy(e.submitter, async () => {
    try { must(await sb.auth.signInWithPassword({ email: $('#email').value.trim(), password: $('#pw').value })); await start(); }
    catch (err) { say(msg, err.message === 'Invalid login credentials' ? 'Wrong email or password.' : err.message); }
  });
});
$('#signOut').addEventListener('click', async () => { await sb.auth.signOut(); location.reload(); });
addEventListener('hashchange', () => { const t = location.hash.slice(1); if (TABS.some(x => x[0] === t) && t !== tab) { tab = t; render(); } });

async function start() {
  if (!configured) { $('#signin').hidden = false; return; }
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { $('#signin').hidden = false; return; }
  const isAdmin = await rpc('is_admin').catch(() => false);
  if (!isAdmin) { $('#signin').hidden = false; return say(msg, 'This account is not an admin. Ask Eileen to give you admin access.'); }
  me = session.user;
  $('#signin').hidden = true; $('#app').hidden = false; $('#signOut').hidden = false; $('#who').textContent = me.email;
  render();
}

async function refreshCounts() {
  try { const o = await rpc('admin_overview'); counts = { approvals: o.pending_people + o.pending_roles, foodbank: o.new_requests }; return o; }
  catch { return null; }
}

function drawTabs() {
  $('#tabs').innerHTML = TABS.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}" aria-selected="${tab === k}">${l}${counts[k] ? `<span class="count">${counts[k]}</span>` : ''}</button>`).join('');
  $$('[data-tab]').forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; history.replaceState(null, '', '#' + tab); say(msg, ''); render(); }));
}

async function render() {
  const o = await refreshCounts();
  drawTabs();
  $('#view').innerHTML = '<div class="card muted">Loading…</div>';
  try {
    await ({ overview: () => viewOverview(o), approvals: viewApprovals, people: viewPeople, rota: viewRota, attendance: viewAttendance, foodbank: viewFoodbank, settings: viewSettings }[tab] || viewOverview)(o);
  } catch (err) { say(msg, err.message); $('#view').innerHTML = ''; }
}

/* ---------------- Drawer ---------------- */
function openDrawer(html) {
  $('#drawerRoot').innerHTML = `<div class="drawer-bg" id="dbg"></div><aside class="drawer" role="dialog" aria-modal="true">
    <div class="between no-print" style="margin-bottom:10px"><span></span><button class="btn ghost small" id="dclose">Close</button></div><div id="dbody">${html}</div></aside>`;
  $('#dbg').addEventListener('click', closeDrawer); $('#dclose').addEventListener('click', closeDrawer);
  addEventListener('keydown', escClose);
  return $('#dbody');
}
function closeDrawer() { $('#drawerRoot').innerHTML = ''; removeEventListener('keydown', escClose); }
function escClose(e) { if (e.key === 'Escape') closeDrawer(); }
const kv = rows => `<dl class="kv">${rows.filter(r => r[1] !== undefined).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v === null || v === '' ? '<span class="muted">—</span>' : v}</dd>`).join('')}</dl>`;
const yesno = v => v === true ? 'Yes' : v === false ? 'No' : '—';
const statusBadge = s => `<span class="badge ${({ pending: 'amber', approved: 'green', rejected: 'red', inactive: '', requested: 'amber', new: 'amber', in_progress: 'blue', done: 'green', cancelled: '' })[s] || ''}">${esc(s.replace('_', ' '))}</span>`;

/* ---------------- Overview ---------------- */
async function viewOverview(o) {
  o ||= await rpc('admin_overview');
  const today = isoDate(new Date());
  const week = await rpc('get_rota', { p_from: today, p_to: addDays(today, 6) });
  const short = week.filter(x => x.count < x.min);
  $('#view').innerHTML = `
    <div class="stats">
      <div class="stat dark"><span>Today's door code</span><b class="code" style="font-size:38px">${esc(o.door_code)}</b><span>Write it on the board by the door</span></div>
      <a class="stat" href="#approvals" style="text-decoration:none;color:inherit"><b>${o.pending_people + o.pending_roles}</b><span>Waiting for approval</span></a>
      <a class="stat" href="#foodbank" style="text-decoration:none;color:inherit"><b>${o.new_requests}</b><span>New foodbank requests</span></a>
      <div class="stat"><b>${o.people_fed_this_month}</b><span>People fed this month</span></div>
      <div class="stat"><b>${Number(o.hours_this_month).toFixed(0)}</b><span>Volunteer hours this month</span></div>
      <div class="stat"><b>${o.active_people}</b><span>Active volunteers & staff</span></div>
    </div>
    <div class="grid2" style="gap:14px">
      <div class="card"><h2>Here today</h2>${o.here_today.length ? `<div class="tablewrap"><table><thead><tr><th>Name</th><th>In</th><th>Out</th></tr></thead><tbody>
        ${o.here_today.map(h => `<tr><td>${esc(h.name)}</td><td>${esc(h.in)}</td><td>${esc(h.out || '–')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Nobody has checked in yet today.</p>'}</div>
      <div class="card"><h2>Shifts short this week</h2>${short.length ? short.map(x => `<div class="shift need"><div><div class="st"><b>${esc(fmtDate(x.date))}</b> · ${esc(x.role)}</div><div class="muted small">${x.count} booked, needs ${x.min - x.count} more</div></div><span class="badge red">Short</span></div>`).join('') : '<p class="muted">Every shift this week has enough people. 🎉</p>'}</div>
    </div>`;
}

/* ---------------- Approvals ---------------- */
async function viewApprovals() {
  const pending = must(await sb.from('people').select('id,full_name,email,phone,created_at,person_roles(role_id,status,roles(name))').eq('status', 'pending').order('created_at'));
  const extra = must(await sb.from('person_roles').select('person_id,role_id,status,people!inner(full_name,status),roles(name)').eq('status', 'requested').eq('people.status', 'approved'));
  $('#view').innerHTML = `
    <h2>New volunteers</h2>
    ${pending.length ? pending.map(p => `<div class="card" data-person="${p.id}">
      <div class="between"><div><h3>${esc(p.full_name)}</h3><div class="muted small">${esc(p.email)} · ${esc(p.phone)} · joined ${esc(fmtDateTime(p.created_at))}</div></div>
      <div class="row"><button class="btn danger small" data-reject="${p.id}">Reject</button><button class="btn primary small" data-approve="${p.id}">Approve</button></div></div>
      <span class="lab">Roles requested – untick any you don't want to approve</span>
      <div class="opts">${p.person_roles.map(r => `<label class="opt"><input type="checkbox" value="${r.role_id}" checked><span>${esc(r.roles.name)}</span></label>`).join('')}</div>
    </div>`).join('') : '<div class="card muted">Nobody is waiting for approval.</div>'}
    <h2 style="margin-top:22px">Extra roles asked for by current volunteers</h2>
    ${extra.length ? `<div class="tablewrap"><table class="stack"><thead><tr><th>Person</th><th>Role</th><th></th></tr></thead><tbody>
      ${extra.map(r => `<tr><td data-l="Person">${esc(r.people.full_name)}</td><td data-l="Role">${esc(r.roles.name)}</td>
        <td class="num"><button class="btn danger small" data-role="${r.person_id}|${r.role_id}|rejected">Reject</button> <button class="btn small" data-role="${r.person_id}|${r.role_id}|approved">Approve</button></td></tr>`).join('')}
      </tbody></table></div>` : '<div class="card muted">No extra role requests.</div>'}`;
  $$('[data-approve]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    const id = b.dataset.approve, card = b.closest('[data-person]');
    const yes = $$('input:checked', card).map(i => Number(i.value)), all = $$('input', card).map(i => Number(i.value));
    if (!yes.length) return toast('Tick at least one role, or press Reject.', true);
    try {
      for (const rid of all) must(await sb.from('person_roles').update({ status: yes.includes(rid) ? 'approved' : 'rejected' }).eq('person_id', id).eq('role_id', rid));
      must(await sb.from('people').update({ status: 'approved' }).eq('id', id));
      toast('Approved – they can now complete their details and induction.'); render();
    } catch (err) { toast(err.message, true); }
  }, '…')));
  $$('[data-reject]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    if (!confirmInline(b, 'Reject this person?')) return;
    try { must(await sb.from('people').update({ status: 'rejected' }).eq('id', b.dataset.reject)); toast('Rejected.'); render(); } catch (err) { toast(err.message, true); }
  }, '…')));
  $$('[data-role]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    const [pid, rid, st] = b.dataset.role.split('|');
    try { must(await sb.from('person_roles').update({ status: st }).eq('person_id', pid).eq('role_id', rid)); toast(st === 'approved' ? 'Role approved.' : 'Role rejected.'); render(); } catch (err) { toast(err.message, true); }
  }, '…')));
}
// two-tap confirm (browser pop-ups are avoided)
function confirmInline(btn, text) {
  if (btn.dataset.armed) return true;
  btn.dataset.armed = '1'; const t = btn.textContent; btn.textContent = 'Tap again to confirm';
  setTimeout(() => { delete btn.dataset.armed; btn.textContent = t; }, 3500);
  toast(text); return false;
}

/* ---------------- People ---------------- */
let peopleCache = [];
async function viewPeople() {
  peopleCache = must(await sb.from('people').select('*, person_roles(role_id,status,roles(name))').order('full_name'));
  $('#view').innerHTML = `<div class="card"><div class="row">
      <input type="text" id="q" placeholder="Search name, email or phone" style="flex:2;min-width:200px">
      <select id="fs" style="flex:1;min-width:150px"><option value="">All statuses</option><option>approved</option><option>pending</option><option>inactive</option><option>rejected</option></select>
      <button class="btn ghost" id="csv">Download CSV</button></div></div><div id="plist"></div>`;
  const draw = () => {
    const q = $('#q').value.toLowerCase(), s = $('#fs').value;
    const rows = peopleCache.filter(p => (!s || p.status === s) && (!q || [p.full_name, p.email, p.phone].join(' ').toLowerCase().includes(q)));
    $('#plist').innerHTML = `<div class="tablewrap"><table class="stack"><thead><tr><th>Name</th><th>Status</th><th>Roles</th><th>Details</th><th>Induction</th><th>Signed off</th><th>DBS</th></tr></thead><tbody>
      ${rows.map(p => `<tr class="click" data-pid="${p.id}"><td data-l="Name"><b>${esc(p.full_name)}</b>${p.is_admin ? ' <span class="badge teal">admin</span>' : ''}<div class="muted small">${esc(p.person_type)}</div></td>
        <td data-l="Status">${statusBadge(p.status)}</td>
        <td data-l="Roles">${p.person_roles.filter(r => r.status === 'approved').map(r => esc(r.roles.name)).join(', ') || '<span class="muted">—</span>'}</td>
        <td data-l="Details">${p.application_completed_at ? '✓' : '<span class="muted">not yet</span>'}</td>
        <td data-l="Induction">${p.induction_completed_at ? '✓' : '<span class="muted">not yet</span>'}</td>
        <td data-l="Signed off">${p.signed_off_at ? '✓' : '<span class="muted">—</span>'}</td>
        <td data-l="DBS">${esc(p.dbs_status || '—')}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">No matches.</td></tr>'}</tbody></table></div>`;
    $$('[data-pid]').forEach(tr => tr.addEventListener('click', () => personDrawer(tr.dataset.pid)));
  };
  $('#q').addEventListener('input', draw); $('#fs').addEventListener('change', draw); draw();
  $('#csv').addEventListener('click', () => downloadCsv('people.csv', peopleCache.map(({ person_roles, ...p }) => ({ ...p, interests: (p.interests || []).join('; '), roles: person_roles.filter(r => r.status === 'approved').map(r => r.roles.name).join('; ') }))));
}

async function personDrawer(id) {
  const p = must(await sb.from('people').select('*').eq('id', id).single());
  const roles = must(await sb.from('roles').select('id,name').order('sort'));
  const pr = must(await sb.from('person_roles').select('role_id,status').eq('person_id', id));
  const notes = must(await sb.from('admin_notes').select('note,created_at').eq('person_id', id).order('created_at', { ascending: false }));
  const att = must(await sb.from('attendance').select('work_date,check_in,check_out,hours').eq('person_id', id).order('work_date', { ascending: false }).limit(10));
  const prOf = rid => pr.find(x => x.role_id === rid)?.status || '';
  const body = openDrawer(`
    <h2>${esc(p.full_name)} ${statusBadge(p.status)}</h2>
    <div class="card"><h3>Account</h3><div class="grid2">
      <div><label for="d_status">Status</label><select id="d_status">${['pending', 'approved', 'inactive', 'rejected'].map(s => `<option ${p.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div><label for="d_type">Type</label><select id="d_type">${['volunteer', 'staff'].map(s => `<option ${p.person_type === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div></div>
      <label class="opt" style="margin-top:12px"><input type="checkbox" id="d_admin" ${p.is_admin ? 'checked' : ''}><span>Admin – can see and manage everything</span></label>
      <h3 style="margin-top:16px">Roles</h3>
      <div class="tablewrap"><table><tbody>${roles.map(r => `<tr><td>${esc(r.name)}</td><td class="num"><select data-r="${r.id}" style="min-height:38px;width:auto">
        <option value="">—</option>${['requested', 'approved', 'rejected'].map(s => `<option ${prOf(r.id) === s ? 'selected' : ''}>${s}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table></div>
      <button class="btn primary" id="d_save" style="margin-top:12px">Save account</button></div>
    <div class="card"><h3>Details</h3>${kv([
      ['Email', esc(p.email)], ['Phone', esc(p.phone)], ['Date of birth', esc(p.dob || '')], ['Address', esc(p.address || '') + (p.postcode ? '<br>' + esc(p.postcode) : '')],
      ['Emergency contact', esc([p.emergency_name, p.emergency_relation, p.emergency_phone].filter(Boolean).join(' · '))],
      ['Medical', esc(p.medical_info || '')], ['Access needs', esc(p.access_needs || '')], ['Skills', esc(p.skills || '')], ['Languages', esc(p.languages || '')],
      ['Availability', esc(p.availability_notes || '')], ['DBS', esc([p.dbs_status, p.dbs_number, p.dbs_issue_date].filter(Boolean).join(' · '))],
      ['Reference', esc([p.reference_name, p.reference_contact].filter(Boolean).join(' · '))], ['Photo consent', yesno(p.photo_consent)], ['Data consent', yesno(p.data_consent)],
      ['Area', esc(p.area || '')], ['Would like to do', esc((p.interests || []).join(', '))], ['Gender', esc(p.gender || '')], ['Ethnicity', esc(p.ethnicity || '')],
      ['Agreement ticked', esc(fmtDateTime(p.declarations_at))],
      ['Joined', esc(fmtDateTime(p.created_at))], ['Approved', esc(fmtDateTime(p.approved_at))], ['Details done', esc(fmtDateTime(p.application_completed_at))], ['Induction done', esc(fmtDateTime(p.induction_completed_at))]])}</div>
    <div class="card"><h3>Probation (12 weeks)</h3>${(() => {
      if (!p.approved_at) return '<p class="muted">Starts when the person is approved.</p>';
      const end = new Date(p.approved_at); end.setDate(end.getDate() + 84);
      return kv([['Started', esc(fmtDateTime(p.approved_at))], ['Ends', esc(end.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }))],
        ['Details + agreement', p.application_completed_at ? '✓' : 'not yet'], ['Online induction', p.induction_completed_at ? '✓' : 'not yet'],
        ['One-to-one meeting', p.one_to_one_at ? esc(fmtDate(p.one_to_one_at)) : 'not yet'], ['Signed off', p.signed_off_at ? esc(fmtDateTime(p.signed_off_at)) : 'not yet']]);
    })()}
      <div class="row" style="margin-top:12px"><input type="date" id="d_121" value="${esc(p.one_to_one_at || '')}" style="width:auto"><button class="btn ghost small" id="d_save121">Save one-to-one date</button>
      ${p.signed_off_at ? '' : `<button class="btn primary small" id="d_signoff" ${p.application_completed_at && p.induction_completed_at && p.one_to_one_at ? '' : 'disabled title="Needs details, induction and one-to-one first"'}>Sign off induction</button>`}</div></div>
    <div class="card"><h3>Recent attendance</h3>${att.length ? `<div class="tablewrap"><table><thead><tr><th>Date</th><th>In</th><th>Out</th><th class="num">Hours</th></tr></thead><tbody>
      ${att.map(a => `<tr><td>${esc(fmtDate(a.work_date))}</td><td>${esc(fmtTime(a.check_in))}</td><td>${esc(fmtTime(a.check_out) || '–')}</td><td class="num">${a.hours ?? '–'}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No attendance yet.</p>'}</div>
    <div class="card"><h3>Private notes <span class="hint" style="display:inline">(admins only)</span></h3>
      <textarea id="d_note" placeholder="Add a note…" style="min-height:70px"></textarea><button class="btn small" id="d_addnote" style="margin-top:8px">Add note</button>
      <div style="margin-top:10px">${notes.map(n => `<div style="border-top:1px solid var(--line);padding:8px 0"><div class="muted small">${esc(fmtDateTime(n.created_at))}</div>${paras(n.note)}</div>`).join('')}</div></div>`);
  $('#d_save', body).addEventListener('click', e => busy(e.currentTarget, async () => {
    try {
      must(await sb.from('people').update({ status: $('#d_status').value, person_type: $('#d_type').value, is_admin: $('#d_admin').checked }).eq('id', id));
      for (const s of $$('[data-r]', body)) {
        const rid = Number(s.dataset.r), was = prOf(rid), now = s.value;
        if (now === was) continue;
        if (!now) must(await sb.from('person_roles').delete().eq('person_id', id).eq('role_id', rid));
        else if (!was) must(await sb.from('person_roles').insert({ person_id: id, role_id: rid, status: now }));
        else must(await sb.from('person_roles').update({ status: now }).eq('person_id', id).eq('role_id', rid));
      }
      toast('Saved.'); closeDrawer(); render();
    } catch (err) { toast(err.message, true); }
  }));
  $('#d_save121', body).addEventListener('click', e => busy(e.currentTarget, async () => {
    try { must(await sb.from('people').update({ one_to_one_at: $('#d_121').value || null }).eq('id', id)); toast('Saved.'); personDrawer(id); } catch (err) { toast(err.message, true); }
  }));
  $('#d_signoff', body)?.addEventListener('click', e => busy(e.currentTarget, async () => {
    try { must(await sb.from('people').update({ signed_off_at: new Date().toISOString() }).eq('id', id)); toast('Induction signed off.'); personDrawer(id); } catch (err) { toast(err.message, true); }
  }));
  $('#d_addnote', body).addEventListener('click', e => busy(e.currentTarget, async () => {
    const note = $('#d_note').value.trim(); if (!note) return;
    try { must(await sb.from('admin_notes').insert({ person_id: id, note, created_by: me.id })); toast('Note added.'); personDrawer(id); } catch (err) { toast(err.message, true); }
  }));
}

/* ---------------- Rota ---------------- */
let rotaStart = mondayOf(isoDate(new Date()));
function mondayOf(iso) { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return isoDate(d); }
async function viewRota() {
  const rows = await rpc('get_rota', { p_from: rotaStart, p_to: addDays(rotaStart, 6) });
  const byDate = {}; rows.forEach(x => (byDate[x.date] ||= []).push(x));
  $('#view').innerHTML = `<div class="card between"><div class="row"><button class="btn ghost small" id="prev">← Previous week</button><button class="btn ghost small" id="thisw">This week</button><button class="btn ghost small" id="next">Next week →</button></div>
      <b>Week of ${esc(fmtLong(rotaStart))}</b><button class="btn ghost small" id="csv">Download CSV</button></div>
    ${Object.keys(byDate).map(d => `<div class="card"><h3>${esc(fmtLong(d))}</h3>${byDate[d].map(x => {
      const cls = x.count >= x.max ? 'full' : x.count < x.min ? 'need' : 'okd';
      return `<div class="shift ${cls}"><div><div class="st"><b>${esc(x.role)}</b> · ${esc(x.start)}–${esc(x.end)} · ${x.count}/${x.max} ${x.count < x.min ? `· needs ${x.min - x.count} more` : ''}</div>
        <div class="bar"><i style="width:${Math.min(100, x.count / x.max * 100)}%"></i><u style="left:${x.min / x.max * 100}%"></u></div>
        <div class="small">${x.names.length ? esc(x.names.join(', ')) : '<span class="muted">Nobody booked</span>'}</div></div>
        <span class="badge ${cls === 'need' ? 'red' : cls === 'full' ? 'blue' : 'green'}">${cls === 'need' ? 'Short' : cls === 'full' ? 'Full' : 'OK'}</span></div>`;
    }).join('')}</div>`).join('') || '<div class="card muted">No bookable roles run this week.</div>'}`;
  $('#prev').addEventListener('click', () => { rotaStart = addDays(rotaStart, -7); viewRota(); });
  $('#next').addEventListener('click', () => { rotaStart = addDays(rotaStart, 7); viewRota(); });
  $('#thisw').addEventListener('click', () => { rotaStart = mondayOf(isoDate(new Date())); viewRota(); });
  $('#csv').addEventListener('click', () => downloadCsv(`rota-${rotaStart}.csv`, rows.map(x => ({ date: x.date, role: x.role, start: x.start, end: x.end, booked: x.count, min: x.min, max: x.max, names: x.names.join('; ') }))));
}

/* ---------------- Attendance ---------------- */
async function viewAttendance() {
  const t = isoDate(new Date()), first = t.slice(0, 8) + '01';
  $('#view').innerHTML = `<div class="card"><div class="row"><div><label for="af">From</label><input type="date" id="af" value="${first}"></div><div><label for="at">To</label><input type="date" id="at" value="${t}"></div>
    <button class="btn" id="ago" style="align-self:flex-end">Show</button><button class="btn ghost" id="acsv" style="align-self:flex-end">Download CSV</button></div></div><div id="alist"></div>`;
  let rows = [];
  const load = async () => {
    rows = must(await sb.from('attendance').select('id,work_date,check_in,check_out,hours,check_in_distance_m,people(full_name)').gte('work_date', $('#af').value).lte('work_date', $('#at').value).order('work_date', { ascending: false }));
    const total = rows.reduce((s, r) => s + Number(r.hours || 0), 0);
    $('#alist').innerHTML = `<div class="stats"><div class="stat"><b>${rows.length}</b><span>Check-ins</span></div><div class="stat"><b>${total.toFixed(1)}</b><span>Hours</span></div>
      <div class="stat"><b>${rows.filter(r => !r.check_out).length}</b><span>Forgot to check out</span></div></div>
      <div class="tablewrap"><table class="stack"><thead><tr><th>Date</th><th>Name</th><th>In</th><th>Out</th><th class="num">Hours</th><th></th></tr></thead><tbody>
      ${rows.map(r => `<tr><td data-l="Date">${esc(fmtDate(r.work_date))}</td><td data-l="Name">${esc(r.people?.full_name)}</td><td data-l="In">${esc(fmtTime(r.check_in))}</td>
        <td data-l="Out">${r.check_out ? esc(fmtTime(r.check_out)) : '<span class="badge amber">missing</span>'}</td><td data-l="Hours" class="num">${r.hours ?? '–'}</td>
        <td><button class="btn ghost small" data-fix="${r.id}">Fix</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">No check-ins in this period.</td></tr>'}</tbody></table></div>`;
    $$('[data-fix]').forEach(b => b.addEventListener('click', () => fixAttendance(rows.find(r => r.id === Number(b.dataset.fix)), load)));
  };
  $('#ago').addEventListener('click', load);
  $('#acsv').addEventListener('click', () => downloadCsv('attendance.csv', rows.map(r => ({ date: r.work_date, name: r.people?.full_name, check_in: fmtTime(r.check_in), check_out: fmtTime(r.check_out), hours: r.hours }))));
  await load();
}
function fixAttendance(r, reload) {
  const body = openDrawer(`<h2>Fix check-out</h2><p class="muted">${esc(r.people?.full_name)} · ${esc(fmtLong(r.work_date))} · checked in ${esc(fmtTime(r.check_in))}</p>
    <label for="fo">Check-out time</label><input type="time" id="fo" value="${r.check_out ? fmtTime(r.check_out) : '16:00'}"><button class="btn primary" id="fsave" style="margin-top:14px">Save</button>`);
  $('#fsave', body).addEventListener('click', e => busy(e.currentTarget, async () => {
    const [h, m] = $('#fo').value.split(':').map(Number);
    const out = new Date(r.check_in); out.setHours(h, m, 0, 0);
    const hours = Math.max(0, Math.round((out - new Date(r.check_in)) / 36e3) / 100);
    try { must(await sb.from('attendance').update({ check_out: out.toISOString(), hours }).eq('id', r.id)); toast('Saved.'); closeDrawer(); reload(); } catch (err) { toast(err.message, true); }
  }));
}

/* ---------------- Foodbank requests ---------------- */
async function viewFoodbank() {
  $('#view').innerHTML = `<div class="card"><div class="row"><input type="text" id="fq" placeholder="Search name, postcode, phone or reference" style="flex:2;min-width:200px">
    <select id="ff" style="flex:1;min-width:140px"><option value="">All</option><option value="new" selected>New</option><option value="in_progress">In progress</option><option value="done">Done</option><option value="cancelled">Cancelled</option></select>
    <button class="btn ghost" id="fcsv">Download CSV</button></div></div><div id="flist"></div>`;
  let rows = [];
  const load = async () => {
    let q = sb.from('foodbank_requests').select('id,ref,created_at,full_name,postcode,phone,household,allergies,limit_alert,stage,status,submitted_by,referrer_org').order('created_at', { ascending: false }).limit(300);
    if ($('#ff').value) q = q.eq('status', $('#ff').value);
    rows = must(await q); draw();
  };
  const draw = () => {
    const s = $('#fq').value.toLowerCase();
    const list = rows.filter(r => !s || [r.full_name, r.postcode, r.phone, r.ref].join(' ').toLowerCase().includes(s));
    $('#flist').innerHTML = `<div class="tablewrap"><table class="stack"><thead><tr><th>Received</th><th>Name</th><th>Household</th><th>Visit</th><th>Flags</th><th>Status</th></tr></thead><tbody>
      ${list.map(r => `<tr class="click" data-fid="${r.id}"><td data-l="Received">${esc(fmtDateTime(r.created_at))}<div class="muted small">${esc(r.ref)}</div></td>
        <td data-l="Name"><b>${esc(r.full_name)}</b><div class="muted small">${esc(r.postcode)}${r.submitted_by === 'referrer' ? ' · referred by ' + esc(r.referrer_org) : ''}</div></td>
        <td data-l="Household">${r.household}</td><td data-l="Visit">${esc(r.stage)}</td>
        <td data-l="Flags">${r.allergies ? '<span class="badge red">Allergy</span> ' : ''}${r.limit_alert ? '<span class="badge amber">Limit</span>' : ''}</td>
        <td data-l="Status">${statusBadge(r.status)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No requests.</td></tr>'}</tbody></table></div>`;
    $$('[data-fid]').forEach(tr => tr.addEventListener('click', () => requestDrawer(Number(tr.dataset.fid), load)));
  };
  $('#ff').addEventListener('change', load); $('#fq').addEventListener('input', draw);
  $('#fcsv').addEventListener('click', async () => downloadCsv('foodbank-requests.csv', must(await sb.from('foodbank_requests').select('*').order('created_at', { ascending: false }))));
  await load();
}

async function requestDrawer(id, reload) {
  const r = must(await sb.from('foodbank_requests').select('*').eq('id', id).single());
  const body = openDrawer(`
    <div class="between"><div><h2 style="margin:0">${esc(r.full_name)}</h2><div class="muted">${esc(r.ref)} · ${esc(fmtDateTime(r.created_at))}</div></div>
      <button class="btn ghost small no-print" id="print">Print</button></div>
    ${r.allergies ? `<div class="msg err" style="margin-top:12px">ALLERGY: ${esc(r.allergy_details)}</div>` : ''}
    <div class="msg ${r.limit_alert ? 'warn' : 'info'}" style="margin-top:12px">${esc(r.stage)}${r.matched_on ? ` · matched earlier visits by ${esc(r.matched_on)}` : ''} · ${r.visit_total} visit(s) in total</div>
    ${r.submitted_by === 'referrer' ? `<div class="card"><h3>Referred by</h3>${kv([['Organisation', esc(r.referrer_org)], ['Name', esc(r.referrer_name || '')], ['Email', esc(r.referrer_email)], ['Phone', esc(r.referrer_phone || '')], ['Client agreed', yesno(r.client_consent)]])}</div>` : ''}
    <div class="card"><h3>Client</h3>${kv([['Address', esc(r.address) + '<br>' + esc(r.postcode)], ['Date of birth', esc(r.dob)], ['Phone', esc(r.phone)], ['Email', esc(r.email || '')],
      ['Status', esc(r.employment)], ['Crisis', paras(r.crisis)]])}</div>
    <div class="card"><h3>Household (${r.household})</h3>${kv([['Under 5', r.under5], ['Age 5–9', r.under10], ['Age 10–17', r.under18], ['Adults', r.adults], ['Refugee / asylum', r.refugee ? 'Yes (' + r.refugee_count + ')' : 'No']])}</div>
    <div class="card"><h3>Needs</h3>${kv([['Hygiene products', r.hygiene ? 'Yes' + (r.hygiene_details ? ' – ' + esc(r.hygiene_details) : '') : 'No'], ['Pets', r.pets ? 'Yes' + (r.pet_details ? ' – ' + esc(r.pet_details) : '') : 'No'], ['Further info', r.further_info ? paras(r.further_info) : '']])}</div>
    <div class="card"><h3>Office use only</h3>
      <div class="grid2"><div><label for="o_status">Status</label><select id="o_status">${['new', 'in_progress', 'done', 'cancelled'].map(s => `<option value="${s}" ${r.status === s ? 'selected' : ''}>${s.replace('_', ' ')}</option>`).join('')}</select></div>
        <div><label for="o_ref">Referral organisation</label><input type="text" id="o_ref" value="${esc(r.referral_org_office || r.referrer_org || '')}"></div></div>
      <div class="grid3"><div><label for="o_fed">Total people fed</label><input type="number" id="o_fed" value="${r.people_fed ?? r.household}"></div>
        <div><label for="o_kg">Total weight out (kg)</label><input type="number" step="0.1" id="o_kg" value="${r.weights_out_kg ?? ''}"></div>
        <div><label for="o_fin">Financial outcome (£)</label><input type="number" step="0.01" id="o_fin" value="${r.financial_outcome ?? ''}"></div></div>
      <label for="o_notes">Staff notes</label><textarea id="o_notes">${esc(r.staff_notes || '')}</textarea>
      <button class="btn primary no-print" id="o_save" style="margin-top:12px">Save</button></div>`);
  $('#print', body).addEventListener('click', () => print());
  $('#o_save', body).addEventListener('click', e => busy(e.currentTarget, async () => {
    const n = v => v === '' ? null : Number(v);
    try {
      must(await sb.from('foodbank_requests').update({ status: $('#o_status').value, referral_org_office: $('#o_ref').value.trim() || null, people_fed: n($('#o_fed').value),
        weights_out_kg: n($('#o_kg').value), financial_outcome: n($('#o_fin').value), staff_notes: $('#o_notes').value.trim() || null, handled_by: me.id }).eq('id', id));
      toast('Saved.'); closeDrawer(); reload(); refreshCounts().then(drawTabs);
    } catch (err) { toast(err.message, true); }
  }));
}

/* ---------------- Settings: hub, roles, induction ---------------- */
async function viewSettings() {
  const s = must(await sb.from('settings').select('*').eq('id', 1).single());
  const roles = must(await sb.from('roles').select('*').order('sort'));
  const mods = must(await sb.from('induction_modules').select('*').order('sort'));
  $('#view').innerHTML = `
    <div class="card"><h2>Hub settings</h2>
      <div class="grid3"><div><label for="s_lat">Hub latitude</label><input type="number" step="any" id="s_lat" value="${s.hub_lat ?? ''}"></div>
        <div><label for="s_lng">Hub longitude</label><input type="number" step="any" id="s_lng" value="${s.hub_lng ?? ''}"></div>
        <div><label for="s_rad">Check-in distance (metres)</label><input type="number" id="s_rad" value="${s.checkin_radius_m}"></div></div>
      <div class="row" style="margin-top:8px"><button class="btn ghost small" id="s_here">Use my current location (stand inside the hub)</button>
        <a class="small" target="_blank" rel="noopener" href="https://maps.google.com/?q=${s.hub_lat},${s.hub_lng}">Check on Google Maps →</a></div>
      <div class="grid3"><div><label for="s_mode">Door code</label><select id="s_mode"><option value="auto" ${s.door_code_mode === 'auto' ? 'selected' : ''}>New code every day (automatic)</option><option value="manual" ${s.door_code_mode === 'manual' ? 'selected' : ''}>My own code</option></select></div>
        <div><label for="s_code">My own code</label><input type="text" id="s_code" value="${esc(s.door_code_manual || '')}"></div>
        <div><label for="s_url">Website address</label><input type="text" id="s_url" value="${esc(s.site_url)}"></div></div>
      <div class="grid3"><div><label for="s_max">Foodbank: max parcels</label><input type="number" id="s_max" value="${s.foodbank_max_visits}"></div>
        <div><label for="s_win">… within (months)</label><input type="number" id="s_win" value="${s.foodbank_window_months}"></div>
        <div><label for="s_mail">Admin emails (comma separated)</label><input type="text" id="s_mail" value="${esc(s.admin_emails.join(', '))}"></div></div>
      <button class="btn primary" id="s_save" style="margin-top:14px">Save settings</button></div>

    <div class="card"><div class="between"><h2 style="margin:0">Roles and rota</h2><button class="btn ghost small" id="r_add">Add a role</button></div>
      <p class="muted small">Tick the days each role runs, the hours and how many people you need. "Bookable" off = no rota for this role (e.g. Manager).</p>
      <div class="tablewrap"><table><thead><tr><th>Role</th><th>Days</th><th>Hours</th><th>Min</th><th>Max</th><th>Bookable</th><th>Active</th><th></th></tr></thead><tbody>
      ${roles.map(r => `<tr data-role="${r.id}"><td><input type="text" data-k="name" value="${esc(r.name)}" style="min-width:140px"></td>
        <td style="white-space:nowrap">${[1, 2, 3, 4, 5, 6, 7].map(d => `<label title="${DAY[d]}" style="display:inline-block;margin:0 2px;font-weight:500;font-size:13px;text-align:center"><input type="checkbox" data-day="${d}" ${r.days.includes(d) ? 'checked' : ''}><br>${DAY[d][0]}</label>`).join('')}</td>
        <td style="white-space:nowrap"><input type="time" data-k="start_time" value="${r.start_time.slice(0, 5)}" style="width:auto"> – <input type="time" data-k="end_time" value="${r.end_time.slice(0, 5)}" style="width:auto"></td>
        <td><input type="number" data-k="min_per_day" value="${r.min_per_day}" style="width:70px"></td><td><input type="number" data-k="max_per_day" value="${r.max_per_day}" style="width:70px"></td>
        <td><input type="checkbox" data-k="bookable" ${r.bookable ? 'checked' : ''}></td><td><input type="checkbox" data-k="active" ${r.active ? 'checked' : ''}></td>
        <td><button class="btn small" data-rsave="${r.id}">Save</button></td></tr>`).join('')}</tbody></table></div></div>

    <div class="card"><div class="between"><h2 style="margin:0">Induction</h2><button class="btn ghost small" id="m_add">Add a section</button></div>
      <p class="muted small">Volunteers must pass every active section for everyone, plus the sections for their roles, before they can book.</p>
      ${mods.map(m => `<div class="shift"><div><b>${esc(m.title)}</b> ${m.active ? '' : '<span class="badge">hidden</span>'}<div class="muted small">${m.role_id ? 'Only for ' + esc(roles.find(r => r.id === m.role_id)?.name || '') : 'Everyone'} · ${m.questions.length} question${m.questions.length === 1 ? '' : 's'}</div></div>
        <button class="btn ghost small" data-mod="${m.id}">Edit</button></div>`).join('')}</div>`;

  $('#s_here').addEventListener('click', e => busy(e.currentTarget, async () => {
    try { const p = await locate(); $('#s_lat').value = p.lat.toFixed(6); $('#s_lng').value = p.lng.toFixed(6); toast(`Location found (accurate to about ${Math.round(p.acc)} m). Press Save.`); } catch (err) { toast(err.message, true); }
  }, 'Finding…'));
  $('#s_save').addEventListener('click', e => busy(e.currentTarget, async () => {
    try {
      must(await sb.from('settings').update({ hub_lat: Number($('#s_lat').value), hub_lng: Number($('#s_lng').value), checkin_radius_m: Number($('#s_rad').value),
        door_code_mode: $('#s_mode').value, door_code_manual: $('#s_code').value.trim() || null, site_url: $('#s_url').value.trim(),
        foodbank_max_visits: Number($('#s_max').value), foodbank_window_months: Number($('#s_win').value),
        admin_emails: $('#s_mail').value.split(',').map(x => x.trim()).filter(Boolean), updated_at: new Date().toISOString() }).eq('id', 1));
      toast('Settings saved.');
    } catch (err) { toast(err.message, true); }
  }));
  $$('[data-rsave]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    const tr = b.closest('tr'), v = k => $(`[data-k=${k}]`, tr);
    try {
      must(await sb.from('roles').update({ name: v('name').value.trim(), days: $$('[data-day]:checked', tr).map(i => Number(i.dataset.day)),
        start_time: v('start_time').value, end_time: v('end_time').value, min_per_day: Number(v('min_per_day').value), max_per_day: Number(v('max_per_day').value),
        bookable: v('bookable').checked, active: v('active').checked }).eq('id', Number(b.dataset.rsave)));
      toast('Role saved.');
    } catch (err) { toast(/check/.test(err.message) ? 'Please check the numbers: max must be at least min, and the end time after the start.' : err.message, true); }
  }, '…')));
  $('#r_add').addEventListener('click', e => busy(e.currentTarget, async () => {
    try { must(await sb.from('roles').insert({ name: 'New role ' + (roles.length + 1), sort: roles.length + 1 })); render(); } catch (err) { toast(err.message, true); }
  }));
  $$('[data-mod]').forEach(b => b.addEventListener('click', () => moduleDrawer(mods.find(m => m.id === Number(b.dataset.mod)), roles)));
  $('#m_add').addEventListener('click', () => moduleDrawer({ title: '', body: '', questions: [], role_id: null, sort: mods.length + 1, active: true }, roles));
}

function moduleDrawer(m, roles) {
  const qHtml = (q, i) => `<div class="card q" style="background:var(--bg)"><div class="between"><b>Question ${i + 1}</b><button class="link" data-delq>Remove</button></div>
    <input type="text" data-qq value="${esc(q.q || '')}" placeholder="Question">
    <label>Answers – one per line</label><textarea data-qo style="min-height:80px">${esc((q.options || []).join('\n'))}</textarea>
    <label>Number of the correct answer</label><input type="number" min="1" data-qa value="${(q.answer ?? 0) + 1}" style="max-width:120px"></div>`;
  const body = openDrawer(`<h2>${m.id ? 'Edit' : 'New'} induction section</h2>
    <label for="m_title">Title</label><input type="text" id="m_title" value="${esc(m.title)}">
    <label for="m_body">Text <span class="hint">Leave a blank line between paragraphs.</span></label><textarea id="m_body" style="min-height:220px">${esc(m.body)}</textarea>
    <div class="grid3"><div><label for="m_role">Who must do it</label><select id="m_role"><option value="">Everyone</option>${roles.map(r => `<option value="${r.id}" ${m.role_id === r.id ? 'selected' : ''}>${esc(r.name)} only</option>`).join('')}</select></div>
      <div><label for="m_sort">Order</label><input type="number" id="m_sort" value="${m.sort}"></div>
      <div><label>&nbsp;</label><label class="opt"><input type="checkbox" id="m_active" ${m.active ? 'checked' : ''}><span>Active</span></label></div></div>
    <h3 style="margin-top:18px">Questions</h3><div id="qs">${m.questions.map(qHtml).join('')}</div>
    <button class="btn ghost small" id="m_addq">Add a question</button>
    <div class="row" style="margin-top:18px">${m.id ? '<button class="btn danger" id="m_del">Delete section</button>' : ''}<button class="btn primary" id="m_save" style="flex:1">Save</button></div>`);
  const bindDel = () => $$('[data-delq]', body).forEach(b => { b.onclick = () => b.closest('.q').remove(); });
  bindDel();
  $('#m_addq', body).addEventListener('click', () => { $('#qs').insertAdjacentHTML('beforeend', qHtml({}, $$('.q', body).length)); bindDel(); });
  $('#m_save', body).addEventListener('click', e => busy(e.currentTarget, async () => {
    try {
      const questions = $$('.q', body).map((q, i) => {
        const options = $('[data-qo]', q).value.split('\n').map(x => x.trim()).filter(Boolean);
        const answer = Number($('[data-qa]', q).value) - 1, text = $('[data-qq]', q).value.trim();
        if (!text || options.length < 2 || !(answer >= 0 && answer < options.length)) throw new Error(`Question ${i + 1}: add the question, at least 2 answers, and the number of the correct one.`);
        return { q: text, options, answer };
      });
      const row = { title: $('#m_title').value.trim(), body: $('#m_body').value.trim(), role_id: $('#m_role').value ? Number($('#m_role').value) : null,
        sort: Number($('#m_sort').value) || 0, active: $('#m_active').checked, questions };
      if (!row.title) throw new Error('Please add a title.');
      must(m.id ? await sb.from('induction_modules').update(row).eq('id', m.id) : await sb.from('induction_modules').insert(row));
      toast('Saved.'); closeDrawer(); render();
    } catch (err) { toast(err.message, true); }
  }));
  $('#m_del', body)?.addEventListener('click', e => {
    if (!confirmInline(e.currentTarget, 'Delete this section? Volunteers who passed it keep their progress for other sections.')) return;
    busy(e.currentTarget, async () => { try { must(await sb.from('induction_modules').delete().eq('id', m.id)); toast('Deleted.'); closeDrawer(); render(); } catch (err) { toast(err.message, true); } });
  });
}

start();
