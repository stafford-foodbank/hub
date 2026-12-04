// Stafford Foodbank emergency form
import { $, $$, esc, rpc, configured, say } from './lib.js';
import { sigPad } from './sigpad.js';

const f = $('#f');
if (!configured) $('#notConnected').hidden = false;
$('#dob').max = new Date().toISOString().slice(0, 10);

// Household counters
const COUNTS = [['under5', 'Under 5', 0], ['under10', 'Age 5–9', 0], ['under18', 'Age 10–17', 0], ['adults', 'Adults 18+', 1]];
$('#counts').innerHTML = COUNTS.map(([n, l, v]) => `
  <div style="border:1.5px solid var(--line);border-radius:10px;padding:10px;margin-top:10px">
    <span class="lab" style="margin:0 0 6px">${l}</span>
    <div class="row" style="flex-wrap:nowrap">
      <button type="button" class="btn ghost small" data-step="${n}" data-d="-1" aria-label="Fewer ${l}">−</button>
      <input type="number" name="${n}" value="${v}" min="0" max="20" inputmode="numeric" aria-label="${l}" style="text-align:center">
      <button type="button" class="btn ghost small" data-step="${n}" data-d="1" aria-label="More ${l}">+</button>
    </div></div>`).join('');
const num = n => Math.max(0, parseInt(f.elements[n].value, 10) || 0);
const total = () => COUNTS.reduce((s, [n]) => s + num(n), 0);
const showTotal = () => { const t = total(); $('#total').textContent = `Total household: ${t} ${t === 1 ? 'person' : 'people'}`; };
f.addEventListener('click', e => {
  const b = e.target.closest('[data-step]'); if (!b) return;
  const inp = f.elements[b.dataset.step];
  inp.value = Math.min(20, Math.max(0, num(b.dataset.step) + Number(b.dataset.d)));
  showTotal(); b.closest('.field').classList.remove('bad');
});

// Follow-up questions
const REVEAL = { submitted_by: ['referrer', '#referrerBox'], employment: ['Other', '#employmentOtherBox'], refugee: ['true', '#refugeeBox'],
  allergies: ['true', '#allergiesBox'], hygiene: ['true', '#hygieneBox'], pets: ['true', '#petsBox'] };
f.addEventListener('change', e => {
  const r = REVEAL[e.target.name]; if (r) $(r[1]).classList.toggle('on', e.target.value === r[0]);
  e.target.closest('.field')?.classList.remove('bad'); showTotal();
});
f.addEventListener('input', e => { e.target.closest('.field')?.classList.remove('bad'); showTotal(); });
showTotal();

// Signature box (shared with the volunteer pages)
$('#sigDate').textContent = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const pad = sigPad($('#sig'), { onInk: () => $('#sig').closest('.field').classList.remove('bad') });
$('#sigClear').addEventListener('click', () => pad.clear());
const signed = () => pad.signed();
const signatureData = () => pad.data();
f.addEventListener('change', e => {
  if (e.target.name === 'submitted_by') $('#sigHint').textContent = e.target.value === 'referrer'
    ? 'Sign in the box with your finger or mouse, as the person making this referral.' : 'Sign in the box with your finger or mouse.';
});

