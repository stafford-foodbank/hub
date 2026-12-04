// Supabase Edge Function: the 7am emails.
//  1. Managers: "Good morning – here is today": door code, who is booked, and the to-do list
//     (approvals, foodbank requests, short shifts, probation, certificates, news…).
//  2. Volunteers booked today (migration 013, can be turned off in Admin → Settings):
//     a short reminder of their shift and how to cancel. Never the door code.
//  4. Removes photos of surplus offers that no longer exist (migration 015).
//  3. Once a month, BEFORE the month starts (day set in Admin → Settings, default the 25th; migrations 013–014):
//     every volunteer who can book gets "please book your days for next month", with the days in their roles
//     that still need people. Can be turned off in Settings.
//
// Schedule it with Supabase Cron (Integrations → Cron → Create job → "Supabase Edge Function"),
// every day at 07:00 (cron: 0 7 * * *), method POST, header x-webhook-secret = WEBHOOK_SECRET.
// Uses the same secrets as "notify": RESEND_API_KEY, FROM_EMAIL, WEBHOOK_SECRET.

import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

Deno.serve(async req => {
  if (req.headers.get('x-webhook-secret') !== Deno.env.get('WEBHOOK_SECRET')) return new Response('Forbidden', { status: 403 });
  const { data: d, error } = await admin.rpc('admin_digest');
  if (error) return new Response(error.message, { status: 500 });
  const { data: s } = await admin.from('settings').select('*').eq('id', 1).single();
  const site = (s?.site_url || '').replace(/\/$/, '');
  const to: string[] = s?.admin_emails || [];
  const managers = to.length ? await sendDigest(d, to, site) : 'no admin emails set';
  const volunteers = await sendReminders(site);
  const rotaDay = Number(s?.monthly_rota_day) || 25;
  const photos = await cleanPhotos();
  const monthly = Number(String(d.date).slice(8, 10)) === rotaDay || new URL(req.url).searchParams.get('monthly') === 'test'
    ? await sendMonthly(site) : `not today (sent on day ${rotaDay} of the month)`;
  console.log('daily-digest:', 'managers', managers, '· volunteers', volunteers, '· monthly', monthly, '· photos', photos);
  return new Response(`managers: ${managers}; volunteers: ${volunteers}; monthly: ${monthly}; photos: ${photos}`);
});

const FOOTER = '<p style="font-size:11px;color:#6b7b79;margin:12px 4px 0">Staffordshire Community Hub CIC · Registered in England and Wales, company no. 09644409 · Registered office: 18 Gaolgate Street, Stafford ST16 2BQ</p>';

async function resend(path: string, body: unknown) {
  const r = await fetch('https://api.resend.com' + path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) console.error('Email failed', path, r.status, await r.text());
  return r.ok;
}

async function sendDigest(d: any, to: string[], site: string) {

  const todo = (d.todo || []) as { text: string; link: string }[];
  const booked = (d.booked_today || []) as { role: string; count: number; min: number }[];
  const html = `
  <div style="font-family:Arial,sans-serif;max-width:600px;color:#14323a">
    <div style="background:#12343b;color:#fff;padding:18px 22px;border-radius:12px 12px 0 0">
      <div style="font-size:20px;font-weight:bold">Good morning ☀️</div>
      <div style="opacity:.8">${esc(new Date(d.date + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }))}</div></div>
    <div style="border:1px solid #dfe6e3;border-top:0;padding:18px 22px;border-radius:0 0 12px 12px;font-size:15px;line-height:1.5">
      <p style="margin:0 0 6px">Today's door code – please write it on the board:</p>
      <div style="font-size:40px;font-weight:bold;letter-spacing:10px;background:#e7f3f0;color:#1f7a6c;padding:10px 18px;border-radius:10px;display:inline-block">${esc(d.door_code)}</div>
      ${booked.length ? `<h3 style="margin:22px 0 6px">Booked today</h3>${booked.map(b => `<div>${esc(b.role)}: <b style="color:${b.count < b.min ? '#c0392b' : '#1e7b4a'}">${b.count}</b> (minimum ${b.min})</div>`).join('')}` : ''}
      <h3 style="margin:22px 0 6px">Your to-do list (${todo.length})</h3>
      ${todo.length ? `<ul style="padding-left:20px;margin:0">${todo.slice(0, 30).map(t => `<li style="margin-bottom:4px">${esc(t.text)}</li>`).join('')}</ul>` : '<p>Nothing waiting – enjoy your day! 🎉</p>'}
      <p style="margin:22px 0 0"><a href="${site}/admin/" style="background:#e4572e;color:#fff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px;display:inline-block">Open the dashboard</a></p>
    </div>${FOOTER}</div>`;

  const ok = await resend('/emails', { from: Deno.env.get('FROM_EMAIL'), to, subject: `Today: door code ${d.door_code} · ${todo.length} to do`, html });
  return ok ? 'sent' : 'failed';
}

// 10:00 → "10am", 13:30 → "1:30pm"
const ampm = (t: string) => { const [h, m] = t.split(':').map(Number); return (h % 12 || 12) + (m ? ':' + String(m).padStart(2, '0') : '') + (h >= 12 ? 'pm' : 'am'); };

