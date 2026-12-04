// Volunteer portal: join → approval → application → induction → book shifts → check in/out
import { sb, $, $$, esc, rpc, must, toast, say, busy, configured, fmtDate, fmtLong, fmtTime, fmtDateTime, isoDate, addDays, locate, paras } from './lib.js';
import { sigPad, sigPadHtml } from './sigpad.js';
import { SITE_URL } from './config.js';

const msg = $('#msg');
// From the SCH Volunteer Agreement: "Skills/Training/Volunteering I would like"
const INTERESTS = ['Workshop training', 'Food sorting', 'Learn to sell online', 'Horticulture / community gardening', 'Reception / office duties',
  'Shop / larder work', 'Arts and crafts', 'Charity shop work', 'Upcycling / recycling furniture', 'Creative redistribution', 'Employability skills'];
let state = null, tab = 'home', rota = [], induction = [], openModule = null, uid = null;
if (!configured) $('#notConnected').hidden = false;

/* ---------------- Sign in / join ---------------- */
function setAuthTab(t) {
  $$('[data-auth]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.auth === t)));
  $('#signinForm').hidden = t !== 'signin'; $('#joinForm').hidden = t !== 'join'; say(msg, '');
}
$$('[data-auth]').forEach(b => b.addEventListener('click', () => setAuthTab(b.dataset.auth)));

async function loadRoleOptions() {
  if (!configured) return;
  const { data } = await sb.from('roles').select('id,name,description').eq('active', true).order('sort');
  $('#roleOpts').innerHTML = (data || []).map(r =>
    `<label class="opt"><input type="checkbox" name="role" value="${r.id}"><span>${esc(r.name)}</span></label>`).join('');
}

$('#signinForm').addEventListener('submit', async e => {
  e.preventDefault();
  await busy(e.submitter, async () => {
    try {
      must(await sb.auth.signInWithPassword({ email: $('#si_email').value.trim(), password: $('#si_pw').value }));
      await start();
    } catch (err) { say(msg, err.message === 'Invalid login credentials' ? 'Wrong email or password.' : err.message); }
  });
});

$('#forgot').addEventListener('click', async () => {
  const email = $('#si_email').value.trim();
  if (!email) return say(msg, 'Type your email above first, then tap "Forgotten your password?" again.', 'info');
  try {
    must(await sb.auth.resetPasswordForEmail(email, { redirectTo: SITE_URL + '/volunteer/' }));
    say(msg, 'If that email is registered, we have sent a link to reset your password.', 'ok');
  } catch (err) { say(msg, err.message); }
});

$('#joinForm').addEventListener('submit', async e => {
  e.preventDefault();
  const v = { name: $('#j_name').value.trim(), phone: $('#j_phone').value.trim(), email: $('#j_email').value.trim(), pw: $('#j_pw').value,
    roles: $$('#roleOpts input:checked').map(i => Number(i.value)), consent: $('#j_consent').checked };
  const bad = [];
  if (v.name.length < 2) bad.push('name');
  if (v.phone.replace(/\D/g, '').length < 10) bad.push('phone');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) bad.push('email');
  if (v.pw.length < 8) bad.push('pw');
  if (!v.roles.length) bad.push('roles');
  if (!v.consent) bad.push('consent');
  $$('#joinForm .field').forEach(el => el.classList.toggle('bad', bad.includes(el.dataset.f)));
  if (bad.length) return say(msg, 'Please check the highlighted fields.');
  await busy(e.submitter, async () => {
    try {
      const data = must(await sb.auth.signUp({ email: v.email, password: v.pw,
        options: { emailRedirectTo: SITE_URL + '/volunteer/', data: { full_name: v.name, phone: v.phone, role_ids: v.roles } } }));
      if (data.session) { await finishRegistration(); await start(); }
      else {
        $('#auth').hidden = true;
        say(msg, 'Nearly done! We have sent you an email. Please open it and tap the link to confirm your address, then sign in here.', 'ok');
      }
    } catch (err) { say(msg, /already registered/i.test(err.message) ? 'That email is already registered. Please sign in instead.' : err.message); }
  });
});

// The details typed on the join form are kept with the account until the first sign-in
async function finishRegistration() {
  const { data: { user } } = await sb.auth.getUser();
  const m = user?.user_metadata || {};
  await rpc('register_person', { p_full_name: m.full_name || '', p_phone: m.phone || '', p_role_ids: m.role_ids || [] });
}

$('#newPwForm').addEventListener('submit', async e => {
  e.preventDefault();
  const pw = $('#np').value;
  if (pw.length < 8) return say(msg, 'Your password needs at least 8 characters.');
  try { must(await sb.auth.updateUser({ password: pw })); $('#newPwForm').hidden = true; say(msg, 'Password saved.', 'ok'); await start(); }
  catch (err) { say(msg, err.message); }
});

sb.auth.onAuthStateChange(ev => { if (ev === 'PASSWORD_RECOVERY') { $('#auth').hidden = true; $('#app').hidden = true; $('#newPwForm').hidden = false; } });

$('#signOut').addEventListener('click', async () => { await sb.auth.signOut(); location.reload(); });
document.addEventListener('click', e => {
  if (e.target.id !== 'myData') return;
  busy(e.target, async () => {
    try {
      const { data: { user } } = await sb.auth.getUser();
      const d = await rpc('export_person', { p_id: user.id });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }));
      a.download = 'my-information-staffordshire-community-hub.json'; document.body.append(a); a.click(); a.remove();
      toast('Downloaded.');
    } catch (err) { toast(err.message, true); }
  });
});

/* ---------------- Main flow ---------------- */
async function start() {
  if (!configured) { $('#auth').hidden = false; return; }
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { $('#auth').hidden = false; $('#app').hidden = true; await loadRoleOptions(); return; }
  try {
    state = await rpc('my_state');
    if (!state.registered) { await finishRegistration(); state = await rpc('my_state'); }
  } catch (err) { say(msg, err.message); $('#auth').hidden = false; return; }
  uid = session.user.id;
  $('#auth').hidden = true; $('#app').hidden = false; $('#signOut').hidden = false;
  $('#who').innerHTML = esc(state.person.full_name) + '<br><span class="small">' + esc(state.roles.filter(r => r.status === 'approved').map(r => r.name).join(', ')) + '</span>';
  render();
}

