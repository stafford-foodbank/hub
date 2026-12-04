# Notes for Claude Code

Project: website + foodbank form + volunteer portal + admin dashboard for Staffordshire Community Hub CIC (Stafford, UK).
The owner (Hassan) is learning; explain changes simply, in Arabic if he writes in Arabic.

## Stack and rules
- `docs/` is served as-is by GitHub Pages. Plain HTML/CSS/ES-module JavaScript. **No build step, no npm in the site.**
- Supabase JS is loaded from jsDelivr with a pinned version in `docs/assets/js/lib.js`.
- **Always escape data with `esc()`** before putting it in HTML. Never use `innerHTML` with unescaped values.
- Database changes go in a **new numbered migration** in `supabase/migrations/` (never edit an applied one in production).
- Every table has Row Level Security. Volunteers write only through `security definer` functions that check `auth.uid()`.
  Admin checks use `public.is_admin()`. Sensitive `people` columns are protected by the `people_guard` trigger.
- Never put the `service_role` key, passwords or personal data in the repository.
- Foodbank client data is sensitive (health, refugee status): keep it out of logs; admins only. The only emails that carry it are the signed PDF copies from `notify` (foodbank form, induction record), and those go only to addresses on the hub's own domain (`HUB_DOMAIN`); everyone else gets a short alert without details.
- UK English in the interface. Dates in Europe/London.

## Before finishing a change
1. Run the database tests: `tests/db.sh` (local Postgres 16; see README).
2. Add a test in `tests/run_tests.py` for any new rule or function.
3. Check pages on a phone width (390px) and desktop: `node tests/ui/preview.mjs`.
4. Commit with a clear message.