const val = n => String(f.elements[n]?.value ?? '').trim();
const checked = n => f.elements[n]?.checked === true;
const POSTCODE = /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validate() {
  const bad = [];
  const by = val('submitted_by');
  if (!by) bad.push('submitted_by');
  if (by === 'referrer') {
    if (!val('referrer_org')) bad.push('referrer_org');
    if (!EMAIL.test(val('referrer_email'))) bad.push('referrer_email');
    if (!checked('client_consent')) bad.push('client_consent');
  }
  if (val('full_name').length < 2) bad.push('full_name');
  if (val('address').length < 5) bad.push('address');
  if (!POSTCODE.test(val('postcode'))) bad.push('postcode');
  if (!val('dob') || val('dob') > new Date().toISOString().slice(0, 10)) bad.push('dob');
  const digits = val('phone').replace(/\D/g, ''); if (digits.length < 10 || digits.length > 13) bad.push('phone');
  if (val('email') && !EMAIL.test(val('email'))) bad.push('email');
  if (val('crisis').length < 3) bad.push('crisis');
  if (!val('employment') || (val('employment') === 'Other' && !val('employment_other'))) bad.push('employment');
  if (total() < 1) bad.push('household');
  if (!val('refugee') || (val('refugee') === 'true' && !(parseInt(val('refugee_count'), 10) > 0))) bad.push('refugee');
  if (!val('allergies') || (val('allergies') === 'true' && val('allergy_details').length < 2)) bad.push('allergies');
  if (!val('hygiene')) bad.push('hygiene');
  if (!val('pets')) bad.push('pets');
  if (!checked('agreed_rules')) bad.push('agreed_rules');
  if (!checked('data_consent')) bad.push('data_consent');
  if (!signed()) bad.push('signature');
  $$('.field[data-f]').forEach(el => el.classList.toggle('bad', bad.includes(el.dataset.f)));
  return bad;
}

function payload() {
  const yes = n => val(n) === 'true';
  return {
    submitted_by: val('submitted_by'),
    referrer_org: val('referrer_org'), referrer_name: val('referrer_name'), referrer_email: val('referrer_email'), referrer_phone: val('referrer_phone'),
    client_consent: val('submitted_by') === 'self' || checked('client_consent'),
    full_name: val('full_name'), address: val('address'), postcode: val('postcode').toUpperCase(), dob: val('dob'),
    phone: val('phone'), email: val('email'), crisis: val('crisis'),
    employment: val('employment') === 'Other' ? 'Other – ' + val('employment_other') : val('employment'),
    under5: num('under5'), under10: num('under10'), under18: num('under18'), adults: num('adults'),
    refugee: yes('refugee'), refugee_count: yes('refugee') ? parseInt(val('refugee_count'), 10) || 0 : 0,
    allergies: yes('allergies'), allergy_details: yes('allergies') ? val('allergy_details') : '',
    hygiene: yes('hygiene'), hygiene_details: yes('hygiene') ? val('hygiene_details') : '',
    pets: yes('pets'), pet_details: yes('pets') ? val('pet_details') : '',
    further_info: val('further_info'), agreed_rules: checked('agreed_rules'), data_consent: checked('data_consent'),
    signature: signatureData(),
    website: val('website')
  };
}

function done(ref, isReferrer) {
  $('#app').innerHTML = `<div class="card" style="text-align:center;padding:36px 20px">
    <svg viewBox="0 0 72 72" width="72" height="72" aria-hidden="true"><circle cx="36" cy="36" r="34" fill="#e5f4ec"/><path d="M22 37l9 9 19-20" fill="none" stroke="#1e7b4a" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></svg>
    <h1 style="margin-top:10px">Thank you – we have the form</h1>
    <p class="muted" style="margin-top:8px">The reference number is</p>
    <div class="code" style="font-size:28px;letter-spacing:2px;margin:6px 0 14px">${esc(ref)}</div>
    <p class="muted">${isReferrer ? 'Thank you for the referral. The Stafford Foodbank team will contact the person about their food parcel.' : 'Please keep this number. A member of the Stafford Foodbank team will be in touch about your food parcel.'}</p>
    <a class="btn ghost" href="../">Back to the hub website</a></div>`;
  scrollTo({ top: 0, behavior: 'smooth' });
}

f.addEventListener('submit', async e => {
  e.preventDefault();
  const bad = validate();
  if (bad.length) { say($('#topErr'), 'Please check the highlighted fields below.'); $('.field.bad')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  say($('#topErr'), '');
  const btn = $('#send'); btn.disabled = true; btn.textContent = 'Sending…';
  try {
    const p = payload();
    const res = configured ? await rpc('submit_foodbank_request', { p }) : { ref: 'SFB-PREVIEW-0001' };
    done(res.ref, p.submitted_by === 'referrer');
  } catch (err) {
    say($('#topErr'), 'Sorry, the form could not be sent: ' + err.message);
    btn.disabled = false; btn.textContent = 'Send the form';
  }
});