function render() {
  const p = state.person;
  if (p.status === 'pending') return renderPending();
  if (p.status !== 'approved') {
    $('#app').innerHTML = `<div class="card"><h1>Your account is not active</h1><p class="muted" style="margin-top:8px">Please speak to a manager at the hub.</p></div>`;
    return;
  }
  const tabs = [['home', 'Today'], ['checkin', 'Check in'], ['rota', 'Book shifts'], ...(isDriver() ? [['collections', 'Collections']] : []),
    ['induction', 'Induction'], ['certs', 'Certificates'], ['profile', 'Team profile'], ['news', 'Write news'], ['details', 'My details']];
  $('#app').innerHTML = `<div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}" aria-selected="${tab === k}">${l}</button>`).join('')}</div><div id="view"></div>`;
  $$('[data-tab]').forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; say(msg, ''); render(); }));
  ({ home: viewHome, rota: viewRota, checkin: viewCheckin, induction: viewInduction, details: viewDetails, certs: viewCerts, profile: viewProfile, news: viewNews,
     collections: viewCollections })[tab]();
}

function renderPending() {
  $('#app').innerHTML = `<div class="card">
    <span class="badge amber">Waiting for approval</span>
    <h1 style="margin-top:10px">Thank you for joining, ${esc(state.person.full_name.split(' ')[0])}!</h1>
    <p class="muted" style="margin-top:8px">A manager will look at your request soon. We'll email you when you're approved – then you can complete your details, do the short online induction and book your shifts.</p>
    <h3 style="margin-top:16px">Roles you asked for</h3>
    <div class="row">${state.roles.map(r => `<span class="badge teal">${esc(r.name)}</span>`).join('')}</div>
  </div>`;
}

/* ---------- Home ---------- */
function viewHome() {
  const p = state.person, ind = state.induction;
  const s1 = !!p.application_completed_at, s2 = !!p.induction_completed_at, s3 = state.can_book;
  const now = !s1 ? 1 : !s2 ? 2 : 3;
  const step = (n, done, title, text, btn, go) => `<div class="step ${done ? 'done' : ''} ${now === n && !done ? 'now' : ''}">
    <span class="dot">${done ? '✓' : n}</span><div><b>${title}</b><div class="muted small">${text}</div></div>
    ${!done && now === n ? `<button class="btn primary small" data-go="${go}">${btn}</button>` : ''}</div>`;
  $('#view').innerHTML = `
    ${!s3 ? `<div class="card"><h2>Get ready to volunteer</h2><div class="steps">
      ${step(1, s1, 'Your details', 'Emergency contact, DBS and a few more details.', 'Fill in', 'details')}
      ${step(2, s2, 'Online induction', `${ind.passed} of ${ind.required} sections done.`, 'Start', 'induction')}
      ${step(3, s3, 'Book your first shift', 'Choose the days that suit you.', 'Book', 'rota')}
    </div></div>` : ''}
    ${s3 ? '<div id="todayBox"><div class="card muted">Loading today…</div></div>' : ''}
    <div class="stats">
      <div class="stat dark"><b>${Number(state.month_hours || 0).toFixed(1)}</b><span>Hours this month</span></div>
      <div class="stat"><b>${state.roles.filter(r => r.status === 'approved').length}</b><span>Approved roles</span></div>
    </div>
    <div class="card"><div class="between"><h2 style="margin:0">Your next shifts</h2>${s3 ? '<button class="btn ghost small" data-go="rota">Book more</button>' : ''}</div><div id="nextShifts" class="muted" style="margin-top:10px">Loading…</div></div>
    ${state.roles.some(r => r.status === 'requested') ? `<div class="msg info">Waiting for approval: ${esc(state.roles.filter(r => r.status === 'requested').map(r => r.name).join(', '))}</div>` : ''}`;
  bindGo();
  if (s3) loadToday();
  loadRota().then(() => {
    const mine = rota.filter(x => x.mine).slice(0, 5);
    $('#nextShifts').innerHTML = mine.length ? mine.map(x => `<div class="shift"><div><b>${esc(fmtLong(x.date))}</b><div class="muted small">${esc(x.role)} · ${esc(x.start)}–${esc(x.end)}</div></div><span class="badge green">Booked</span></div>`).join('')
      : (s3 ? 'No shifts booked yet.' : 'Complete the steps above to start booking.');
  }).catch(() => { $('#nextShifts').textContent = 'No shifts booked yet.'; });
}
/* ---------- Collections (volunteers with the Collections driver role) ---------- */
const isDriver = () => !!state?.person?.induction_completed_at && state.roles.some(r => r.name === 'Collections driver' && r.status === 'approved');
const CAT = { tins: 'Tins and dry food', fresh: 'Fruit and veg', bakery: 'Bakery', chilled: 'Chilled', frozen: 'Frozen', clothes: 'Clothes', bedding: 'Bedding',
  toiletries: 'Toiletries', household: 'Household', furniture: 'Furniture', baby: 'Baby things', other: 'Other' };
const ampm = t => { const [h, m] = String(t || '').split(':').map(Number); return Number.isFinite(h) ? (h % 12 || 12) + (m ? ':' + String(m).padStart(2, '0') : '') + (h >= 12 ? 'pm' : 'am') : ''; };
async function photoUrls(paths) {
  if (!paths?.length) return [];
  const { data } = await sb.storage.from('offers').createSignedUrls(paths, 3600);
  return (data || []).map(x => x.signedUrl).filter(Boolean);
}
async function offerCard(o, mine) {
  const pics = await photoUrls(o.photos);
  return `<div class="card" data-offer="${o.id}">
    <div class="between"><div><b>${esc(o.donor)}</b> <span class="muted small">${esc(o.ref)}</span></div>
      <span class="badge ${mine ? 'green' : 'teal'}">${esc(fmtLong(o.date))} · ${esc(ampm(o.from))}–${esc(ampm(o.to))}</span></div>
    <p style="margin:8px 0 4px">${esc(o.description)}</p>
    <div class="row">${(o.categories || []).map(c => `<span class="badge">${esc(CAT[c] || c)}</span>`).join('')}${o.quantity ? `<span class="muted small">${esc(o.quantity)}</span>` : ''}</div>
    ${o.use_by ? `<p class="small" style="margin:6px 0 0;color:var(--red)">Use by ${esc(fmtLong(o.use_by))}</p>` : ''}
    ${pics.length ? `<div class="row" style="margin-top:8px">${pics.map(u => `<a href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt="Photo of the donation" style="width:84px;height:84px;object-fit:cover;border-radius:8px;border:1px solid var(--line)"></a>`).join('')}</div>` : ''}
    ${mine ? `<div class="kv" style="margin-top:10px"><dt>Contact</dt><dd>${esc(o.contact)} · <a href="tel:${esc(o.phone)}">${esc(o.phone)}</a></dd>
        <dt>Address</dt><dd>${esc(o.address)}, ${esc(o.postcode)} · <a href="https://maps.google.com/?q=${encodeURIComponent(o.address + ' ' + o.postcode)}" target="_blank" rel="noopener">Map</a></dd>
        ${o.notes ? `<dt>Notes</dt><dd>${esc(o.notes)}</dd>` : ''}</div>
      <div class="row" style="margin-top:12px"><input type="number" min="0" max="5000" step="0.1" placeholder="Weight kg (optional)" data-kg style="max-width:190px">
        <button class="btn primary small" data-collected>Collected</button><button class="btn ghost small" data-release>I can't go – give it back</button></div>`
    : `<p class="muted small" style="margin:8px 0 0">Area: <b>${esc(o.area)}</b> – you'll see the full address and phone when you take it.</p>
      <div class="row" style="margin-top:10px"><button class="btn primary small" data-claim>I'll collect this</button></div>`}
  </div>`;
}
async function viewCollections() {
  $('#view').innerHTML = '<div class="card muted">Loading collections…</div>';
  let d;
  try { d = await rpc('driver_offers'); } catch (err) { $('#view').innerHTML = `<div class="msg err">${esc(err.message)}</div>`; return; }
  $('#view').innerHTML = `
    <div class="card"><h2>Your collections</h2>${d.mine.length ? '' : '<p class="muted">None yet – choose one below.</p>'}</div>
    <div id="mineList">${(await Promise.all(d.mine.map(o => offerCard(o, true)))).join('')}</div>
    <div class="card"><h2>Waiting for a driver</h2>${d.open.length ? '' : '<p class="muted">Nothing waiting right now. We email you when something new is approved.</p>'}</div>
    <div id="openList">${(await Promise.all(d.open.map(o => offerCard(o, false)))).join('')}</div>
    <p class="muted small">Driving for the hub: carry your licence, and tell your car insurer that you volunteer as a driver (most insurers cover this at no extra cost). Keep chilled and frozen food cool, and bring it to the hub straight away.</p>`;
  $$('[data-offer]').forEach(card => {
    const id = Number(card.dataset.offer);
    card.querySelector('[data-claim]')?.addEventListener('click', e => busy(e.currentTarget, async () => {
      try { await rpc('claim_surplus_offer', { p_id: id }); toast('It\'s yours – the address and phone are now shown.'); viewCollections(); } catch (err) { toast(err.message, true); viewCollections(); }
    }));
    card.querySelector('[data-release]')?.addEventListener('click', e => busy(e.currentTarget, async () => {
      try { await rpc('release_surplus_offer', { p_id: id }); toast('Given back – another driver can take it.'); viewCollections(); } catch (err) { toast(err.message, true); }
    }));
    card.querySelector('[data-collected]')?.addEventListener('click', e => busy(e.currentTarget, async () => {
      const kg = card.querySelector('[data-kg]').value;
      try { await rpc('collect_surplus_offer', { p_id: id, p_kg: kg === '' ? null : Number(kg) }); toast('Thank you! Recorded as collected.'); viewCollections(); } catch (err) { toast(err.message, true); }
    }));
  });
}

/* ---------- Today: tasks, routines, who's in ---------- */
async function loadToday() {
  let t;
  try { t = await rpc('my_today'); } catch (err) { $('#todayBox').innerHTML = ''; return; }
  const a = state.today.attendance;
  const item = (kind, x) => `<label class="opt" style="margin-bottom:8px"><input type="checkbox" data-${kind}="${x.id}" ${x.done ? 'checked' : ''}>
    <span style="align-items:flex-start;flex-wrap:wrap"><span style="flex:1;min-width:0">${x.priority === 'high' ? '<span class="badge red">Urgent</span> ' : ''}${x.overdue ? '<span class="badge amber">Overdue</span> ' : ''}<b>${esc(x.title)}</b>
      ${x.details ? `<span class="muted small" style="display:block">${esc(x.details)}</span>` : ''}
      <span class="muted small" style="display:block">For ${esc(x.for)}${x.done && x.done_by ? ' · done by ' + esc(x.done_by) : ''}</span></span></span></label>`;
  const open = t.tasks.filter(x => !x.done).length + t.routines.filter(x => !x.done).length;
  $('#todayBox').innerHTML = `<div class="card">
    <div class="between"><div><h2 style="margin:0">Your day</h2><div class="muted small">${esc(fmtLong(t.date))}${t.roles.length ? ' · ' + esc(t.roles.join(', ')) : ''}</div></div>
      ${a ? `<span class="badge green">Checked in ${esc(fmtTime(a.check_in))}</span>` : '<button class="btn primary small" data-go="checkin">Check in</button>'}</div>
    ${t.tasks.length + t.routines.length ? `<p class="muted small" style="margin:12px 0 8px">${open ? open + ' to do' : 'All done – thank you! 🎉'}</p>
      ${t.tasks.map(x => item('task', x)).join('')}${t.routines.length ? '<span class="lab">Every shift</span>' + t.routines.map(x => item('routine', x)).join('') : ''}`
      : '<p class="muted" style="margin-top:12px">No tasks for you today. Ask the manager on duty where help is needed.</p>'}
    ${t.team_today.length ? `<p class="small" style="margin:12px 0 0"><b>Also in today:</b> ${esc(t.team_today.join(', '))}</p>` : ''}</div>`;
  bindGo();
  $$('#todayBox [data-task]').forEach(c => c.addEventListener('change', async () => {
    try { await rpc('complete_task', { p_task_id: Number(c.dataset.task), p_done: c.checked }); toast(c.checked ? 'Done – thank you!' : 'Marked as not done.'); loadToday(); }
    catch (err) { c.checked = !c.checked; toast(err.message, true); }
  }));
  $$('#todayBox [data-routine]').forEach(c => c.addEventListener('change', async () => {
    try { await rpc('complete_routine', { p_routine_id: Number(c.dataset.routine), p_done: c.checked }); toast(c.checked ? 'Done – thank you!' : 'Marked as not done.'); loadToday(); }
    catch (err) { c.checked = !c.checked; toast(err.message, true); }
  }));
}

/* ---------- Files ---------- */
const MAX_MB = 5;
async function uploadFile(bucket, file) {
  if (!file) return null;
  if (file.size > MAX_MB * 1024 * 1024) throw new Error(`The file is too big (max ${MAX_MB} MB).`);
  if (!/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(file.type)) throw new Error('Please choose a photo (JPG/PNG) or a PDF.');
  const ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5);
  const path = `${uid}/${Date.now()}.${ext}`;
  must(await sb.storage.from(bucket).upload(path, file, { upsert: false, contentType: file.type }));
  return path;
}
const publicUrl = (bucket, path) => path ? sb.storage.from(bucket).getPublicUrl(path).data.publicUrl : '';

/* ---------- Certificates ---------- */
const CERT_TYPES = ['Food Hygiene Level 2', 'Food Hygiene Level 3', 'Emergency First Aid at Work', 'First Aid at Work', 'DBS certificate', 'Safeguarding',
  'Fire Marshal', 'Manual Handling', 'Mental Health First Aid', 'Other'];
async function viewCerts() {
  const list = must(await sb.from('certificates').select('*').order('created_at', { ascending: false }));
  const hub = must(await sb.from('volunteer_certificates').select('cert_no,issued_at,verify_code,revoked').eq('revoked', false).order('issued_at', { ascending: false }));
  const today = isoDate(new Date());
  $('#view').innerHTML = `${hub.length ? `<div class="card" style="border-left:5px solid var(--teal)"><h2>Your volunteer certificates 🎉</h2>
      <p class="muted">Issued by Staffordshire Community Hub. Open one to print it or save it as a PDF. Share the link with employers – they can check it is genuine.</p>
      ${hub.map(c => `<div class="shift"><div><b>Certificate of Volunteering</b><div class="muted small">${esc(c.cert_no)} · issued ${esc(fmtDate(c.issued_at.slice(0, 10)))}</div></div>
        <a class="btn primary small" target="_blank" rel="noopener" href="../certificate/?c=${esc(c.verify_code)}">Open</a></div>`).join('')}</div>` : ''}
    <div class="card"><h2>Your training certificates</h2>
    ${list.length ? list.map(c => {
      const exp = c.expires_on && c.expires_on < today, soon = c.expires_on && !exp && c.expires_on <= addDays(today, 30);
      return `<div class="shift"><div><b>${esc(c.cert_type)}</b> ${c.status === 'verified' ? '<span class="badge green">Checked</span>' : c.status === 'rejected' ? '<span class="badge red">Not accepted</span>' : '<span class="badge amber">Waiting for check</span>'}
        ${exp ? '<span class="badge red">Expired</span>' : soon ? '<span class="badge amber">Expires soon</span>' : ''}
        <div class="muted small">${[c.issuer, c.issued_on && 'issued ' + fmtDate(c.issued_on), c.expires_on && 'expires ' + fmtDate(c.expires_on)].filter(Boolean).map(esc).join(' · ')}${c.admin_note ? '<br>Note: ' + esc(c.admin_note) : ''}</div></div>
        <div class="row">${c.file_path ? `<button class="btn ghost small" data-view="${esc(c.file_path)}">View</button>` : ''}${c.status === 'pending' ? `<button class="btn danger small" data-del="${c.id}">Delete</button>` : ''}</div></div>`;
    }).join('') : '<p class="muted">No certificates yet.</p>'}</div>
    <form class="card" id="certF" novalidate><h2>Add a certificate</h2>
      <div class="grid2"><div><label for="c_type">Type</label><select id="c_type">${CERT_TYPES.map(t => `<option>${esc(t)}</option>`).join('')}</select></div>
        <div><label for="c_other">If other, what?</label><input type="text" id="c_other" maxlength="100"></div></div>
      <div class="grid3"><div><label for="c_issuer">Issued by</label><input type="text" id="c_issuer" maxlength="100"></div>
        <div><label for="c_issued">Date issued</label><input type="date" id="c_issued"></div><div><label for="c_exp">Expiry date</label><input type="date" id="c_exp"></div></div>
      <label for="c_file">Photo or PDF of the certificate <span class="hint" style="display:inline">(max ${MAX_MB} MB)</span></label><input type="file" id="c_file" accept="image/*,application/pdf">
      <p class="muted small">Only you and the managers can see this file.</p>
      <button class="btn primary block" type="submit">Upload certificate</button></form>`;
  $$('[data-view]').forEach(b => b.addEventListener('click', async () => {
    try { const d = must(await sb.storage.from('certificates').createSignedUrl(b.dataset.view, 120)); window.open(d.signedUrl, '_blank', 'noopener'); } catch (err) { toast(err.message, true); }
  }));
  $$('[data-del]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    try { must(await sb.from('certificates').delete().eq('id', Number(b.dataset.del))); toast('Deleted.'); viewCerts(); } catch (err) { toast(err.message, true); }
  }, '…')));
  $('#certF').addEventListener('submit', e => { e.preventDefault(); busy(e.submitter, async () => {
    try {
      const type = $('#c_type').value === 'Other' ? $('#c_other').value.trim() : $('#c_type').value;
      if (type.length < 2) throw new Error('Please say what the certificate is.');
      const file = $('#c_file').files[0]; if (!file) throw new Error('Please choose the photo or PDF of the certificate.');
      const path = await uploadFile('certificates', file);
      must(await sb.from('certificates').insert({ person_id: uid, cert_type: type, issuer: $('#c_issuer').value.trim() || null,
        issued_on: $('#c_issued').value || null, expires_on: $('#c_exp').value || null, file_path: path }));
      toast('Uploaded – a manager will check it.'); viewCerts();
    } catch (err) { say(msg, err.message); }
  }); });
}

/* ---------- Team profile (Meet the team) ---------- */
async function viewProfile() {
  const p = must(await sb.from('team_profiles').select('*').eq('person_id', uid).maybeSingle()) || {};
  const st = { draft: ['', 'Not on the website'], pending: ['amber', 'Waiting for approval'], approved: ['green', 'On the website'], rejected: ['red', 'Not approved'] }[p.status || 'draft'];
  $('#view').innerHTML = `<form class="card" id="tp" novalidate>
    <div class="between"><h2 style="margin:0">Meet the team</h2><span class="badge ${st[0]}">${st[1]}</span></div>
    <p class="muted">Introduce yourself on the hub's website. You decide what is shown, and nothing appears until you give permission and a manager approves it.</p>
    ${p.admin_note ? `<div class="msg warn">Manager's note: ${esc(p.admin_note)}</div>` : ''}
    <div class="row" style="align-items:center;gap:16px;margin-top:6px">
      <img id="tp_img" alt="" src="${esc(publicUrl('avatars', p.photo_path))}" style="width:88px;height:88px;border-radius:50%;object-fit:cover;background:var(--bg);${p.photo_path ? '' : 'display:none'}">
      <div><label for="tp_file" style="margin-top:0">Photo <span class="hint" style="display:inline">(optional)</span></label><input type="file" id="tp_file" accept="image/*"></div></div>
    <div class="grid2"><div><label for="tp_name">Name to show</label><input type="text" id="tp_name" maxlength="80" value="${esc(p.display_name || state.person.full_name.split(' ')[0])}"></div>
      <div><label for="tp_title">What you do</label><input type="text" id="tp_title" maxlength="80" value="${esc(p.job_title || '')}" placeholder="e.g. Foodbank volunteer"></div></div>
    <label for="tp_bio">A few words about you <span class="hint" style="display:inline">(max 600 characters)</span></label>
    <textarea id="tp_bio" maxlength="600" placeholder="Why you volunteer, what you enjoy, a fun fact…">${esc(p.bio || '')}</textarea>
    <label class="opt" style="margin-top:14px"><input type="checkbox" id="tp_show" ${p.show_on_site ? 'checked' : ''}><span>Show my profile on the Staffordshire Community Hub website</span></label>
    <div id="tp_consent" class="${p.show_on_site ? '' : 'reveal'}" style="margin-top:10px">
      <p class="small muted">I give permission for my name, photo and the text above to be published on the hub's website. I can change or remove it at any time from this page.</p>
      <label for="tp_sig">Signature: type your full name</label><input type="text" id="tp_sig" value="${esc(p.consent_signature || '')}"></div>
    <button class="btn primary block" type="submit" style="margin-top:16px">Save</button></form>`;
  let photo = p.photo_path || '';
  $('#tp_show').addEventListener('change', e => $('#tp_consent').classList.toggle('reveal', !e.target.checked));
  $('#tp_file').addEventListener('change', async e => {
    try { photo = await uploadFile('avatars', e.target.files[0]); $('#tp_img').src = publicUrl('avatars', photo); $('#tp_img').style.display = ''; toast('Photo added. Press Save.'); }
    catch (err) { toast(err.message, true); }
  });
  $('#tp').addEventListener('submit', e => { e.preventDefault(); busy(e.submitter, async () => {
    try {
      const r = await rpc('save_team_profile', { p: { display_name: $('#tp_name').value, job_title: $('#tp_title').value, bio: $('#tp_bio').value,
        photo_path: photo, show_on_site: $('#tp_show').checked, consent_signature: $('#tp_sig').value } });
      toast(r.status === 'pending' ? 'Saved – a manager will approve it before it appears.' : 'Saved. It is not shown on the website.'); viewProfile();
    } catch (err) { say(msg, err.message); }
  }); });
}

/* ---------- News ---------- */
async function viewNews() {
  const mine = must(await sb.from('news').select('*').eq('author_id', uid).order('created_at', { ascending: false }));
  $('#view').innerHTML = `<form class="card" id="nf" novalidate><h2>Share some news</h2>
    <p class="muted">An event, a big donation, a thank-you, a success story… A manager will check it before it appears on the website. Never include visitors' names or photos without their permission.</p>
    <label for="n_title">Headline</label><input type="text" id="n_title" maxlength="140">
    <label for="n_body">Story</label><textarea id="n_body" maxlength="4000" style="min-height:150px"></textarea>
    <label for="n_img">Photo <span class="hint" style="display:inline">(optional)</span></label><input type="file" id="n_img" accept="image/*">
    <button class="btn primary block" type="submit" style="margin-top:14px">Send for approval</button></form>
    <div class="card"><h2>Your news</h2>${mine.length ? mine.map(n => `<div class="shift"><div><b>${esc(n.title)}</b><div class="muted small">${esc(fmtDate(n.created_at.slice(0, 10)))}${n.admin_note ? ' · ' + esc(n.admin_note) : ''}</div></div>
      ${n.status === 'approved' ? '<span class="badge green">Published</span>' : n.status === 'rejected' ? '<span class="badge red">Not published</span>' : '<span class="badge amber">Waiting</span>'}</div>`).join('') : '<p class="muted">Nothing yet.</p>'}</div>`;
  $('#nf').addEventListener('submit', e => { e.preventDefault(); busy(e.submitter, async () => {
    try {
      const title = $('#n_title').value.trim(), body = $('#n_body').value.trim();
      if (title.length < 3 || body.length < 10) throw new Error('Please write a headline and a few sentences.');
      const image_path = await uploadFile('news', $('#n_img').files[0]);
      must(await sb.from('news').insert({ title, body, image_path, author_id: uid }));
      toast('Thank you! A manager will check it.'); viewNews();
    } catch (err) { say(msg, err.message); }
  }); });
}

const bindGo = () => $$('[data-go]').forEach(b => b.addEventListener('click', () => { tab = b.dataset.go; render(); }));

/* ---------- Rota ---------- */
async function loadRota() {
  const today = isoDate(new Date());
  const end = new Date(); end.setMonth(end.getMonth() + 2, 0);               // end of next month
  rota = await rpc('get_rota', { p_from: today, p_to: isoDate(end) });
}

async function viewRota() {
  $('#view').innerHTML = '<div class="card muted">Loading the rota…</div>';
  try { await loadRota(); } catch (err) { return say(msg, err.message); }
  if (!state.can_book) {
    $('#view').innerHTML = `<div class="msg warn">You can look at the rota now, and book once your details and induction are complete.</div><div id="rotaList"></div>`;
  } else $('#view').innerHTML = '<div id="rotaList"></div>';
  const byDate = {};
  rota.forEach(x => (byDate[x.date] ||= []).push(x));
  const dates = Object.keys(byDate);
  $('#rotaList').innerHTML = dates.length ? `<div class="card"><p class="muted small" style="margin:0">Red shifts need help most. The line on each bar is the minimum we need.</p>${dates.map(d => `
    <div class="datehead"><b>${esc(fmtDate(d))}</b></div>
    ${byDate[d].map(x => {
      const cls = x.count >= x.max ? 'full' : x.count < x.min ? 'need' : 'okd';
      const st = x.count >= x.max ? 'Full' : x.count < x.min ? `Needs ${x.min - x.count} more` : `${x.max - x.count} place${x.max - x.count === 1 ? "" : "s"} left`;
      const btn = x.mine ? `<button class="btn danger small" data-cancel="${x.mine}">Cancel</button>`
        : x.count >= x.max ? `<button class="btn small" disabled>Full</button>`
        : `<button class="btn primary small" data-book="${x.role_id}|${x.date}" ${state.can_book ? '' : 'disabled'}>Book</button>`;
      return `<div class="shift ${cls}"><div><div class="st"><b>${esc(x.role)}</b> · ${esc(x.start)}–${esc(x.end)} · ${x.count}/${x.max} · ${esc(st)} ${x.mine ? '<span class="badge green">You</span>' : ''}</div>
        <div class="bar"><i style="width:${Math.min(100, x.count / x.max * 100)}%"></i><u style="left:${x.min / x.max * 100}%"></u></div>
        <div class="muted small">${x.names.length ? esc(x.names.join(', ')) : 'Nobody booked yet'}</div></div>${btn}</div>`;
    }).join('')}`).join('')}</div>` : '<div class="card muted">No shifts for your roles in the next few weeks.</div>';
  $$('[data-book]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    const [role, date] = b.dataset.book.split('|');
    try { await rpc('book_shift', { p_role_id: Number(role), p_date: date }); toast('Booked – thank you!'); viewRota(); } catch (err) { toast(err.message, true); }
  }, '…')));
  $$('[data-cancel]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    try { await rpc('cancel_shift', { p_booking_id: Number(b.dataset.cancel) }); toast('Your booking was cancelled.'); viewRota(); } catch (err) { toast(err.message, true); }
  }, '…')));
}

/* ---------- Check in ---------- */
function viewCheckin() {
  const a = state.today.attendance;
  let body;
  if (!a) body = `<label for="code">Today's door code</label>
      <input type="text" id="code" inputmode="numeric" maxlength="10" autocomplete="off" style="font:800 30px 'DM Sans',sans-serif;letter-spacing:10px;text-align:center" placeholder="····">
      <button class="btn primary block" id="doIn" style="margin-top:14px">Check in</button>
      <ol class="muted small" style="margin:12px 0 0;padding-left:20px"><li>Find today's code on the board by the door.</li><li>Type it above and tap Check in.</li><li>Allow location when your phone asks – you must be at the hub.</li></ol>`;
  else if (!a.check_out) body = `<p class="muted">You checked in at</p><div class="code" style="letter-spacing:1px">${esc(fmtTime(a.check_in))}</div>
      <button class="btn primary block" id="doOut" style="margin-top:16px">Check out</button><p class="muted small" style="margin-top:8px">Tap this before you leave the building.</p>`;
  else body = `<p class="muted">Thank you for your time today!</p><div class="code" style="letter-spacing:1px">${esc(fmtTime(a.check_in))} – ${esc(fmtTime(a.check_out))}</div><p class="muted" style="margin-top:8px">${Number(a.hours).toFixed(2)} hours</p>`;
  $('#view').innerHTML = `<div class="card"><h2>${esc(fmtLong(state.today.date))}</h2>${body}</div>`;
  $('#doIn')?.addEventListener('click', e => busy(e.currentTarget, async () => {
    try {
      const code = $('#code').value.trim(); if (!code) throw new Error("Please type today's door code first.");
      const pos = await locate();
      await rpc('check_in', { p_code: code, p_lat: pos.lat, p_lng: pos.lng, p_acc: pos.acc });
      toast('You are checked in. Here is your day!'); state = await rpc('my_state'); tab = 'home'; render();
    } catch (err) { say(msg, err.message); }
  }, 'Finding your location…'));
  $('#doOut')?.addEventListener('click', e => busy(e.currentTarget, async () => {
    try {
      const pos = await locate();
      await rpc('check_out', { p_lat: pos.lat, p_lng: pos.lng, p_acc: pos.acc });
      toast('Checked out – thank you!'); state = await rpc('my_state'); render();
    } catch (err) { say(msg, err.message); }
  }, 'Finding your location…'));
}

