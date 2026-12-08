#!/bin/bash
# Rebuilds supabase/database-update.sql from migrations 008 onwards.
# Run it after adding a new migration:  bash supabase/make-database-update.sh
# (Write every new migration so it is safe to run twice, and add a line to the Result table below.)
set -e
cd "$(dirname "$0")"
out=database-update.sql
{
cat <<'EOF'
-- =====================================================================
-- DATABASE UPDATE – brings an existing Staffordshire Community Hub database up to date.
--
-- Use this on the LIVE Supabase project: SQL Editor → New query → paste all → Run.
--   • Adds only what is missing (migrations 008 onwards) and leaves everything else as it is.
--   • Safe to run again and again.
--   • At the end it shows a table: every line should say OK.
-- For a brand-new, empty project, run the files in supabase/migrations/ in order instead (001 → last).
-- (This file is made by supabase/make-database-update.sh – do not edit it by hand.)
-- =====================================================================

-- Check the earlier files (001–007) are there before changing anything
do $$ begin
  if to_regclass('public.people') is null or to_regclass('public.foodbank_requests') is null
     or to_regclass('public.induction_progress') is null or to_regclass('public.volunteer_certificates') is null then
    raise exception 'This database is missing the earlier setup (files 001–007). Run them first, in order – see SETUP-AR, stage 2.';
  end if;
end $$;

EOF
for f in migrations/0*.sql; do
  n=$(basename "$f" | cut -c1-3)
  if [ "$n" -ge 8 ] 2>/dev/null || [ "$n" \> "007" ]; then
    printf -- '-- ######################## %s ########################\n' "$(basename "$f" .sql)"; cat "$f"; printf '\n'
  fi
done
cat <<'EOF'
-- ######################## Result ########################
select item as "Check", result as "Result" from (values
  (1, 'Tables from the first setup (001–007)',
      case when to_regclass('public.volunteer_certificates') is not null then 'OK' else 'MISSING' end),
  (2, 'Admin alerts use the hub''s own address (008)',
      case when (select 'staffordshirecommunityhub@gmail.com' = any(admin_emails) from public.settings where id = 1)
           then 'Still the old Gmail – change it in Admin → Settings' else 'OK' end),
  (3, 'Foodbank form signature (009)',
      case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'foodbank_requests' and column_name = 'signature') then 'OK' else 'MISSING' end),
  (4, 'Foodbank inbox setting (009)',
      case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'settings' and column_name = 'foodbank_email') then 'OK' else 'MISSING' end),
  (5, 'Drawn signatures: induction and Volunteer Agreement (010)',
      case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'induction_progress' and column_name = 'drawing')
            and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'people' and column_name = 'agreement_drawing')
            and exists (select 1 from pg_proc where proname = 'submit_induction' and pronargs = 4) then 'OK' else 'MISSING' end),
  (6, 'Home page welcome section (011)',
      case when exists (select 1 from pg_proc where proname = 'public_welcome')
            and (select welcome is not null from public.settings where id = 1) then 'OK' else 'MISSING' end),
  (10, 'Data retention, download and delete tools (012)',
      case when exists (select 1 from pg_proc where proname = 'purge_expired_data')
            and exists (select 1 from pg_proc where proname = 'admin_erase_person')
            and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'settings' and column_name = 'foodbank_keep_months') then 'OK' else 'MISSING' end),
  (11, 'Nightly clean-up (012)',
      case when exists (select 1 from pg_extension where extname = 'pg_cron') then 'OK – runs every night'
           else 'Turn on Cron (Integrations → Cron), then run this file again' end),
  (12, 'Volunteer reminder emails: shift day and monthly rota email (013)',
      case when exists (select 1 from pg_proc where proname = 'shift_reminders_today')
            and exists (select 1 from pg_proc where proname = 'monthly_rota_invites') then 'OK' else 'MISSING' end),
  (13, 'Monthly rota email goes out before the month starts (014)',
      case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'settings' and column_name = 'monthly_rota_day')
           then 'OK – on day ' || (select monthly_rota_day from public.settings where id = 1) || ' of each month' else 'MISSING' end),
  (14, 'Give your surplus: offers, photos, admin approval and drivers (015)',
      case when to_regclass('public.surplus_offers') is not null and exists (select 1 from pg_proc where proname = 'admin_review_offer')
            and exists (select 1 from storage.buckets where id = 'offers') and exists (select 1 from public.roles where name = 'Collections driver')
           then 'OK – now add the surplus_offers webhook (see SETUP-AR)' else 'MISSING' end),
  (15, 'Impact numbers on the home page (016)',
      case when to_regclass('public.impact_years') is not null and exists (select 1 from pg_proc where proname = 'public_impact')
           then 'OK – add figures from before the system in Admin → Settings' else 'MISSING' end),
  (16, 'Foodbank works by referral – Citizens Advice first (017)',
      case when exists (select 1 from pg_trigger where tgname = 'foodbank_referral_only')
           then 'OK – people can refer themselves: ' || case when (select allow_self_referral from public.settings where id = 1) then 'ALLOWED' else 'no' end else 'MISSING' end),
  (7, 'Admin emails now',  (select array_to_string(admin_emails, ', ') from public.settings where id = 1)),
  (8, 'Foodbank inbox now', (select coalesce(foodbank_email, '(not set)') from public.settings where id = 1)),
  (9, 'Welcome section now', (select case when (welcome->>'enabled')::boolean is false then 'hidden' else 'shown' end from public.settings where id = 1))
) t(n, item, result) order by n;
EOF
} > "$out"
echo "Made $out"
