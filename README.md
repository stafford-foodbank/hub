# Staffordshire Community Hub – website and systems

One repository for the hub's public website and its three online systems:

| Page | Path | Who uses it |
|---|---|---|
| Public website | `docs/index.html` | Everyone |
| Stafford Foodbank emergency form | `docs/foodbank/` | People in crisis, or organisations referring them |
| Volunteer portal | `docs/volunteer/` | Volunteers and staff: join → approval → details + signed agreement → signed induction → rota → check in → today's tasks; certificates; team profile; write news |
| Volunteer certificate | `docs/certificate/?c=…` | Printable certificate issued by the hub + public check that it is genuine |
| Admin dashboard | `docs/admin/` | Eileen and managers: to-do list, tasks (+ AI suggestions), approvals, people + probation, rota, attendance, foodbank requests, certificates, news & team approval, settings |

**Step-by-step setup (Arabic):** [`SETUP-AR.md`](SETUP-AR.md)

## How it fits together

```
Browser (GitHub Pages, docs/)  ──HTTPS──▶  Supabase (London)
  plain HTML + CSS + JavaScript             PostgreSQL database
  no build step                             Row Level Security on every table
                                            Functions in supabase/migrations/003_functions.sql
                                            Edge Function "notify" → emails (Resend)
```

* The pages only hold the **public anon key**. Every table has Row Level Security, so the key cannot read private data.
* The public foodbank form can only **submit** (via `submit_foodbank_request`). It can never read requests.
* Volunteers can only see and edit their own record. Booking, check-in and induction go through checked database functions.
* Admins (`people.is_admin = true`) can see and manage everything.

## Folders

```
docs/                    → the website (GitHub Pages serves this folder)
  assets/css/app.css     → shared design for the app pages
  assets/js/config.js    → Supabase URL + anon key (edit this)
  assets/js/lib.js       → shared helpers (escaping, rpc, toasts, CSV, location)
  assets/js/*.js         → one script per page
supabase/migrations/     → database: run 001 → 014 in order in the Supabase SQL editor (live database: supabase/database-update.sql)
supabase/functions/      → Edge Functions: notify (emails on events + PDFs: signed foodbank form, welcome pack, signed induction record, certificate), daily-digest (07:00 email), suggest-tasks (optional AI)
tests/                   → database security tests + page previews
```

## Testing

```bash
# Database security & logic tests (needs a local PostgreSQL 16)
psql -c "create database hub" && for f in tests/supabase_stub.sql supabase/migrations/00*.sql; do psql -d hub -f $f; done
tests/db.sh                                  # starts a local Postgres, loads everything, runs 187 checks

# Page previews with fake data (needs Playwright)
node tests/ui/preview.mjs                    # screenshots in tests/ui/shots/
```

## Working on it

Open the folder in VS Code with the recommended extensions (`.vscode/extensions.json`), including **Claude Code**.
`CLAUDE.md` explains the conventions so Claude can help safely.
