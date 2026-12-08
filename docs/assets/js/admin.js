// Admin dashboard for Eileen and the managers
import { sb, $, $$, esc, rpc, must, toast, say, busy, configured, fmtDate, fmtLong, fmtDateTime, fmtTime, isoDate, addDays, DAY, downloadCsv, locate, paras } from './lib.js';

const msg = $('#msg');
const TABS = [['overview', 'Overview'], ['tasks', 'Tasks'], ['approvals', 'Approvals'], ['people', 'People'], ['rota', 'Rota'], ['attendance', 'Attendance'],
  ['foodbank', 'Foodbank requests'], ['offers', 'Surplus offers'], ['certificates', 'Certificates'], ['content', 'News & team'], ['settings', 'Settings']];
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
  try {
    const [o, todo] = await Promise.all([rpc('admin_overview'), rpc('admin_todo').catch(() => [])]);
    o.todo = todo || [];
    const n = k => o.todo.filter(x => x.kind === k).length;
    counts = { approvals: o.pending_people + o.pending_roles, foodbank: o.new_requests, offers: o.todo.filter(x => x.kind === 'offer' && /^Check/.test(x.text)).length, certificates: n('cert'), content: n('news') + n('team'), tasks: n('ai') + n('task') };
    return o;
  }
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
    await ({ overview: () => viewOverview(o), tasks: viewTasks, approvals: viewApprovals, people: viewPeople, rota: viewRota, attendance: viewAttendance,
      foodbank: viewFoodbank, offers: viewOffers, certificates: viewCertificates, content: viewContent, settings: viewSettings }[tab] || viewOverview)(o);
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
const statusBadge = s => `<span class="badge ${({ pending: 'amber', approved: 'green', rejected: 'red', inactive: '', requested: 'amber', new: 'amber', in_progress: 'blue', done: 'green', cancelled: '', verified: 'green', open: 'blue', claimed: 'blue', collected: 'green', declined: 'red', suggested: 'amber', draft: '' })[s] || ''}">${esc(String(s).replace('_', ' '))}</span>`;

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
    <div class="card"><div class="between"><h2 style="margin:0">To do</h2><span class="muted small">Worked out from today's data</span></div>
      ${(o.todo || []).length ? (o.todo || []).slice(0, 25).map(t => `<div class="shift"><div>${esc(t.text)}</div><a class="btn ghost small" href="#${esc(t.link)}">Open</a></div>`).join('')
        : '<p class="muted" style="margin-top:10px">Nothing waiting. 🎉</p>'}</div>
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
function downloadJson(obj, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }));
  a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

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
  if (!peopleCache.length) peopleCache = must(await sb.from('people').select('*, person_roles(role_id,status,roles(name))').order('full_name'));
  const p = must(await sb.from('people').select('*').eq('id', id).single());
  const roles = must(await sb.from('roles').select('id,name').order('sort'));
  const pr = must(await sb.from('person_roles').select('role_id,status').eq('person_id', id));
  const notes = must(await sb.from('admin_notes').select('note,created_at').eq('person_id', id).order('created_at', { ascending: false }));
  const att = must(await sb.from('attendance').select('work_date,check_in,check_out,hours').eq('person_id', id).order('work_date', { ascending: false }).limit(10));
  const certs = must(await sb.from('certificates').select('cert_type,status,expires_on').eq('person_id', id).order('created_at', { ascending: false }));
  const signed = must(await sb.from('induction_progress').select('passed_at,signature,induction_modules(title)').eq('person_id', id));
  const hubCerts = must(await sb.from('volunteer_certificates').select('id,cert_no,issued_at,verify_code,revoked').eq('person_id', id).order('issued_at', { ascending: false }));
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
      ['Agreement signed', esc([p.agreement_signature, fmtDateTime(p.declarations_at)].filter(Boolean).join(' · '))], ['Started volunteering', esc(p.start_date ? fmtLong(p.start_date) : '')],
      ['Joined', esc(fmtDateTime(p.created_at))], ['Approved', esc(fmtDateTime(p.approved_at))], ['Details done', esc(fmtDateTime(p.application_completed_at))], ['Induction done', esc(fmtDateTime(p.induction_completed_at))]])}</div>
    <div class="card"><h3>Probation (12 weeks)</h3>${(() => {
      const startTs = p.start_date ? p.start_date + 'T12:00:00' : p.approved_at;
      if (!startTs) return '<p class="muted">Starts when the person is approved.</p>';
      const end = new Date(startTs); end.setDate(end.getDate() + 84);
      return kv([['Started', esc(new Date(startTs).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }))], ['Ends', esc(end.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }))],
        ['Details + agreement', p.application_completed_at ? '✓' : 'not yet'], ['Online induction', p.induction_completed_at ? '✓' : 'not yet'],
        ['One-to-one meeting', p.one_to_one_at ? esc(fmtDate(p.one_to_one_at)) : 'not yet'], ['Signed off', p.signed_off_at ? esc(fmtDateTime(p.signed_off_at)) : 'not yet']]);
    })()}
      <div class="row" style="margin-top:12px"><input type="date" id="d_121" value="${esc(p.one_to_one_at || '')}" style="width:auto"><button class="btn ghost small" id="d_save121">Save one-to-one date</button>
      ${p.signed_off_at ? '' : `<button class="btn primary small" id="d_signoff" ${p.application_completed_at && p.induction_completed_at && p.one_to_one_at ? '' : 'disabled title="Needs details, induction and one-to-one first"'}>Sign off induction</button>`}</div></div>
    <div class="card"><div class="between"><h3 style="margin:0">Certificates from the hub</h3><button class="btn primary small" id="d_issue">Issue a certificate</button></div>
      ${hubCerts.length ? hubCerts.map(c => `<div class="shift"><div><b>${esc(c.cert_no)}</b> ${c.revoked ? '<span class="badge red">Withdrawn</span>' : ''}<div class="muted small">Issued ${esc(fmtDateTime(c.issued_at))}</div></div>
        <div class="row"><a class="btn ghost small" target="_blank" rel="noopener" href="../certificate/?c=${esc(c.verify_code)}">Open</a>${c.revoked ? '' : `<button class="btn danger small" data-revoke="${c.id}">Withdraw</button>`}</div></div>`).join('') : '<p class="muted" style="margin-top:8px">None issued yet.</p>'}</div>
    <div class="card"><h3>Induction signatures</h3>${signed.length ? signed.map(x => `<div class="small" style="padding:4px 0">✓ <b>${esc(x.induction_modules?.title)}</b> – signed “${esc(x.signature || '')}” ${esc(fmtDateTime(x.passed_at))}</div>`).join('') : '<p class="muted">None yet.</p>'}</div>
    <div class="card"><h3>Certificates</h3>${certs.length ? certs.map(c => `<div class="small" style="padding:4px 0">${esc(c.cert_type)} ${statusBadge(c.status)}${c.expires_on ? ' · expires ' + esc(fmtDate(c.expires_on)) : ''}</div>`).join('') : '<p class="muted">None uploaded.</p>'}</div>
    <div class="card"><h3>Recent attendance</h3>${att.length ? `<div class="tablewrap"><table><thead><tr><th>Date</th><th>In</th><th>Out</th><th class="num">Hours</th></tr></thead><tbody>
      ${att.map(a => `<tr><td>${esc(fmtDate(a.work_date))}</td><td>${esc(fmtTime(a.check_in))}</td><td>${esc(fmtTime(a.check_out) || '–')}</td><td class="num">${a.hours ?? '–'}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No attendance yet.</p>'}</div>
    <div class="card"><h3>Private notes <span class="hint" style="display:inline">(admins only)</span></h3>
      <textarea id="d_note" placeholder="Add a note…" style="min-height:70px"></textarea><button class="btn small" id="d_addnote" style="margin-top:8px">Add note</button>
      <div style="margin-top:10px">${notes.map(n => `<div style="border-top:1px solid var(--line);padding:8px 0"><div class="muted small">${esc(fmtDateTime(n.created_at))}</div>${paras(n.note)}</div>`).join('')}</div></div>
    <div class="card"><h3>Data protection</h3>
      <p class="muted small">If ${esc(p.full_name.split(' ')[0])} asks for a copy of their information, download it and email it to them within one month. If they ask you to delete it, and you do not need to keep it (for example for a safeguarding concern or an insurance claim), delete it here. This cannot be undone.</p>
      <div class="row"><button class="btn ghost small" id="d_export">Download all their data</button></div>
      <label for="d_erase_name" style="margin-top:12px">To delete permanently, type their full name: <b>${esc(p.full_name)}</b></label>
      <div class="row"><input type="text" id="d_erase_name" autocomplete="off" style="max-width:320px"><button class="btn danger small" id="d_erase">Delete permanently</button></div></div>`);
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
  $('#d_issue', body).addEventListener('click', () => issueCertificate(id));
  $('#d_export', body).addEventListener('click', e => busy(e.currentTarget, async () => {
    try { downloadJson(await rpc('export_person', { p_id: id }), `data-${p.full_name.replace(/[^a-z0-9]+/gi, '-')}-${isoDate(new Date())}.json`); toast('Downloaded.'); } catch (err) { toast(err.message, true); }
  }));
  $('#d_erase', body).addEventListener('click', e => {
    if (!confirmInline(e.currentTarget, `This deletes ${p.full_name}, their account and all their records for good.`)) return;
    busy(e.currentTarget, async () => {
      try {
        const r = await rpc('admin_erase_person', { p_id: id, p_confirm: $('#d_erase_name').value });
        for (const [bucket, paths] of Object.entries(r.files || {})) if (paths.length) await sb.storage.from(bucket).remove(paths);
        peopleCache = []; toast(`${r.deleted} has been deleted.`); closeDrawer(); render();
      } catch (err) { toast(err.message, true); }
    });
  });
  $$('[data-revoke]', body).forEach(b => b.addEventListener('click', () => {
    if (!confirmInline(b, 'Withdraw this certificate? The check page will show it as withdrawn.')) return;
    busy(b, async () => { try { must(await sb.from('volunteer_certificates').update({ revoked: true, revoked_reason: 'Withdrawn by the hub' }).eq('id', Number(b.dataset.revoke))); toast('Withdrawn.'); personDrawer(id); } catch (err) { toast(err.message, true); } });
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

/* ---------------- Issue a volunteer certificate ---------------- */
const SKILLS = ['Reliable and punctual', 'Works well in a team', 'Friendly and respectful with visitors', 'Food hygiene and safe food handling',
  'Stock handling and stock rotation', 'Customer service', 'Communication', 'Problem solving', 'Leadership and supervising others',
  'Reception and office work', 'IT and digital skills', 'Workshops and creative activities'];
async function issueCertificate(id) {
  const f = await rpc('certificate_prefill', { p_person: id });
  const meName = (peopleCache.find(p => p.id === me.id) || {}).full_name || '';
  const body = openDrawer(`<h2>Issue a volunteer certificate</h2>
    <p class="muted">This confirms that the person volunteered with the hub. It is signed with your name and can be checked online by employers.</p>
    <div class="msg info">From the system: ${esc(f.hours)} hours over ${esc(f.shifts)} check-ins${f.induction_done ? ' · induction complete' : ''}${f.signed_off ? ' · signed off' : ''}${f.training.length ? ' · training: ' + esc(f.training.join(', ')) : ''}</div>
    <label for="v_name">Name on the certificate</label><input type="text" id="v_name" value="${esc(f.name)}">
    <div class="grid3"><div><label for="v_from">From</label><input type="date" id="v_from" value="${esc(f.from)}"></div>
      <div><label for="v_to">To <span class="hint" style="display:inline">(empty = still volunteering)</span></label><input type="date" id="v_to"></div>
      <div><label for="v_hours">Hours</label><input type="number" step="0.5" min="0" id="v_hours" value="${esc(f.hours)}"></div></div>
    <p class="muted small">Add any hours from before the online system to the number above.</p>
    <label for="v_roles">Roles</label><input type="text" id="v_roles" value="${esc(f.roles || '')}">
    <span class="lab">Skills and qualities shown</span><div class="opts">${SKILLS.map(x => `<label class="opt"><input type="checkbox" value="${esc(x)}"><span>${esc(x)}</span></label>`).join('')}</div>
    <label for="v_stmt">Your statement <span class="hint">A few sentences in your own words – what they did and what they are like.</span></label>
    <textarea id="v_stmt" style="min-height:130px" maxlength="2000" placeholder="${esc(f.name.split(' ')[0])} has been a reliable and valued member of our Foodbank team…"></textarea>
    <div class="grid2"><div><label for="v_sig">Signed by (type your full name)</label><input type="text" id="v_sig" value="${esc(meName)}"></div>
      <div><label for="v_title">Your role</label><input type="text" id="v_title" value="Hub Manager"></div></div>
    <button class="btn primary block" id="v_go" style="margin-top:16px">Issue and sign the certificate</button>`);
  $('#v_go', body).addEventListener('click', e => busy(e.currentTarget, async () => {
    try {
      const stmt = $('#v_stmt').value.trim();
      if (stmt.length < 20) throw new Error('Please write a short statement (at least one sentence).');
      if ($('#v_sig').value.trim().length < 2) throw new Error('Please type your name to sign.');
      const row = must(await sb.from('volunteer_certificates').insert({ person_id: id, person_name: $('#v_name').value.trim(), period_from: $('#v_from').value,
        period_to: $('#v_to').value || null, hours: Number($('#v_hours').value) || 0, roles: $('#v_roles').value.trim() || null,
        skills: $$('.opts input:checked', body).map(i => i.value), statement: stmt, signatory_name: $('#v_sig').value.trim(),
        signatory_title: $('#v_title').value.trim() || null }).select('verify_code').single());
      toast('Certificate issued. The volunteer can see it in their Certificates page.');
      window.open('../certificate/?c=' + encodeURIComponent(row.verify_code), '_blank', 'noopener');
      personDrawer(id);
    } catch (err) { toast(err.message, true); }
  }, 'Issuing…'));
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
  $('#fcsv').addEventListener('click', async () => downloadCsv('foodbank-requests.csv', must(await sb.from('foodbank_requests').select('*').order('created_at', { ascending: false })).map(({ signature, ...r }) => ({ ...r, signed: signature ? 'yes' : 'no' }))));
  await load();
}

/* ---------------- Impact numbers (Settings) ---------------- */
const IMPACT = [['people_fed', 'People fed'], ['parcels', 'Food parcels'], ['volunteer_hours', 'Volunteer hours'], ['kg_saved', 'Kg saved'], ['donations', 'Donations collected']];
async function loadImpact(s) {
  const box = $('#impactBody'); if (!box) return;
  let manual, live;
  try { [manual, live] = await Promise.all([sb.from('impact_years').select('*').eq('kind', 'manual').order('year', { ascending: false }).then(must), rpc('admin_impact_live')]); }
  catch (err) { box.textContent = /impact/.test(err.message) ? 'Run supabase/database-update.sql in Supabase to turn this on.' : err.message; return; }
  const thisYear = new Date().getFullYear();
  const years = [...new Set([...manual.map(r => r.year), ...live.map(r => r.year)])].sort((a, b) => b - a);
  const byYear = (list, y) => list.find(r => r.year === y) || {};
  box.className = '';
  box.innerHTML = `<label class="opt" style="margin-bottom:12px"><input type="checkbox" id="imp_on" ${s.impact_public !== false ? 'checked' : ''}><span>Show our impact numbers on the home page</span></label>
    <div class="tablewrap"><table class="stack"><thead><tr><th>Year</th>${IMPACT.map(([, l]) => `<th>${l}<div class="muted small" style="font-weight:400">before the system</div></th>`).join('')}<th></th></tr></thead><tbody>
    ${years.map(y => { const m = byYear(manual, y), l = byYear(live, y);
      return `<tr data-iyear="${y}"><td data-l="Year"><b>${y}</b></td>${IMPACT.map(([k, lab]) => `<td data-l="${lab}"><input type="number" min="0" step="1" data-ik="${k}" value="${m[k] != null ? Number(m[k]) : ''}" placeholder="0" style="max-width:120px">
        ${Number(l[k]) ? `<div class="muted small">+ ${Number(l[k]).toLocaleString('en-GB')} from the system</div>` : ''}</td>`).join('')}
        <td><button class="btn ghost small" data-isave>Save</button></td></tr>`; }).join('') || `<tr><td colspan="${IMPACT.length + 2}" class="muted">No figures yet – add a year below.</td></tr>`}
    </tbody></table></div>
    <div class="row" style="margin-top:10px"><input type="number" id="imp_year" min="2000" max="${thisYear}" placeholder="Year, e.g. 2019" style="max-width:180px"><button class="btn ghost small" id="imp_add">Add a year</button></div>`;
  $('#imp_on').addEventListener('change', async e => {
    try { must(await sb.from('settings').update({ impact_public: e.target.checked }).eq('id', 1)); toast(e.target.checked ? 'Impact numbers are shown on the website.' : 'Impact numbers are hidden.'); }
    catch (err) { toast(err.message, true); e.target.checked = !e.target.checked; }
  });
  $('#imp_add').addEventListener('click', e => {
    const y = Number($('#imp_year').value);
    if (!(y >= 2000 && y <= thisYear)) return toast(`Please enter a year between 2000 and ${thisYear}.`, true);
    busy(e.currentTarget, async () => {
      try { must(await sb.from('impact_years').upsert({ year: y, kind: 'manual' }, { onConflict: 'year,kind', ignoreDuplicates: true })); await loadImpact({ ...s, impact_public: $('#imp_on').checked }); }
      catch (err) { toast(err.message, true); }
    });
  });
  $$('[data-isave]', box).forEach(b => b.addEventListener('click', () => busy(b, async () => {
    const tr = b.closest('tr'), row = { year: Number(tr.dataset.iyear), kind: 'manual', updated_at: new Date().toISOString() };
    for (const [k] of IMPACT) row[k] = Math.max(0, Math.round(Number($(`[data-ik=${k}]`, tr).value) || 0));
    try { must(await sb.from('impact_years').upsert(row, { onConflict: 'year,kind' })); toast(`${row.year} saved – the website now includes these figures.`); }
    catch (err) { toast(err.message, true); }
  })));
}

/* ---------------- Surplus offers (food and items, collected by volunteer drivers) ---------------- */
const OFFER_CAT = { tins: 'Tins & dry', fresh: 'Fruit & veg', bakery: 'Bakery', chilled: 'Chilled', frozen: 'Frozen', clothes: 'Clothes', bedding: 'Bedding',
  toiletries: 'Toiletries', household: 'Household', furniture: 'Furniture', baby: 'Baby', other: 'Other' };
const hm = t => { const [h, m] = String(t || '').split(':').map(Number); return Number.isFinite(h) ? (h % 12 || 12) + (m ? ':' + String(m).padStart(2, '0') : '') + (h >= 12 ? 'pm' : 'am') : ''; };
const offerWhen = o => o.handover === 'collect' ? `Collect ${fmtDate(o.collect_date)}, ${hm(o.collect_from)}–${hm(o.collect_to)}` : 'Drop-off at the hub';
const offerStatus = o => ({ pending: 'Waiting for you', approved: o.handover === 'collect' ? 'Approved – waiting for a driver' : 'Approved – waiting for drop-off',
  claimed: 'Driver: ' + (o.driver?.full_name || 'assigned'), collected: o.handover === 'collect' ? 'Collected' : 'Received', declined: 'Declined', cancelled: 'Cancelled' })[o.status] || o.status;
const OFFER_SELECT = '*, driver:people!surplus_offers_driver_id_fkey(full_name)';

async function viewOffers() {
  $('#view').innerHTML = `<div class="stats" id="ostats"></div>
    <div class="card"><div class="row"><input type="text" id="oq" placeholder="Search name, business, postcode or reference" style="flex:2;min-width:200px">
      <select id="of" style="flex:1;min-width:160px"><option value="pending" selected>Waiting for you</option><option value="approved,claimed">Approved / with a driver</option>
        <option value="collected">Collected / received</option><option value="declined,cancelled">Declined</option><option value="">All</option></select>
      <a class="btn ghost" href="../give/" target="_blank" rel="noopener">Open the public form</a></div></div><div id="olist"></div>`;
  let rows = [];
  const load = async () => {
    let q = sb.from('surplus_offers').select(OFFER_SELECT).order('created_at', { ascending: false }).limit(300);
    if ($('#of').value) q = q.in('status', $('#of').value.split(','));
    rows = must(await q); draw();
  };
  const draw = () => {
    const s = $('#oq').value.toLowerCase();
    const list = rows.filter(r => !s || [r.contact_name, r.business_name, r.postcode, r.ref].join(' ').toLowerCase().includes(s));
    $('#olist').innerHTML = `<div class="tablewrap"><table class="stack"><thead><tr><th>Received</th><th>From</th><th>What</th><th>How</th><th>Status</th></tr></thead><tbody>
      ${list.map(r => `<tr class="click" data-oid="${r.id}"><td data-l="Received">${esc(fmtDateTime(r.created_at))}<div class="muted small">${esc(r.ref)}</div></td>
        <td data-l="From"><b>${esc(r.business_name || r.contact_name)}</b><div class="muted small">${r.donor_type === 'business' ? 'Business' : 'Member of the public'}${r.postcode ? ' · ' + esc(r.postcode) : ''}</div></td>
        <td data-l="What">${(r.categories || []).map(c => `<span class="badge">${esc(OFFER_CAT[c] || c)}</span>`).join(' ')}<div class="muted small">${esc(String(r.description).slice(0, 90))}${r.photos?.length ? ' · 📷 ' + r.photos.length : ''}</div></td>
        <td data-l="How">${esc(offerWhen(r))}</td><td data-l="Status">${statusBadge(r.status)}<div class="muted small">${esc(offerStatus(r))}</div></td></tr>`).join('')
        || '<tr><td colspan="5" class="muted">Nothing here.</td></tr>'}</tbody></table></div>`;
    $$('[data-oid]').forEach(tr => tr.addEventListener('click', () => offerDrawer(Number(tr.dataset.oid), load)));
  };
  $('#of').addEventListener('change', load); $('#oq').addEventListener('input', draw);
  await load();
  // Totals for funders and reports
  const year = new Date().getFullYear(), month = isoDate(new Date()).slice(0, 7);
  const done = must(await sb.from('surplus_offers').select('collected_at, collected_kg').eq('status', 'collected').gte('collected_at', `${year}-01-01`));
  const m = done.filter(r => String(r.collected_at).slice(0, 7) === month), kg = a => a.reduce((t, r) => t + (Number(r.collected_kg) || 0), 0);
  $('#ostats').innerHTML = `<div class="stat dark"><b>${rows.filter(r => r.status === 'pending').length}</b><span>Waiting for you</span></div>
    <div class="stat"><b>${m.length}</b><span>Donations this month</span></div><div class="stat"><b>${kg(m).toFixed(0)} kg</b><span>Collected this month</span></div>
    <div class="stat"><b>${kg(done).toFixed(0)} kg</b><span>Collected in ${year}</span></div>`;
}

async function offerDrawer(id, reload) {
  const o = must(await sb.from('surplus_offers').select(OFFER_SELECT).eq('id', id).single());
  const [drivers, pics] = await Promise.all([rpc('admin_drivers').catch(() => []),
    o.photos?.length ? sb.storage.from('offers').createSignedUrls(o.photos, 3600).then(r => (r.data || []).map(x => x.signedUrl).filter(Boolean)) : []]);
  const driverSel = drivers.length ? `<select id="o_driver" style="max-width:260px">${drivers.map(d => `<option value="${esc(d.id)}" ${o.driver_id === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>`
    : '<span class="muted small">No approved drivers yet – approve someone for the "Collections driver" role.</span>';
  const collect = o.handover === 'collect';
  const actions = {
    pending: `${collect ? `<button class="btn primary" data-act="approve">Approve – send to all drivers</button>
        ${drivers.length ? `<div class="row" style="margin-top:8px">${driverSel}<button class="btn primary small" data-act="approve-driver">Approve and give to this driver</button></div>` : driverSel}`
      : '<button class="btn primary" data-act="approve">Approve – tell them to bring it in</button>'}`,
    approved: collect ? (drivers.length ? `<div class="row">${driverSel}<button class="btn ghost small" data-act="assign">Give to this driver</button></div>` : driverSel)
      + '<div class="row" style="margin-top:8px"><button class="btn ghost small" data-act="received">Mark as collected</button></div>'
      : '<button class="btn primary" data-act="received">Mark as received at the hub</button>',
    claimed: (drivers.length ? `<div class="row">${driverSel}<button class="btn ghost small" data-act="assign">Change driver</button></div>` : '')
      + '<div class="row" style="margin-top:8px"><button class="btn ghost small" data-act="received">Mark as collected</button></div>',
  }[o.status] || '';
  const canDecline = ['pending', 'approved', 'claimed'].includes(o.status);
  const body = openDrawer(`
    <div class="between"><div><h2 style="margin:0">${esc(o.business_name || o.contact_name)}</h2><div class="muted">${esc(o.ref)} · ${esc(fmtDateTime(o.created_at))}</div></div>${statusBadge(o.status)}</div>
    ${pics.length ? `<div class="row" style="margin-top:12px">${pics.map(u => `<a href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt="Photo of the offer" style="width:120px;height:120px;object-fit:cover;border-radius:10px;border:1px solid var(--line)"></a>`).join('')}</div>`
      : '<p class="muted small" style="margin-top:10px">No photos.</p>'}
    <div class="card" style="margin-top:12px">${kv([
      ['What', `${(o.categories || []).map(c => `<span class="badge">${esc(OFFER_CAT[c] || c)}</span>`).join(' ')}<div style="margin-top:6px">${esc(o.description)}</div>`],
      ['How much', esc(o.quantity || '')], ['Use-by', o.use_by ? esc(fmtLong(o.use_by)) : ''],
      ['How', esc(offerWhen(o))], ['Address', collect ? `${esc(o.address)}, ${esc(o.postcode)} · <a href="https://maps.google.com/?q=${encodeURIComponent((o.address || '') + ' ' + (o.postcode || ''))}" target="_blank" rel="noopener">Map</a>` : esc(o.postcode || '')],
      ['Contact', `${esc(o.contact_name)} · <a href="tel:${esc(o.phone)}">${esc(o.phone)}</a>${o.email ? ` · <a href="mailto:${esc(o.email)}">${esc(o.email)}</a>` : ''}`],
      ['From', o.donor_type === 'business' ? 'Business' : 'Member of the public'], ['Notes', esc(o.notes || '')],
      ['Status', esc(offerStatus(o))], ['Collected', o.collected_at ? esc(fmtDateTime(o.collected_at)) + (o.collected_kg != null ? ` · ${esc(o.collected_kg)} kg` : '') : ''],
      ['Declined because', esc(o.decline_reason || '')]])}</div>
    ${actions ? `<div class="card"><h3>What next?</h3>${actions}</div>` : ''}
    ${canDecline ? `<div class="card"><h3>Decline</h3><label for="o_reason">Reason (sent to them by email, if they gave one)</label>
      <input type="text" id="o_reason" maxlength="500" placeholder="e.g. We can't store furniture at the moment – thank you for thinking of us">
      <button class="btn ghost small" style="margin-top:8px" data-act="decline">Decline</button></div>` : ''}
    <div class="card"><label for="o_notes">Staff notes</label><textarea id="o_notes" maxlength="2000">${esc(o.staff_notes || '')}</textarea>
      <div class="row" style="margin-top:8px"><button class="btn ghost small" id="o_save">Save notes</button><button class="btn danger small" id="o_delete">Delete offer and photos</button></div></div>`);
  const act = (action, extra = {}) => async e => busy(e.currentTarget, async () => {
    try {
      await rpc('admin_review_offer', { p_id: id, p_action: action, p_driver: extra.driver ?? null, p_reason: extra.reason ?? null });
      toast({ approve: 'Approved – emails are on their way.', assign: 'Given to the driver.', decline: 'Declined.', received: 'Recorded – thank you!' }[action] || 'Done.');
      closeDrawer(); reload(); refreshCounts().then(drawTabs);
    } catch (err) { toast(err.message, true); }
  });
  $$('[data-act]', body).forEach(b => {
    const a = b.dataset.act;
    if (a === 'approve-driver') b.addEventListener('click', e => act('approve', { driver: $('#o_driver').value })(e));
    else if (a === 'assign') b.addEventListener('click', e => act('assign', { driver: $('#o_driver').value })(e));
    else if (a === 'decline') b.addEventListener('click', e => act('decline', { reason: $('#o_reason').value })(e));
    else b.addEventListener('click', act(a));
  });
  $('#o_save', body).addEventListener('click', e => busy(e.currentTarget, async () => {
    try { must(await sb.from('surplus_offers').update({ staff_notes: $('#o_notes').value, updated_at: new Date().toISOString() }).eq('id', id)); toast('Saved.'); } catch (err) { toast(err.message, true); }
  }));
  $('#o_delete', body).addEventListener('click', e => {
    if (!confirmInline(e.currentTarget, 'This deletes the offer and its photos for good.')) return;
    busy(e.currentTarget, async () => {
      try { if (o.photos?.length) await sb.storage.from('offers').remove(o.photos); must(await sb.from('surplus_offers').delete().eq('id', id)); toast('Deleted.'); closeDrawer(); reload(); }
      catch (err) { toast(err.message, true); }
    });
  });
}

// Signature from the foodbank form, drawn from numbers only
function sigSvg(g) {
  const w = Math.max(1, Number(g?.w) || 1), h = Math.max(1, Number(g?.h) || 1);
  const d = (Array.isArray(g?.s) ? g.s : []).map(st => {
    const n = (Array.isArray(st) ? st : []).map(Number).filter(Number.isFinite);
    let out = ''; for (let i = 0; i + 1 < n.length; i += 2) out += (i ? ' L' : 'M') + n[i] + ' ' + n[i + 1];
    return n.length === 2 ? out + ' l0.1 0' : out;
  }).join(' ');
  return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;max-width:420px;height:auto;border:1px solid var(--line);border-radius:8px;background:#fff" role="img" aria-label="Signature"><path d="${esc(d)}" fill="none" stroke="#111" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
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
    <div class="card"><h3>Signature</h3>${r.signature ? sigSvg(r.signature) : '<p class="muted">Sent before signatures were added – agreed by ticking the boxes.</p>'}
      <div class="muted small">${r.submitted_by === 'referrer' ? 'Signed by the referrer' : 'Signed by the client'} · ${esc(fmtDateTime(r.created_at))}. A signed PDF copy is emailed to the foodbank inbox.</div></div>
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

/* ---------------- Tasks ---------------- */
async function viewTasks() {
  const since = addDays(isoDate(new Date()), -7);
  const [tasks, routines, people, roles] = await Promise.all([
    sb.from('tasks').select('*, assignee:people!tasks_assigned_to_fkey(full_name), doer:people!tasks_done_by_fkey(full_name), role:roles(name)')
      .or(`status.in.(open,suggested),done_at.gte.${since}`).order('due_date').then(must),
    sb.from('routine_tasks').select('*').order('sort').then(must),
    sb.from('people').select('id,full_name').eq('status', 'approved').order('full_name').then(must),
    sb.from('roles').select('id,name').eq('active', true).order('sort').then(must)]);
  const forOf = t => t.assignee ? t.assignee.full_name : t.role ? 'Everyone on ' + t.role.name : 'Everyone';
  const row = t => `<div class="shift"><div>${t.priority === 'high' ? '<span class="badge red">Urgent</span> ' : ''}${t.source === 'ai' ? '<span class="badge teal">AI</span> ' : ''}<b>${esc(t.title)}</b>
      <div class="muted small">${esc(forOf(t))} · due ${esc(fmtDate(t.due_date))}${t.details ? ' · ' + esc(t.details) : ''}${t.status === 'done' ? ' · done by ' + esc(t.doer?.full_name || '') + (t.done_note ? ': “' + esc(t.done_note) + '”' : '') : ''}</div></div>
    <div class="row">${t.status === 'suggested' ? `<button class="btn small" data-t="${t.id}|open">Approve</button><button class="btn danger small" data-t="${t.id}|cancelled">Discard</button>`
      : t.status === 'open' ? `<button class="btn ghost small" data-t="${t.id}|done">Done</button><button class="btn danger small" data-t="${t.id}|cancelled">Cancel</button>` : statusBadge('done')}</div></div>`;
  const sug = tasks.filter(t => t.status === 'suggested'), open = tasks.filter(t => t.status === 'open'), done = tasks.filter(t => t.status === 'done');
  $('#view').innerHTML = `
    <form class="card" id="tf" novalidate><h2>New task</h2>
      <div class="grid2"><div><label for="t_title">Task</label><input type="text" id="t_title" maxlength="200" placeholder="e.g. Sort the Tesco delivery"></div>
        <div><label for="t_for">For</label><select id="t_for"><option value="">Everyone in that day</option>
          <optgroup label="Everyone on a role">${roles.map(r => `<option value="r${r.id}">${esc(r.name)}</option>`).join('')}</optgroup>
          <optgroup label="One person">${people.map(p => `<option value="p${p.id}">${esc(p.full_name)}</option>`).join('')}</optgroup></select></div></div>
      <label for="t_details">Details <span class="hint" style="display:inline">(optional)</span></label><textarea id="t_details" style="min-height:70px"></textarea>
      <div class="grid3"><div><label for="t_due">Date</label><input type="date" id="t_due" value="${isoDate(new Date())}"></div>
        <div><label for="t_pri">Priority</label><select id="t_pri"><option value="normal">Normal</option><option value="high">Urgent</option></select></div>
        <div><label>&nbsp;</label><button class="btn primary" type="submit" style="width:100%">Add task</button></div></div></form>
    ${sug.length ? `<div class="card"><h2>Suggested by AI – check before they go out</h2>${sug.map(row).join('')}</div>` : ''}
    <div class="card"><div class="between"><h2 style="margin:0">Open tasks (${open.length})</h2><button class="btn ghost small" id="aiBtn">✨ Suggest tasks with AI</button></div>${open.map(row).join('') || '<p class="muted">No open tasks.</p>'}</div>
    <div class="card"><h2>Done in the last 7 days</h2>${done.map(row).join('') || '<p class="muted">Nothing yet.</p>'}</div>
    <div class="card"><div class="between"><h2 style="margin:0">Every-shift tasks</h2><button class="btn ghost small" id="rAdd">Add</button></div>
      <p class="muted small">These appear automatically on the "Today" screen of everyone working that role on those days.</p>
      <div class="tablewrap"><table><thead><tr><th>Task</th><th>Role</th><th>Days</th><th>Active</th><th></th></tr></thead><tbody>
      ${routines.map(r => `<tr data-rt="${r.id}"><td><input type="text" data-k="title" value="${esc(r.title)}" style="min-width:220px"><input type="text" data-k="details" value="${esc(r.details || '')}" placeholder="Details (optional)" style="margin-top:6px;font-size:14px;min-height:38px"></td>
        <td><select data-k="role_id" style="min-width:140px"><option value="">Everyone</option>${roles.map(x => `<option value="${x.id}" ${r.role_id === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></td>
        <td style="white-space:nowrap">${[1, 2, 3, 4, 5, 6, 7].map(d => `<label style="display:inline-block;margin:0 2px;font-weight:500;font-size:13px;text-align:center"><input type="checkbox" data-day="${d}" ${r.days.includes(d) ? 'checked' : ''}><br>${DAY[d][0]}</label>`).join('')}</td>
        <td><input type="checkbox" data-k="active" ${r.active ? 'checked' : ''}></td><td><button class="btn small" data-rsave="${r.id}">Save</button></td></tr>`).join('')}</tbody></table></div></div>`;
  $('#tf').addEventListener('submit', e => { e.preventDefault(); busy(e.submitter, async () => {
    const title = $('#t_title').value.trim(), f = $('#t_for').value;
    if (title.length < 2) return toast('Please write the task.', true);
    try {
      must(await sb.from('tasks').insert({ title, details: $('#t_details').value.trim() || null, due_date: $('#t_due').value, priority: $('#t_pri').value,
        assigned_to: f.startsWith('p') ? f.slice(1) : null, role_id: f.startsWith('r') ? Number(f.slice(1)) : null, created_by: me.id }));
      toast('Task added.'); render();
    } catch (err) { toast(err.message, true); }
  }); });
  $$('[data-t]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    const [id, st] = b.dataset.t.split('|');
    try {
      if (st === 'done') await rpc('complete_task', { p_task_id: Number(id), p_done: true });
      else must(await sb.from('tasks').update({ status: st }).eq('id', Number(id)));
      toast('Saved.'); render();
    } catch (err) { toast(err.message, true); }
  }, '…')));
  $$('[data-rsave]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    const tr = b.closest('tr'), v = k => $(`[data-k=${k}]`, tr);
    try {
      must(await sb.from('routine_tasks').update({ title: v('title').value.trim(), details: v('details').value.trim() || null,
        role_id: v('role_id').value ? Number(v('role_id').value) : null, days: $$('[data-day]:checked', tr).map(i => Number(i.dataset.day)), active: v('active').checked }).eq('id', Number(b.dataset.rsave)));
      toast('Saved.');
    } catch (err) { toast(err.message, true); }
  }, '…')));
  $('#rAdd').addEventListener('click', e => busy(e.currentTarget, async () => {
    try { must(await sb.from('routine_tasks').insert({ title: 'New every-shift task', sort: routines.length + 1 })); render(); } catch (err) { toast(err.message, true); }
  }));
  $('#aiBtn').addEventListener('click', e => busy(e.currentTarget, async () => {
    try {
      const { data, error } = await sb.functions.invoke('suggest-tasks', { body: {} });
      if (error) throw new Error('AI suggestions are not set up yet (see the setup guide, phase 11).');
      toast(`${data?.added ?? 0} suggestions added – approve the ones you want.`); render();
    } catch (err) { toast(err.message, true); }
  }, 'Thinking…'));
}

/* ---------------- Certificates ---------------- */
async function viewCertificates() {
  const today = isoDate(new Date());
  const all = must(await sb.from('certificates').select('*, person:people!certificates_person_id_fkey(full_name)').order('created_at', { ascending: false }));
  const pending = all.filter(c => c.status === 'pending');
  const expiring = all.filter(c => c.status === 'verified' && c.expires_on && c.expires_on <= addDays(today, 60));
  const row = c => `<tr><td data-l="Person"><b>${esc(c.person?.full_name)}</b></td><td data-l="Certificate">${esc(c.cert_type)}<div class="muted small">${esc(c.issuer || '')}</div></td>
    <td data-l="Expires">${c.expires_on ? (c.expires_on < today ? '<span class="badge red">Expired</span> ' : '') + esc(fmtDate(c.expires_on)) : '—'}</td><td data-l="Status">${statusBadge(c.status)}</td>
    <td class="num">${c.file_path ? `<button class="btn ghost small" data-file="${esc(c.file_path)}">View</button> ` : ''}${c.status === 'pending' ? `<button class="btn small" data-cv="${c.id}|verified">Verify</button> <button class="btn danger small" data-cv="${c.id}|rejected">Reject</button>` : ''}</td></tr>`;
  const table = rows => rows.length ? `<div class="tablewrap"><table class="stack"><thead><tr><th>Person</th><th>Certificate</th><th>Expires</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table></div>` : '<p class="muted">None.</p>';
  $('#view').innerHTML = `<div class="card"><h2>Waiting to be checked (${pending.length})</h2>${table(pending)}</div>
    <div class="card"><h2>Expired or expiring in the next 60 days</h2>${table(expiring)}</div>
    <div class="card"><div class="between"><h2 style="margin:0">All certificates</h2><button class="btn ghost small" id="ccsv">Download CSV</button></div><div style="margin-top:10px">${table(all)}</div></div>`;
  $$('[data-file]').forEach(b => b.addEventListener('click', async () => {
    try { const d = must(await sb.storage.from('certificates').createSignedUrl(b.dataset.file, 120)); window.open(d.signedUrl, '_blank', 'noopener'); } catch (err) { toast(err.message, true); }
  }));
  $$('[data-cv]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    const [id, st] = b.dataset.cv.split('|');
    try { must(await sb.from('certificates').update({ status: st }).eq('id', Number(id))); toast(st === 'verified' ? 'Verified.' : 'Rejected.'); render(); } catch (err) { toast(err.message, true); }
  }, '…')));
  $('#ccsv').addEventListener('click', () => downloadCsv('certificates.csv', all.map(c => ({ person: c.person?.full_name, certificate: c.cert_type, issuer: c.issuer, issued: c.issued_on, expires: c.expires_on, status: c.status }))));
}

/* ---------------- News & team profiles ---------------- */
async function viewContent() {
  const pub = (bucket, path) => path ? sb.storage.from(bucket).getPublicUrl(path).data.publicUrl : '';
  const news = must(await sb.from('news').select('*, author:people!news_author_id_fkey(full_name)').order('created_at', { ascending: false }).limit(60));
  const team = must(await sb.from('team_profiles').select('*, person:people!team_profiles_person_id_fkey(full_name,status)').order('updated_at', { ascending: false }));
  const newsRow = n => `<div class="card" style="background:var(--bg)"><div class="between"><div><b>${esc(n.title)}</b> ${statusBadge(n.status)}<div class="muted small">by ${esc(n.author?.full_name || '—')} · ${esc(fmtDateTime(n.created_at))}</div></div>
      <div class="row">${n.status !== 'approved' ? `<button class="btn small" data-n="${n.id}|approved">Publish</button>` : `<button class="btn ghost small" data-n="${n.id}|rejected">Unpublish</button>`}
      ${n.status === 'pending' ? `<button class="btn danger small" data-n="${n.id}|rejected">Reject</button>` : ''}<button class="btn danger small" data-ndel="${n.id}">Delete</button></div></div>
    ${n.image_path ? `<img src="${esc(pub('news', n.image_path))}" alt="" style="max-width:240px;border-radius:10px;margin-top:10px">` : ''}<div style="margin-top:8px">${paras(n.body)}</div></div>`;
  const teamRow = t => `<div class="shift"><div class="row" style="flex-wrap:nowrap;align-items:flex-start">
      ${t.photo_path ? `<img src="${esc(pub('avatars', t.photo_path))}" alt="" style="width:56px;height:56px;border-radius:50%;object-fit:cover;flex:none">` : ''}
      <div><b>${esc(t.display_name)}</b> ${statusBadge(t.status)}<div class="muted small">${esc(t.job_title || '')} · ${esc(t.person?.full_name)}${t.consent_signature ? ' · consent signed “' + esc(t.consent_signature) + '”' : ''}</div><div class="small">${esc(t.bio || '')}</div></div></div>
    <div class="row">${t.status !== 'approved' && t.show_on_site ? `<button class="btn small" data-tp="${t.person_id}|approved">Approve</button>` : ''}${t.status === 'approved' || t.status === 'pending' ? `<button class="btn danger small" data-tp="${t.person_id}|rejected">${t.status === 'approved' ? 'Hide' : 'Reject'}</button>` : ''}</div></div>`;
  $('#view').innerHTML = `<div class="card"><h2>News waiting (${news.filter(n => n.status === 'pending').length})</h2>${news.filter(n => n.status === 'pending').map(newsRow).join('') || '<p class="muted">Nothing waiting.</p>'}</div>
    <div class="card"><h2>Meet the team profiles</h2><p class="muted small">Only approved profiles of active people, who signed their consent, appear on the website.</p>${team.map(teamRow).join('') || '<p class="muted">No profiles yet.</p>'}</div>
    <div class="card"><h2>Published and older news</h2>${news.filter(n => n.status !== 'pending').map(newsRow).join('') || '<p class="muted">None yet.</p>'}</div>`;
  $$('[data-n]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    const [id, st] = b.dataset.n.split('|');
    try { must(await sb.from('news').update({ status: st }).eq('id', Number(id))); toast(st === 'approved' ? 'Published on the website.' : 'Not shown on the website.'); render(); } catch (err) { toast(err.message, true); }
  }, '…')));
  $$('[data-ndel]').forEach(b => b.addEventListener('click', () => {
    if (!confirmInline(b, 'Delete this news item?')) return;
    busy(b, async () => { try { must(await sb.from('news').delete().eq('id', Number(b.dataset.ndel))); toast('Deleted.'); render(); } catch (err) { toast(err.message, true); } }, '…');
  }));
  $$('[data-tp]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    const [pid, st] = b.dataset.tp.split('|');
    try { must(await sb.from('team_profiles').update({ status: st }).eq('person_id', pid)); toast(st === 'approved' ? 'Profile is now on the website.' : 'Profile hidden.'); render(); } catch (err) { toast(err.message, true); }
  }, '…')));
}

/* ---------------- Home page: "New to Stafford?" section ---------------- */
function welcomeCard(s) {
  const w = s.welcome && typeof s.welcome === 'object' ? s.welcome : {};
  const tiles = Array.isArray(w.tiles) ? w.tiles : [];
  const langs = Array.isArray(w.languages) ? w.languages : [];
  const field = (id, label, v, area = false, hint = '') => `<div><label for="${id}">${label}${hint ? `<span class="hint">${hint}</span>` : ''}</label>${area
    ? `<textarea id="${id}" rows="3" dir="auto">${esc(v || '')}</textarea>` : `<input type="text" id="${id}" dir="auto" value="${esc(v || '')}">`}</div>`;
  return `<div class="card" id="welcomeCard"><div class="between"><h2 style="margin:0">Home page: “New to Stafford?” section</h2>
      <a class="small" target="_blank" rel="noopener" href="${esc((s.site_url || '').replace(/\/$/, ''))}/#welcome">See it on the website →</a></div>
    <p class="muted small">The welcome for refugees and people seeking asylum. Changes appear on the website as soon as you save.</p>
    <label class="opt" style="margin:10px 0 4px"><input type="checkbox" id="w_on" ${w.enabled === false ? '' : 'checked'}><span>Show this section on the home page</span></label>
    <div class="grid2">${field('w_kicker', 'Small heading', w.kicker)}${field('w_title', 'Title', w.title)}</div>
    ${field('w_lead', 'Introduction', w.lead, true)}
    <div class="grid3">${[0, 1, 2].map(i => `<div>${field(`w_t${i}t`, `Box ${i + 1}: title`, tiles[i]?.title)}${field(`w_t${i}x`, `Box ${i + 1}: text`, tiles[i]?.text, true, 'Leave both empty to hide this box.')}</div>`).join('')}</div>
    ${field('w_note', 'Note next to the buttons', w.note)}
    <h3 style="margin:18px 0 4px">In other languages</h3>
    <p class="muted small">Short welcome messages. Ask someone who speaks the language to check the text before saving. Empty rows are not shown.</p>
    ${[0, 1, 2, 3, 4, 5].map(i => `<div class="grid2" style="grid-template-columns:minmax(0,1fr) minmax(0,2.4fr)">${field(`w_l${i}n`, 'Language', langs[i]?.label)}${field(`w_l${i}x`, 'Text', langs[i]?.text, true)}</div>`).join('')}
    <button class="btn primary" id="w_save" style="margin-top:14px">Save section</button></div>`;
}

function bindWelcome() {
  $('#w_save').addEventListener('click', e => busy(e.currentTarget, async () => {
    const v = id => $('#' + id).value.trim();
    const welcome = {
      enabled: $('#w_on').checked, kicker: v('w_kicker'), title: v('w_title'), lead: v('w_lead'), note: v('w_note'),
      tiles: [0, 1, 2].map(i => ({ title: v(`w_t${i}t`), text: v(`w_t${i}x`) })),
      languages: [0, 1, 2, 3, 4, 5].map(i => ({ label: v(`w_l${i}n`), text: v(`w_l${i}x`) })).filter(l => l.text),
    };
    try {
      must(await sb.from('settings').update({ welcome, updated_at: new Date().toISOString() }).eq('id', 1));
      toast(welcome.enabled ? 'Saved – the section is shown on the home page.' : 'Saved – the section is hidden from the home page.');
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
      <div class="grid2"><div><label for="s_fbmail">Foodbank inbox (signed forms go here)</label><input type="email" id="s_fbmail" value="${esc(s.foodbank_email || '')}" placeholder="staffordfoodbank@staffordshirecommunityhub.org">
        <div class="muted small">Signed forms, induction records and their personal details are only sent to addresses on the hub's own domain.</div></div></div>
      ${'allow_self_referral' in s ? `<label class="opt" style="margin-top:12px"><input type="checkbox" id="s_selfref" ${s.allow_self_referral ? 'checked' : ''}><span>Allow people to refer themselves on the foodbank form (normally off – people go to Citizens Advice first, who refer them)</span></label>` : ''}
      ${'shift_reminders' in s ? `<label class="opt" style="margin-top:12px"><input type="checkbox" id="s_remind" ${s.shift_reminders ? 'checked' : ''}><span>Email each volunteer a reminder at 7am on the day of their shift (never includes the door code)</span></label>` : ''}
      ${'monthly_rota_email' in s ? `<label class="opt"><input type="checkbox" id="s_monthly" ${s.monthly_rota_email ? 'checked' : ''}><span>Once a month, before the month starts, email volunteers to book the coming month's days (with the days that still need help)</span></label>` : ''}
      ${'monthly_rota_day' in s ? `<div style="max-width:320px"><label for="s_rotaday">Send it on this day of the month (1–28)</label><input type="number" id="s_rotaday" min="1" max="28" value="${s.monthly_rota_day}"><div class="muted small">For example 25: on 25 December volunteers are asked to book January.</div></div>` : ''}
      <button class="btn primary" id="s_save" style="margin-top:14px">Save settings</button></div>

    ${welcomeCard(s)}

    <div class="card"><h2>QR code posters</h2>
      <p class="muted">Print these for the front door, the noticeboard and leaflets. Scanning opens the page straight away on any phone.</p>
      <div class="row"><a class="btn ghost" target="_blank" rel="noopener" href="../qr/?p=foodbank">Foodbank form poster</a>
        <a class="btn ghost" target="_blank" rel="noopener" href="../qr/?p=volunteer">Volunteer check-in poster</a>
        <a class="btn ghost" target="_blank" rel="noopener" href="../qr/?p=site">Website poster</a></div></div>

    <div class="card"><h2>Data protection (UK GDPR)</h2>
      <p class="muted small">How long records are kept. Older records are deleted automatically every night. Check these periods with Eileen and the Trussell Trust before changing them, and keep the privacy notice the same.</p>
      <div class="grid2"><div><label for="r_fb">Foodbank requests (months)</label><input type="number" id="r_fb" min="6" max="120" value="${s.foodbank_keep_months ?? 36}"></div>
        <div><label for="r_att">Check-ins and rota bookings (months)</label><input type="number" id="r_att" min="6" max="120" value="${s.attendance_keep_months ?? 36}"></div>
        <div><label for="r_rej">Applications turned down (months)</label><input type="number" id="r_rej" min="1" max="24" value="${s.rejected_keep_months ?? 6}"></div>
        <div><label for="r_rev">List people not seen for (months)</label><input type="number" id="r_rev" min="6" max="120" value="${s.leaver_review_months ?? 24}"></div></div>
      <div class="row" style="margin-top:12px"><button class="btn primary small" id="r_save">Save periods</button><button class="btn ghost small" id="r_run">Run clean-up now</button></div>
      <h3 style="margin-top:16px">People not seen for a long time</h3><div id="r_list" class="muted small">Loading…</div></div>

    <div class="card" id="impactCard"><h2>Impact numbers on the website</h2>
      <p class="muted small">The home page shows live totals: people fed, food parcels, kg of surplus saved, volunteer hours and donations. Everything recorded in this system is counted automatically. Add your figures from <b>before</b> the system here, once, for each year – they are added on top. When old records are deleted for data protection, their totals are kept, so the numbers never go down.</p>
      <div id="impactBody" class="muted small">Loading…</div></div>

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

  bindWelcome(s);
  $('#s_here').addEventListener('click', e => busy(e.currentTarget, async () => {
    try { const p = await locate(); $('#s_lat').value = p.lat.toFixed(6); $('#s_lng').value = p.lng.toFixed(6); toast(`Location found (accurate to about ${Math.round(p.acc)} m). Press Save.`); } catch (err) { toast(err.message, true); }
  }, 'Finding…'));
  $('#s_save').addEventListener('click', e => busy(e.currentTarget, async () => {
    try {
      must(await sb.from('settings').update({ hub_lat: Number($('#s_lat').value), hub_lng: Number($('#s_lng').value), checkin_radius_m: Number($('#s_rad').value),
        door_code_mode: $('#s_mode').value, door_code_manual: $('#s_code').value.trim() || null, site_url: $('#s_url').value.trim(),
        foodbank_max_visits: Number($('#s_max').value), foodbank_window_months: Number($('#s_win').value),
        admin_emails: $('#s_mail').value.split(',').map(x => x.trim()).filter(Boolean), foodbank_email: $('#s_fbmail').value.trim() || null, updated_at: new Date().toISOString(),
        ...($('#s_selfref') ? { allow_self_referral: $('#s_selfref').checked } : {}), ...($('#s_remind') ? { shift_reminders: $('#s_remind').checked } : {}), ...($('#s_monthly') ? { monthly_rota_email: $('#s_monthly').checked } : {}),
        ...($('#s_rotaday') ? { monthly_rota_day: Math.min(28, Math.max(1, Number($('#s_rotaday').value) || 25)) } : {}) }).eq('id', 1));
      toast('Settings saved.');
    } catch (err) { toast(err.message, true); }
  }));
  $('#r_save').addEventListener('click', e => busy(e.currentTarget, async () => {
    try {
      must(await sb.from('settings').update({ foodbank_keep_months: Number($('#r_fb').value), attendance_keep_months: Number($('#r_att').value),
        rejected_keep_months: Number($('#r_rej').value), leaver_review_months: Number($('#r_rev').value) }).eq('id', 1));
      toast('Saved.');
    } catch (err) { toast(/check/.test(err.message) ? 'Please use 6–120 months (1–24 for applications turned down).' : err.message, true); }
  }));
  $('#r_run').addEventListener('click', e => busy(e.currentTarget, async () => {
    try { const r = await rpc('purge_expired_data'); toast(`Done: ${r.foodbank_requests} foodbank requests, ${r.attendance} check-ins, ${r.bookings} bookings and ${r.rejected_applications} old applications deleted.`); } catch (err) { toast(err.message, true); }
  }));
  rpc('admin_retention_review').then(list => {
    $('#r_list').innerHTML = list.length ? list.map(x => `<div class="shift"><div><b>${esc(x.name)}</b> ${statusBadge(x.status)}<div class="muted small">Last seen ${esc(fmtDate(x.last_seen))}</div></div>
      <button class="btn ghost small" data-rperson="${esc(x.id)}">Open</button></div>`).join('') + '<p class="small">Ask each person if they still want to volunteer. If not, delete their record from their page (unless you must keep it).</p>'
      : 'Nobody – all records are in use.';
    $$('[data-rperson]').forEach(b => b.addEventListener('click', () => personDrawer(b.dataset.rperson)));
  }).catch(err => { $('#r_list').textContent = /admin_retention_review/.test(err.message) ? 'Run supabase/migrations/012_data_retention.sql in Supabase to turn this on.' : err.message; });
  loadImpact(s);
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
        if (!text || options.length < 2 || !(answer >= 0 && answer < options.length)) throw new Error(`Question ${i + 1}: add the question, at least 2 answers, and the number of the correct one. (Sections with no questions are "read and sign".)`);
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
