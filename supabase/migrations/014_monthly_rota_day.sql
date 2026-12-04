-- =====================================================================
-- 014 – Send the monthly "please book next month" email BEFORE the month starts.
--   • Setting: monthly_rota_day (1–28, default 25) – the day of the month on which
--     the "daily-digest" function emails volunteers about the coming month.
--     Admin → Settings. Example: 25 → on 25 December they are asked to book January.
-- Run once in Supabase → SQL Editor, after 013. Safe to run twice.
-- =====================================================================

alter table public.settings
  add column if not exists monthly_rota_day int not null default 25;

do $$ begin
  alter table public.settings add constraint settings_monthly_rota_day_check check (monthly_rota_day between 1 and 28);
exception when duplicate_object then null; end $$;
