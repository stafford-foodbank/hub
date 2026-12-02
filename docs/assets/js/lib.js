// Shared helpers for every page
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

export const configured = !SUPABASE_URL.includes('YOUR-PROJECT') && !SUPABASE_ANON_KEY.includes('YOUR-');
export const sb = createClient(configured ? SUPABASE_URL : 'https://example.supabase.co', configured ? SUPABASE_ANON_KEY : 'public-anon-key', {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

/** Escape text before putting it into HTML (always use this for data). */
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Call a database function; returns data or throws an Error with a friendly message. */
export async function rpc(name, args = {}) {
  if (!configured) throw new Error('The system is not connected yet (see docs/assets/js/config.js).');
  const { data, error } = await sb.rpc(name, args);
  if (error) throw new Error(clean(error.message));
  return data;
}

/** Throw on a Supabase { data, error } result. */
export function must({ data, error }) {
  if (error) throw new Error(clean(error.message));
  return data;
}

function clean(m) {
  if (!m) return 'Something went wrong. Please try again.';
  if (/Failed to fetch|NetworkError/i.test(m)) return 'Connection problem – please check your internet and try again.';
  if (/JWT|session/i.test(m)) return 'Please sign in again.';
  return m;
}

let toastTimer;
export function toast(text, isError = false) {
  let t = $('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
  t.textContent = text; t.classList.toggle('err', isError); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4200);
}

/** Show a message box inside an element. type: err | ok | warn | info */
export function say(el, text, type = 'err') {
  if (!el) return;
  el.className = 'msg ' + type; el.textContent = text || ''; el.hidden = !text;
  if (text) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/** Disable a button while an async job runs. */
export async function busy(btn, fn, label = 'Please wait…') {
  const old = btn.textContent; btn.disabled = true; btn.textContent = label;
  try { return await fn(); } finally { btn.disabled = false; btn.textContent = old; }
}

export const DAY = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const fmtDate = d => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
export const fmtLong = d => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
export const fmtDateTime = ts => ts ? new Date(ts).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
export const fmtTime = ts => ts ? new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
export const isoDate = d => { const z = new Date(d); z.setMinutes(z.getMinutes() - z.getTimezoneOffset()); return z.toISOString().slice(0, 10); };
export const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return isoDate(d); };

/** Ask the phone for its location. */
export function locate() {
  return new Promise((ok, no) => {
    if (!navigator.geolocation) return no(new Error('This phone or browser cannot share its location.'));
    navigator.geolocation.getCurrentPosition(
      p => ok({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
      e => no(new Error(e.code === 1
        ? 'Location is blocked. Please allow location for this website in your phone settings, then try again.'
        : 'We could not find your location. Please turn on location (GPS) and try again.')),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  });
}

/** Turn rows into a CSV download. */
export function downloadCsv(filename, rows) {
  if (!rows.length) return toast('Nothing to export.');
  const cols = Object.keys(rows[0]);
  const cell = v => { const s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); const safe = /^[=+\-@]/.test(s) ? "'" + s : s; return /[",\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe; };
  const csv = [cols.join(','), ...rows.map(r => cols.map(c => cell(r[c])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** Paragraphs from plain text (safe). */
export const paras = t => String(t || '').split(/\n\s*\n/).map(p => '<p>' + esc(p).replace(/\n/g, '<br>') + '</p>').join('');