/* ---------- Induction ---------- */
async function viewInduction() {
  $('#view').innerHTML = '<div class="card muted">Loading…</div>';
  try { induction = await rpc('get_induction'); } catch (err) { return say(msg, err.message); }
  if (openModule) return viewModule(induction.find(m => m.id === openModule));
  const done = induction.filter(m => m.passed).length;
  $('#view').innerHTML = `<div class="card"><h2>Your induction</h2>
    <p class="muted">Read each section and answer the short questions. You can come back at any time.</p>
    <div class="bar" style="height:12px"><i style="width:${induction.length ? done / induction.length * 100 : 0}%;background:var(--green)"></i></div>
    <p class="small muted">${done} of ${induction.length} sections complete</p>
    <div class="steps" style="margin-top:12px">${induction.map((m, i) => `<div class="step ${m.passed ? 'done' : ''}"><span class="dot">${m.passed ? '✓' : i + 1}</span>
      <div><b>${esc(m.title)}</b><div class="muted small">${m.questions.length} question${m.questions.length === 1 ? '' : 's'}</div></div>
      <button class="btn ${m.passed ? 'ghost' : 'primary'} small" data-mod="${m.id}">${m.passed ? 'Review' : 'Start'}</button></div>`).join('')}</div>
    ${done === induction.length && induction.length ? '<div class="msg ok" style="margin-top:14px">Induction complete – well done!</div>' : ''}</div>`;
  $$('[data-mod]').forEach(b => b.addEventListener('click', () => { openModule = Number(b.dataset.mod); viewModule(induction.find(m => m.id === openModule)); }));
}

