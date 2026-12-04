// "Give your surplus" – public offer form (food and items, with photos)
import { $, $$, esc, rpc, sb, configured, say, isoDate, addDays } from './lib.js';

const f = $('#f');
if (!configured) $('#notConnected').hidden = false;
const FOOD = ['tins', 'fresh', 'bakery', 'chilled', 'frozen'];
const today = isoDate(new Date());
$('#collect_date').min = today; $('#collect_date').max = addDays(today, 30); $('#use_by').min = today;

const val = n => String(f.elements[n]?.value ?? '').trim();
const checked = n => f.elements[n]?.checked === true;
const cats = () => $$('input[name=categories]:checked').map(i => i.value);
const hasFood = () => cats().some(c => FOOD.includes(c));
const hasItems = () => cats().some(c => !FOOD.includes(c));
const POSTCODE = /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function refresh() {
  $('#businessBox').classList.toggle('on', val('donor_type') === 'business');
  $('#collectBox').classList.toggle('on', val('handover') === 'collect');
  $('#dropBox').classList.toggle('on', val('handover') === 'dropoff');
  $('#useByBox').classList.toggle('on', hasFood());
  $('#rulesFood').hidden = !hasFood(); $('#rulesItems').hidden = !hasItems();
  $('#safeText').textContent = hasFood() && hasItems() ? 'I confirm the food and item points above'
    : hasFood() ? 'I confirm the food safety points above' : hasItems() ? 'I confirm the items are clean and in good condition' : 'I confirm the points above';
}
f.addEventListener('change', e => { e.target.closest('.field')?.classList.remove('bad'); refresh(); });
f.addEventListener('input', e => e.target.closest('.field')?.classList.remove('bad'));
refresh();

// ---------- Photos: shrink on the phone, then upload when the form is sent ----------
const photos = [];   // { blob, url }
const MAX = 5;
function shrink(file) {
  return new Promise((ok, no) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, 1600 / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      c.toBlob(b => b ? ok(b) : no(new Error('This photo could not be read.')), 'image/jpeg', 0.82);
    };
    img.onerror = () => { URL.revokeObjectURL(url); no(new Error('This photo type cannot be read – please use JPG or PNG.')); };
    img.src = url;
  });
}
function drawThumbs() {
  $('#thumbs').innerHTML = photos.map((p, i) => `<figure><img src="${p.url}" alt="Photo ${i + 1}"><button type="button" data-rm="${i}" aria-label="Remove photo ${i + 1}">×</button></figure>`).join('');
}
$('#photoInput').addEventListener('change', async e => {
  const field = $('[data-f=photos]'); field.classList.remove('bad');
  for (const file of [...e.target.files].slice(0, MAX - photos.length)) {
    try { const blob = await shrink(file); photos.push({ blob, url: URL.createObjectURL(blob) }); }
    catch (err) { $('#photoErr').textContent = err.message; field.classList.add('bad'); }
  }
  if (e.target.files.length > MAX) { $('#photoErr').textContent = `Up to ${MAX} photos, please.`; field.classList.add('bad'); }
  e.target.value = ''; drawThumbs();
});
$('#thumbs').addEventListener('click', e => {
  const b = e.target.closest('[data-rm]'); if (!b) return;
  const [p] = photos.splice(Number(b.dataset.rm), 1); URL.revokeObjectURL(p.url); drawThumbs();
});
async function uploadPhotos() {
  if (!configured || !photos.length) return [];
  const folder = 'incoming/' + crypto.randomUUID();
  const paths = [];
  for (const [i, p] of photos.entries()) {
    const path = `${folder}/photo${i + 1}.jpg`;
    const { error } = await sb.storage.from('offers').upload(path, p.blob, { contentType: 'image/jpeg', upsert: false });
    if (error) throw new Error('A photo could not be uploaded – please try again, or send the form without photos.');
    paths.push(path);
  }
  return paths;
}

