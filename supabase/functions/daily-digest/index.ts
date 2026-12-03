// Supabase Edge Function: morning email to the managers.
// "Good morning – here is today": door code, who is booked, and the to-do list
// (approvals, foodbank requests, short shifts, probation, certificates, news…).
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
  const { data: s } = await admin.from('settings').select('admin_emails, site_url').eq('id', 1).single();
  const site = (s?.site_url || '').replace(/\/$/, '');
  const to: string[] = s?.admin_emails || [];
  if (!to.length) return new Response('No admin emails set');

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
    </div></div>`;

  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: Deno.env.get('FROM_EMAIL'), to, subject: `Today: door code ${d.door_code} · ${todo.length} to do`, html }),
  });
  return new Response(r.ok ? 'sent' : await r.text(), { status: r.ok ? 200 : 500 });
});