function viewModule(m) {
  if (!m) { openModule = null; return viewInduction(); }
  $('#view').innerHTML = `<div class="card"><button class="link" id="back">← All sections</button>
    <h2 style="margin-top:6px">${esc(m.title)}</h2><div style="font-size:17px">${paras(m.body)}</div></div>
    <form class="card" id="quiz"><h2>${m.questions.length ? 'Check your understanding' : 'Read and sign'}</h2>
    ${m.questions.map((q, i) => `<div class="field" data-f="q${i}"><span class="lab">${i + 1}. ${esc(q.q)}</span><div class="opts" style="grid-template-columns:minmax(0,1fr)">
      ${q.options.map((o, j) => `<label class="opt"><input type="radio" name="q${i}" value="${j}"><span>${esc(o)}</span></label>`).join('')}</div></div>`).join('')}
    <div class="field"><label for="sig">Your full name<span class="hint">By signing you confirm you have read and understood this section.</span></label>
      <input type="text" id="sig" autocomplete="name" value="${esc(state.person.full_name || '')}"></div>
    <div class="field" data-f="drawn">${sigPadHtml('modSig', 'Signature')}<div class="err">Please sign in the box.</div></div>
    <div class="msg" id="quizMsg" hidden></div>
    <button class="btn primary block" type="submit">${m.questions.length ? 'Submit answers and sign' : 'Sign'}</button></form>`;
  $('#back').addEventListener('click', () => { openModule = null; viewInduction(); });
  const pad = sigPad($('#modSig'), { onInk: () => $('[data-f=drawn]').classList.remove('bad') });
  $('#modSigClear').addEventListener('click', () => pad.clear());
  $('#quiz').addEventListener('submit', async e => {
    e.preventDefault();
    const answers = m.questions.map((_, i) => { const c = $(`input[name=q${i}]:checked`); return c ? Number(c.value) : -1; });
    if (answers.includes(-1)) return say($('#quizMsg'), 'Please answer every question.');
    const signature = $('#sig').value.trim();
    if (signature.length < 2) return say($('#quizMsg'), 'Please type your full name to sign.');
    if (!pad.signed()) { $('[data-f=drawn]').classList.add('bad'); return say($('#quizMsg'), 'Please sign in the box with your finger or mouse.'); }
    await busy(e.submitter, async () => {
      try {
        const r = await rpc('submit_induction', { p_module_id: m.id, p_answers: answers, p_signature: signature, p_drawing: pad.data() });
        if (r.passed) { toast('Section complete!'); openModule = null; state = await rpc('my_state'); viewInduction(); }
        else say($('#quizMsg'), `${r.right} of ${r.total} correct. Have another look at the text above and try again.`, 'warn');
      } catch (err) { say($('#quizMsg'), err.message); }
    });
  });
  scrollTo({ top: 0, behavior: 'smooth' });
}