async function sendReminders(site: string) {
  const { data: people, error } = await admin.rpc('shift_reminders_today');
  if (error) return /shift_reminders_today/.test(error.message) ? 'not set up (run migration 013)' : 'error: ' + error.message;
  const list = (people || []) as { email: string; first_name: string; shifts: { role: string; start: string; end: string }[] }[];
  if (!list.length) return 'none booked today (or reminders are off)';
  const emails = list.map(p => {
    const shifts = p.shifts.map(x => `<div style="font-size:17px;margin:4px 0"><b>${esc(x.role)}</b> · ${esc(ampm(x.start))}–${esc(ampm(x.end))}</div>`).join('');
    const first = p.shifts[0];
    return {
      from: Deno.env.get('FROM_EMAIL'), to: [p.email],
      subject: `Reminder: you're volunteering today, ${ampm(first.start)}–${ampm(first.end)}`,
      html: `
  <div style="font-family:Arial,sans-serif;max-width:560px;color:#14323a">
    <div style="background:#12343b;color:#fff;padding:16px 20px;border-radius:10px 10px 0 0;font-size:18px;font-weight:bold">See you today! 👋</div>
    <div style="border:1px solid #dfe6e3;border-top:0;padding:18px 20px;border-radius:0 0 10px 10px;font-size:15px;line-height:1.5">
      <p style="margin:0 0 10px">Hi ${esc(p.first_name)}, thank you for giving your time today. You are booked for:</p>
      <div style="background:#e7f3f0;padding:10px 16px;border-radius:10px">${shifts}</div>
      <p>When you arrive, read today's door code on the board by the door and check in on the volunteer page. Check out when you leave, so your hours are counted.</p>
      <p><b>Can't make it?</b> Please cancel on the volunteer page as soon as you can, so someone else can take your place.</p>
      <p style="margin:20px 0 0"><a href="${site}/volunteer/" style="background:#e4572e;color:#fff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px;display:inline-block">Open the volunteer page</a></p>
      <p style="font-size:12px;color:#6b7b79;margin:16px 0 0">You get this because you booked a shift. Don't want these reminders? Reply to this email and let us know.</p>
    </div>${FOOTER}</div>`,
    };
  });
  const sent = await sendBatch(emails);
  return `${sent} of ${emails.length} reminder(s) sent`;
}

async function sendBatch(emails: unknown[]) {
  let sent = 0;
  for (let i = 0; i < emails.length; i += 100) if (await resend('/emails/batch', emails.slice(i, i + 100))) sent += Math.min(100, emails.length - i);
  return sent;
}

async function sendMonthly(site: string) {
  const { data: people, error } = await admin.rpc('monthly_rota_invites');
  if (error) return /monthly_rota_invites/.test(error.message) ? 'not set up (run migration 013)' : 'error: ' + error.message;
  const list = (people || []) as { email: string; first_name: string; month: string; roles: string[]; booked: number; short_days: string[] }[];
  if (!list.length) return 'nobody to invite (or the monthly email is off)';
  const emails = list.map(p => ({
    from: Deno.env.get('FROM_EMAIL'), to: [p.email],
    subject: `Please book your volunteering days for ${p.month}`,
    html: `
  <div style="font-family:Arial,sans-serif;max-width:560px;color:#14323a">
    <div style="background:#12343b;color:#fff;padding:16px 20px;border-radius:10px 10px 0 0;font-size:18px;font-weight:bold">The ${esc(p.month)} rota is open 📅</div>
    <div style="border:1px solid #dfe6e3;border-top:0;padding:18px 20px;border-radius:0 0 10px 10px;font-size:15px;line-height:1.5">
      <p style="margin:0 0 10px">Hi ${esc(p.first_name)}, thank you for everything you do. Please book the days you can help in <b>${esc(p.month)}</b>${p.roles?.length ? ` (${esc(p.roles.join(', '))})` : ''}, so we know who is coming.</p>
      ${p.booked > 0 ? `<p>You have already booked <b>${p.booked}</b> day${p.booked === 1 ? '' : 's'} – thank you! You can add more or make changes at any time.</p>` : ''}
      ${p.short_days?.length ? `<p style="margin-bottom:4px"><b>Days that still need help:</b></p><ul style="margin:0 0 10px;padding-left:20px">${p.short_days.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      <p style="margin:20px 0 0"><a href="${site}/volunteer/" style="background:#e4572e;color:#fff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px;display:inline-block">Book my days</a></p>
      <p style="font-size:12px;color:#6b7b79;margin:16px 0 0">You get this once a month because you volunteer with us. Don't want it? Reply to this email and let us know.</p>
    </div>${FOOTER}</div>`,
  }));
  const sent = await sendBatch(emails);
  return `${sent} of ${emails.length} invite(s) sent`;
}

// Photos of surplus offers that were deleted (or uploaded from forms never sent) – migration 015
async function cleanPhotos() {
  const { data, error } = await admin.rpc('orphan_offer_photos');
  if (error) return /orphan_offer_photos/.test(error.message) ? 'not set up (run migration 015)' : 'error: ' + error.message;
  const list = (data || []) as string[];
  let removed = 0;
  for (let i = 0; i < list.length; i += 100) { const { error: e } = await admin.storage.from('offers').remove(list.slice(i, i + 100)); if (!e) removed += Math.min(100, list.length - i); }
  return `${removed} old photo(s) removed`;
}