// ---------- Check and send ----------
function validate() {
  const bad = [];
  if (!val('donor_type')) bad.push('donor_type');
  if (val('donor_type') === 'business' && val('business_name').length < 2) bad.push('business_name');
  if (val('contact_name').length < 2) bad.push('contact_name');
  const digits = val('phone').replace(/\D/g, ''); if (digits.length < 10 || digits.length > 13) bad.push('phone');
  if (val('email') && !EMAIL.test(val('email'))) bad.push('email');
  if (!cats().length) bad.push('categories');
  if (val('description').length < 3) bad.push('description');
  if (hasFood() && val('use_by') && val('use_by') < today) bad.push('use_by');
  if (!val('handover')) bad.push('handover');
  if (val('handover') === 'collect') {
    if (val('address').length < 5) bad.push('address');
    if (!POSTCODE.test(val('postcode'))) bad.push('postcode');
    const d = val('collect_date');
    if (!d || d < today || d > addDays(today, 30) || (hasFood() && val('use_by') && d > val('use_by'))) bad.push('collect_date');
    if (!val('collect_from') || !val('collect_to') || val('collect_to') <= val('collect_from')) bad.push('collect_to');
  }
  if (!checked('confirmed_safe')) bad.push('confirmed_safe');
  if (!checked('data_consent')) bad.push('data_consent');
  $$('.field[data-f]').forEach(el => el.classList.toggle('bad', bad.includes(el.dataset.f)));
  return bad;
}

function done(ref, how) {
  $('#app').innerHTML = `<div class="card" style="text-align:center;padding:36px 20px">
    <svg viewBox="0 0 72 72" width="72" height="72" aria-hidden="true"><circle cx="36" cy="36" r="34" fill="#e5f4ec"/><path d="M22 37l9 9 19-20" fill="none" stroke="#1e7b4a" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></svg>
    <h1 style="margin-top:10px">Thank you – we have your offer</h1>
    <p class="muted" style="margin-top:8px">Your reference is</p>
    <div class="code" style="font-size:26px;letter-spacing:2px;margin:6px 0 14px">${esc(ref)}</div>
    <p class="muted">We'll check it and get back to you soon${val('email') ? ' by email' : ' by phone'}. ${how === 'collect' ? 'Once it is approved, a volunteer driver will collect it at the time you chose.' : 'Please wait until we confirm before bringing it in.'}</p>
    <a class="btn ghost" href="../">Back to the hub website</a></div>`;
  scrollTo({ top: 0, behavior: 'smooth' });
}

f.addEventListener('submit', async e => {
  e.preventDefault();
  const bad = validate();
  if (bad.length) { say($('#topErr'), 'Please check the highlighted fields below.'); $('.field.bad')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  say($('#topErr'), '');
  const btn = $('#send'); btn.disabled = true; btn.textContent = photos.length ? 'Uploading photos…' : 'Sending…';
  try {
    const paths = await uploadPhotos();
    btn.textContent = 'Sending…';
    const collect = val('handover') === 'collect';
    const p = {
      donor_type: val('donor_type'), business_name: val('business_name'), contact_name: val('contact_name'), phone: val('phone'), email: val('email'),
      categories: cats(), description: val('description'), quantity: val('quantity'), use_by: hasFood() ? val('use_by') : '',
      photos: paths, handover: val('handover'),
      address: collect ? val('address') : '', postcode: val('postcode').toUpperCase(),
      collect_date: collect ? val('collect_date') : '', collect_from: collect ? val('collect_from') : '', collect_to: collect ? val('collect_to') : '',
      notes: val('notes'), confirmed_safe: checked('confirmed_safe'), data_consent: checked('data_consent'), website: val('website'),
    };
    const res = configured ? await rpc('submit_surplus_offer', { p }) : { ref: 'GIVE-PREVIEW-1' };
    done(res.ref, p.handover);
  } catch (err) {
    say($('#topErr'), 'Sorry, your offer could not be sent: ' + err.message);
    btn.disabled = false; btn.textContent = 'Send my offer';
  }
});
