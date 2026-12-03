// Supabase Edge Function: AI task suggestions (optional, costs a few pence a month).
// An admin presses "Suggest tasks with AI" in the dashboard. Claude reads a summary of
// the hub's day – counts, role names, short shifts, routine and open task titles, but
// NO names or personal details – and suggests up to 5 tasks. They are saved as
// "suggested" and nobody sees them until an admin approves them.
//
// Secret: ANTHROPIC_API_KEY (from console.anthropic.com → API keys). Optional: AI_MODEL.

import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  // 1. Only signed-in admins may ask
  const user = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
  const { data: isAdmin } = await user.rpc('is_admin');
  if (isAdmin !== true) return json({ error: 'Admins only' }, 403);
  const { data: me } = await user.auth.getUser();

  // 2. A summary of today, without any personal data
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: d, error } = await admin.rpc('admin_digest');
  if (error) return json({ error: error.message }, 500);
  const kinds: Record<string, number> = {};
  for (const t of d.todo as { kind: string }[]) kinds[t.kind] = (kinds[t.kind] || 0) + 1;
  const shortShifts = (d.todo as { kind: string; text: string }[]).filter(t => t.kind === 'shift').map(t => t.text);
  const summary = {
    date: d.date, weekday: new Date(d.date + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long' }),
    roles: d.roles, booked_today: d.booked_today, waiting_counts: kinds, short_shifts_next_7_days: shortShifts,
    existing_open_tasks: d.open_tasks, every_shift_routines: d.routines,
  };

  // 3. Ask Claude
  const prompt = `You help the manager of Staffordshire Community Hub, a community hub in Stafford, UK, that runs Stafford Foodbank,
a Community Social Supermarket and a Surplus Food Project, with volunteers. Here is a summary of today (JSON):
${JSON.stringify(summary)}
Suggest up to 5 practical, specific tasks for today or the next few days that would help the hub run well. Do not repeat existing open tasks or routines.
Reply with JSON only, in this shape:
{"tasks":[{"title":"short imperative, max 80 chars","details":"one sentence","role":"one of the role names or null for everyone","due_in_days":0,"priority":"normal or high"}]}`;
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': Deno.env.get('ANTHROPIC_API_KEY') ?? '', 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: Deno.env.get('AI_MODEL') || 'claude-haiku-5-5', max_tokens: 800, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!r.ok) return json({ error: 'AI request failed: ' + (await r.text()).slice(0, 200) }, 502);
  const out = await r.json();
  const text: string = out.content?.[0]?.text ?? '';
  let tasks: any[] = [];
  try { tasks = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)).tasks ?? []; } catch { return json({ error: 'AI reply was not readable' }, 502); }

  // 4. Save as "suggested" – an admin approves before anyone sees them
  const { data: roles } = await admin.from('roles').select('id,name');
  const roleId = (n: string | null) => roles?.find(r => r.name.toLowerCase() === String(n ?? '').toLowerCase())?.id ?? null;
  const today = new Date(d.date + 'T12:00:00');
  const rows = tasks.slice(0, 5).filter(t => t?.title).map(t => {
    const due = new Date(today); due.setDate(due.getDate() + Math.min(Math.max(Number(t.due_in_days) || 0, 0), 14));
    return { title: String(t.title).slice(0, 200), details: t.details ? String(t.details).slice(0, 500) : null, role_id: roleId(t.role),
      due_date: due.toISOString().slice(0, 10), priority: t.priority === 'high' ? 'high' : 'normal', status: 'suggested', source: 'ai', created_by: me.user?.id ?? null };
  });
  if (rows.length) { const { error: e } = await admin.from('tasks').insert(rows); if (e) return json({ error: e.message }, 500); }
  return json({ added: rows.length });
});
