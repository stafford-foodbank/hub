// Volunteer portal: join → approval → application → induction → book shifts → check in/out
import { sb, $, $$, esc, rpc, must, toast, say, busy, configured, fmtDate, fmtLong, fmtTime, isoDate, addDays, locate, paras } from './lib.js';
import { SITE_URL } from './config.js';

const msg = $('#msg');
// From the SCH Volunteer Agreement: "Skills/Training/Volunteering I would like"
const INTERESTS = ['Workshop training', 'Food sorting', 'Learn to sell online', 'Horticulture / community gardening', 'Reception / office duties',
  'Shop / larder work', 'Arts and crafts', 'Charity shop work', 'Upcycling / recycling furniture', 'Creative redistribution', 'Employability skills'];
let state = null, tab = 'home', rota = [], induction = [], openModule = null;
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

/* ---------------- Main flow ---------------- */
async function start() {
  if (!configured) { $('#auth').hidden = false; return; }
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { $('#auth').hidden = false; $('#app').hidden = true; await loadRoleOptions(); return; }
  try {
    state = await rpc('my_state');
    if (!state.registered) { await finishRegistration(); state = await rpc('my_state'); }
  } catch (err) { say(msg, err.message); $('#auth').hidden = false; return; }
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
  const tabs = [['home', 'Home'], ['rota', 'Book shifts'], ['checkin', 'Check in'], ['induction', 'Induction'], ['details', 'My details']];
  $('#app').innerHTML = `<div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}" aria-selected="${tab === k}">${l}</button>`).join('')}</div><div id="view"></div>`;
  $$('[data-tab]').forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; say(msg, ''); render(); }));
  ({ home: viewHome, rota: viewRota, checkin: viewCheckin, induction: viewInduction, details: viewDetails })[tab]();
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
    <div class="stats">
      <div class="stat dark"><b>${Number(state.month_hours || 0).toFixed(1)}</b><span>Hours this month</span></div>
      <div class="stat"><b>${state.roles.filter(r => r.status === 'approved').length}</b><span>Approved roles</span></div>
    </div>
    <div class="card"><div class="between"><h2 style="margin:0">Your next shifts</h2>${s3 ? '<button class="btn ghost small" data-go="rota">Book more</button>' : ''}</div><div id="nextShifts" class="muted" style="margin-top:10px">Loading…</div></div>
    ${state.roles.some(r => r.status === 'requested') ? `<div class="msg info">Waiting for approval: ${esc(state.roles.filter(r => r.status === 'requested').map(r => r.name).join(', '))}</div>` : ''}`;
  bindGo();
  loadRota().then(() => {
    const mine = rota.filter(x => x.mine).slice(0, 5);
    $('#nextShifts').innerHTML = mine.length ? mine.map(x => `<div class="shift"><div><b>${esc(fmtLong(x.date))}</b><div class="muted small">${esc(x.role)} · ${esc(x.start)}–${esc(x.end)}</div></div><span class="badge green">Booked</span></div>`).join('')
      : (s3 ? 'No shifts booked yet.' : 'Complete the steps above to start booking.');
  }).catch(() => { $('#nextShifts').textContent = 'No shifts booked yet.'; });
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
      toast('You are checked in. Have a good shift!'); state = await rpc('my_state'); render();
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
    <form class="card" id="quiz"><h2>Check your understanding</h2>
    ${m.questions.map((q, i) => `<div class="field" data-f="q${i}"><span class="lab">${i + 1}. ${esc(q.q)}</span><div class="opts" style="grid-template-columns:minmax(0,1fr)">
      ${q.options.map((o, j) => `<label class="opt"><input type="radio" name="q${i}" value="${j}"><span>${esc(o)}</span></label>`).join('')}</div></div>`).join('')}
    <div class="msg" id="quizMsg" hidden></div>
    <button class="btn primary block" type="submit">Submit answers</button></form>`;
  $('#back').addEventListener('click', () => { openModule = null; viewInduction(); });
  $('#quiz').addEventListener('submit', async e => {
    e.preventDefault();
    const answers = m.questions.map((_, i) => { const c = $(`input[name=q${i}]:checked`); return c ? Number(c.value) : -1; });
    if (answers.includes(-1)) return say($('#quizMsg'), 'Please answer every question.');
    await busy(e.submitter, async () => {
      try {
        const r = await rpc('submit_induction', { p_module_id: m.id, p_answers: answers });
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
      <div class="field" style="margin-top:10px"><label class="opt"><input type="checkbox" name="data_consent" ${p.data_consent ? 'checked' : ''}><span>I agree the hub may keep these details to manage my volunteering *</span></label></div></div>
    <div class="card"><h2>Volunteer agreement *</h2>
      <div class="opts" style="grid-template-columns:minmax(0,1fr)">
        <label class="opt"><input type="checkbox" name="decl_nature" ${p.declarations_at ? 'checked' : ''}><span>I understand the nature of the voluntary activities I will be involved with</span></label>
        <label class="opt"><input type="checkbox" name="decl_health_safety" ${p.declarations_at ? 'checked' : ''}><span>I have received information about health and safety in the building</span></label>
        <label class="opt"><input type="checkbox" name="decl_code_of_conduct" ${p.declarations_at ? 'checked' : ''}><span>I have read and agree to the SCH Code of Conduct (it is also part of the online induction)</span></label>
      </div>
      <p class="muted small" style="margin-top:10px">Every new volunteer has a 12-week probation, which includes a one-to-one meeting with the manager. Ticking these boxes and submitting counts as your signature.</p></div>
    <div class="row"><button class="btn ghost" type="button" id="saveDraft">Save for later</button><button class="btn primary" type="submit" style="flex:1">${p.application_completed_at ? 'Save changes' : 'Submit my details'}</button></div>
  </form>`;
  const collect = () => {
    const f = $('#app_f'), o = {};
    ['full_name', 'phone', 'dob', 'postcode', 'address', 'emergency_name', 'emergency_relation', 'emergency_phone', 'medical_info', 'access_needs', 'skills',
      'languages', 'availability_notes', 'dbs_status', 'dbs_number', 'dbs_issue_date', 'reference_name', 'reference_contact'].forEach(k => { o[k] = (f.elements[k]?.value ?? '').trim(); });
    o.area = (f.elements.area?.value ?? '').trim(); o.gender = f.elements.gender.value; o.ethnicity = (f.elements.ethnicity?.value ?? '').trim();
    o.interests = $$('input[name=interests]:checked', f).map(i => i.value);
    ['decl_nature', 'decl_health_safety', 'decl_code_of_conduct'].forEach(k => { o[k] = f.elements[k].checked; });
    o.photo_consent = f.elements.photo_consent.value === '' ? null : f.elements.photo_consent.value === 'true';
    o.data_consent = f.elements.data_consent.checked;
    return o;
  };
  const save = async (submit, btn) => busy(btn, async () => {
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
