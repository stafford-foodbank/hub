// Supabase Edge Function: sends emails when something happens in the database.
// Triggered by Database Webhooks (see README, Phase 4):
//   • people INSERT                → admins: "new volunteer waiting for approval"
//   • people UPDATE to approved    → the volunteer: "you're approved"
//   • foodbank_requests INSERT     → admins: "new foodbank request" (no personal details beyond the first name)
//
// Secrets (Supabase → Edge Functions → Secrets):
//   RESEND_API_KEY   – from resend.com
//   FROM_EMAIL       – e.g. "Staffordshire Community Hub <info@staffordshirecommunityhub.org>" (domain verified in Resend;
//                      info@ is a real address, so replies reach the team)
//   WEBHOOK_SECRET   – any long random text; the same value goes in the webhook's "x-webhook-secret" header
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided automatically.

import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

async function send(to: string[], subject: string, html: string) {
  if (!to.length) return;
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: Deno.env.get('FROM_EMAIL'), to, subject, html }),
  });
  if (!r.ok) console.error('Email failed', r.status, await r.text());
}

const box = (title: string, body: string, link: string, label: string) => `
  <div style="font-family:Arial,sans-serif;max-width:560px;color:#14323a">
    <div style="background:#12343b;color:#fff;padding:16px 20px;border-radius:10px 10px 0 0;font-size:18px;font-weight:bold">${title}</div>
    <div style="border:1px solid #dfe6e3;border-top:0;padding:18px 20px;border-radius:0 0 10px 10px;font-size:15px;line-height:1.5">${body}
      <p style="margin:20px 0 0"><a href="${link}" style="background:#e4572e;color:#fff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px;display:inline-block">${label}</a></p>
    </div></div>`;

Deno.serve(async req => {
  if (req.headers.get('x-webhook-secret') !== Deno.env.get('WEBHOOK_SECRET')) return new Response('Forbidden', { status: 403 });
  const { type, table, record, old_record } = await req.json();
  const { data: s } = await admin.from('settings').select('admin_emails, site_url').eq('id', 1).single();
  const site = (s?.site_url || '').replace(/\/$/, '');
  const admins: string[] = s?.admin_emails || [];

  if (table === 'people' && type === 'INSERT') {
    // roles are added a moment after the person, so wait briefly
    await new Promise(r => setTimeout(r, 1500));
    const { data: roles } = await admin.from('person_roles').select('roles(name)').eq('person_id', record.id);
    const names = (roles || []).map((r: any) => r.roles?.name).filter(Boolean).join(', ');
    await send(admins, `New volunteer waiting for approval: ${record.full_name}`,
      box('New volunteer request', `<p><b>${esc(record.full_name)}</b> has asked to join as: <b>${esc(names || '—')}</b>.</p><p>Please review and approve or reject the request.</p>`,
        `${site}/admin/#approvals`, 'Review request'));
  }

  if (table === 'people' && type === 'UPDATE' && old_record?.status !== 'approved' && record.status === 'approved') {
    await send([record.email], 'You are approved – welcome to Staffordshire Community Hub!',
      box('Welcome to the team!', `<p>Hi ${esc(String(record.full_name).split(' ')[0])},</p><p>Your volunteer request has been approved. Please sign in to complete your details and the short online induction – then you can book your first shift.</p>`,
        `${site}/volunteer/`, 'Sign in'));
  }

  if (table === 'foodbank_requests' && type === 'INSERT') {
    const flags = [record.allergies ? 'ALLERGY' : '', record.limit_alert ? 'VISIT LIMIT' : ''].filter(Boolean).join(' · ');
    await send(admins, `${flags ? '⚠️ ' + flags + ' · ' : ''}New foodbank request ${record.ref || ''}`,
      box('New Stafford Foodbank request', `<p>A new request has arrived from <b>${esc(String(record.full_name).split(' ')[0])}</b>${record.submitted_by === 'referrer' ? ` (referred by ${esc(record.referrer_org)})` : ''}.</p>
        <p>Household: <b>${esc(record.under5 + record.under10 + record.under18 + record.adults)}</b> · ${esc(record.stage)}</p>
        ${flags ? `<p style="color:#c0392b;font-weight:bold">${esc(flags)}</p>` : ''}<p>Full details are in the admin dashboard (they are not sent by email to keep them safe).</p>`,
        `${site}/admin/#foodbank`, 'Open the request'));
  }
  return new Response('ok');
});