/* ---------- My details (application) ---------- */
function viewDetails() {
  const p = state.person;
  const v = k => esc(p[k] ?? '');
  const inp = (k, label, type = 'text', extra = '') => `<div class="field" data-f="${k}"><label for="a_${k}">${label}</label><input type="${type}" id="a_${k}" name="${k}" value="${v(k)}" ${extra}></div>`;
  const area = (k, label, hint = '') => `<div class="field"><label for="a_${k}">${label}${hint ? `<span class="hint">${hint}</span>` : ''}</label><textarea id="a_${k}" name="${k}" maxlength="1500">${v(k)}</textarea></div>`;
  const yn = (k, label) => `<div class="field"><span class="lab">${label}</span><div class="opts">
    <label class="opt"><input type="radio" name="${k}" value="true" ${p[k] === true ? 'checked' : ''}><span>Yes</span></label>
    <label class="opt"><input type="radio" name="${k}" value="false" ${p[k] === false ? 'checked' : ''}><span>No</span></label></div></div>`;
  $('#view').innerHTML = `<form id="app_f" novalidate>
    ${p.application_completed_at ? '<div class="msg ok">Your details are complete. You can update them at any time.</div>' : '<div class="msg info">Please complete this form before booking shifts. Fields marked * are required.</div>'}
    <div class="card"><h2>About you</h2>
      <div class="grid2">${inp('full_name', 'Full name *')}${inp('phone', 'Mobile *', 'tel')}</div>
      <div class="grid2">${inp('dob', 'Date of birth *', 'date')}${inp('postcode', 'Postcode *', 'text', 'style="text-transform:uppercase" maxlength="9"')}</div>
      ${inp('start_date', 'If you volunteered with us before joining online, when did you start?', 'date')}
      <div class="field"><label for="a_address">Address *</label><textarea id="a_address" name="address" style="min-height:70px">${v('address')}</textarea></div>
      ${inp('area', 'Area or neighbourhood where you are active', 'text', 'placeholder="e.g. Highfields, Stafford town centre"')}
      <div class="grid2">
        <div class="field"><label for="a_gender">Gender</label><select id="a_gender" name="gender">${['', 'Female', 'Male', 'Non-binary', 'Prefer to self-describe', 'Prefer not to say'].map(g => `<option ${p.gender === g ? 'selected' : ''} value="${esc(g)}">${g || 'Choose…'}</option>`).join('')}</select></div>
        ${inp('ethnicity', 'Ethnicity <span class="hint" style="display:inline">(optional)</span>')}</div>
      <p class="muted small">Email: ${esc(p.email)}</p></div>
    <div class="card"><h2>Emergency contact *</h2>
      <div class="grid3">${inp('emergency_name', 'Name')}${inp('emergency_relation', 'Relationship')}${inp('emergency_phone', 'Phone', 'tel')}</div></div>
    <div class="card"><h2>Health and access</h2>
      ${area('medical_info', 'Any medical conditions we should know about?', 'Optional – only so we can keep you safe.')}
      ${area('access_needs', 'Any access needs or adjustments?', 'Optional')}</div>
    <div class="card"><h2>Skills and availability</h2>
      ${area('skills', 'Skills and experience', 'e.g. cooking, driving, IT, languages, hairdressing')}
      <div class="grid2">${inp('languages', 'Languages you speak')}${inp('availability_notes', 'Usual availability', 'text', 'placeholder="e.g. Tuesday mornings"')}</div></div>
    <div class="card"><h2>What would you like to do or learn?</h2><p class="muted small">Tick any that interest you.</p>
      <div class="opts">${INTERESTS.map(x => `<label class="opt"><input type="checkbox" name="interests" value="${esc(x)}" ${(p.interests || []).includes(x) ? 'checked' : ''}><span>${esc(x)}</span></label>`).join('')}</div></div>
    <div class="card"><h2>DBS check *</h2>
      <div class="field" data-f="dbs_status"><div class="opts">
        <label class="opt"><input type="radio" name="dbs_status" value="have" ${p.dbs_status === 'have' ? 'checked' : ''}><span>I have a DBS certificate</span></label>
        <label class="opt"><input type="radio" name="dbs_status" value="applied" ${p.dbs_status === 'applied' ? 'checked' : ''}><span>I have applied</span></label>
        <label class="opt"><input type="radio" name="dbs_status" value="none" ${p.dbs_status === 'none' ? 'checked' : ''}><span>I don't have one</span></label></div></div>
      <div class="grid2">${inp('dbs_number', 'Certificate number')}${inp('dbs_issue_date', 'Date issued', 'date')}</div></div>
    <div class="card"><h2>Reference <span class="hint" style="display:inline">(optional)</span></h2>
      <div class="grid2">${inp('reference_name', 'Name')}${inp('reference_contact', 'Phone or email')}</div></div>
    <div class="card"><h2>Consent</h2>
      ${yn('photo_consent', 'Are you happy to appear in photos on our social media?')}
      <div class="field" style="margin-top:10px"><label class="opt"><input type="checkbox" name="data_consent" ${p.data_consent ? 'checked' : ''}><span><span>I agree the hub may keep these details to manage my volunteering, including any health or access information and the optional gender and ethnicity details I choose to give (used only to keep me safe and, as anonymous numbers, to check we welcome everyone) * <a href="../privacy/" target="_blank" rel="noopener">(how we use your information)</a></span></span></label></div>
      <p class="muted small" style="margin:8px 0 0">You can change your mind at any time, ask for a copy of your information or ask us to delete it: email info@staffordshirecommunityhub.org. <button type="button" class="btn ghost small" id="myData">Download my information</button></p></div>
    <div class="card"><h2>Volunteer agreement *</h2>
      <div class="opts" style="grid-template-columns:minmax(0,1fr)">
        <label class="opt"><input type="checkbox" name="decl_nature" ${p.declarations_at ? 'checked' : ''}><span>I understand the nature of the voluntary activities I will be involved with</span></label>
        <label class="opt"><input type="checkbox" name="decl_health_safety" ${p.declarations_at ? 'checked' : ''}><span>I have received information about health and safety in the building</span></label>
        <label class="opt"><input type="checkbox" name="decl_code_of_conduct" ${p.declarations_at ? 'checked' : ''}><span>I have read and agree to the SCH Code of Conduct (it is also part of the online induction)</span></label>
      </div>
      <div class="field"><label for="a_signature">Your full name *</label><input type="text" id="a_signature" name="signature" value="${v('agreement_signature') || v('full_name')}" autocomplete="name"></div>
      <div class="field" data-f="agree_drawn">${p.agreement_drawing ? `<p class="msg ok" style="margin:0 0 8px">You signed on ${esc(fmtDateTime(p.declarations_at))}. Sign again below only if you want to replace your signature.</p>` : ''}
        ${sigPadHtml('agSig', p.agreement_drawing ? 'Signature' : 'Signature *')}<div class="err">Please sign in the box.</div></div>
      <p class="muted small" style="margin-top:10px">Every new volunteer has a 12-week probation, which includes a one-to-one meeting with the manager.</p></div>
    <div class="row"><button class="btn ghost" type="button" id="saveDraft">Save for later</button><button class="btn primary" type="submit" style="flex:1">${p.application_completed_at ? 'Save changes' : 'Submit my details'}</button></div>
  </form>`;
  const collect = () => {
    const f = $('#app_f'), o = {};
    ['full_name', 'phone', 'dob', 'start_date', 'signature', 'postcode', 'address', 'emergency_name', 'emergency_relation', 'emergency_phone', 'medical_info', 'access_needs', 'skills',
      'languages', 'availability_notes', 'dbs_status', 'dbs_number', 'dbs_issue_date', 'reference_name', 'reference_contact'].forEach(k => { o[k] = (f.elements[k]?.value ?? '').trim(); });
    o.area = (f.elements.area?.value ?? '').trim(); o.gender = f.elements.gender.value; o.ethnicity = (f.elements.ethnicity?.value ?? '').trim();
    o.interests = $$('input[name=interests]:checked', f).map(i => i.value);
    ['decl_nature', 'decl_health_safety', 'decl_code_of_conduct'].forEach(k => { o[k] = f.elements[k].checked; });
    o.photo_consent = f.elements.photo_consent.value === '' ? null : f.elements.photo_consent.value === 'true';
    o.data_consent = f.elements.data_consent.checked;
    if (agPad.signed()) o.signature_drawing = agPad.data();
    return o;
  };
  const agPad = sigPad($('#agSig'), { onInk: () => $('[data-f=agree_drawn]').classList.remove('bad') });
  $('#agSigClear').addEventListener('click', () => agPad.clear());
  const save = async (submit, btn) => busy(btn, async () => {
    if (submit && !p.agreement_drawing && !agPad.signed()) {
      $('[data-f=agree_drawn]').classList.add('bad'); $('[data-f=agree_drawn]').scrollIntoView({ behavior: 'smooth', block: 'center' });
      return say(msg, 'Please sign the Volunteer Agreement in the box.');
    }
    try {
      await rpc('save_application', { p: collect(), p_submit: submit });
      state = await rpc('my_state');
      toast(submit ? 'Thank you – your details are saved.' : 'Saved. You can finish later.');
      if (submit && !state.person.induction_completed_at) { tab = 'induction'; }
      render();
    } catch (err) { say(msg, err.message); }
  });
  $('#saveDraft').addEventListener('click', e => save(false, e.currentTarget));
  $('#app_f').addEventListener('submit', e => { e.preventDefault(); save(true, e.submitter); });
}

start();
