-- =====================================================================
-- 013 – Reminder emails for volunteers (sent by the "daily-digest" function at 07:00)
--   • Shift reminder: on the morning of each booked shift.
--   • Monthly rota email: once a month (day set in 014), "please book next month",
--     with the days in their roles that still need people.
--   • Settings: shift_reminders and monthly_rota_email (both on) – Admin → Settings.
--   • shift_reminders_today(): who is booked today, one row per person with
--     their roles and times. Used only by the "daily-digest" Edge Function
--     (service key), which emails each of them at 07:00.
--   The reminder never contains the door code: volunteers still read it on
--   the board at the hub, so check-in proves they are really there.
-- Run once in Supabase → SQL Editor, after 001–012. Safe to run twice.
-- =====================================================================

alter table public.settings
  add column if not exists shift_reminders boolean not null default true,
  add column if not exists monthly_rota_email boolean not null default true;

create or replace function public.shift_reminders_today()
returns jsonb language sql stable security definer set search_path = public as $$
  select case when not coalesce((select shift_reminders from settings where id = 1), true) then '[]'::jsonb
  else coalesce((
    select jsonb_agg(jsonb_build_object(
             'email', p.email,
             'first_name', split_part(btrim(p.full_name), ' ', 1),
             'shifts', x.shifts) order by p.full_name)
    from people p
    join lateral (
      select jsonb_agg(jsonb_build_object('role', r.name, 'start', to_char(r.start_time, 'HH24:MI'), 'end', to_char(r.end_time, 'HH24:MI'))
                       order by r.start_time, r.sort) as shifts
      from bookings b join roles r on r.id = b.role_id
      where b.person_id = p.id and b.shift_date = london_today() and b.status = 'booked'
    ) x on x.shifts is not null
    where p.status = 'approved' and coalesce(p.email, '') <> ''), '[]'::jsonb)
  end
$$;

-- Volunteers who can book (approved, induction done, at least one bookable role),
-- for the month after the given day: how many shifts they have booked already
-- and up to 8 days that still need people in their roles.
create or replace function public.monthly_rota_invites(p_day date default london_today())
returns jsonb language sql stable security definer set search_path = public as $$
  with m as (select (date_trunc('month', p_day) + interval '1 month')::date as d0,
                    (date_trunc('month', p_day) + interval '2 months' - interval '1 day')::date as d1),
  short as (   -- (role, day) pairs in that month below the minimum
    select r.id as role_id, g::date as day
    from roles r, m, generate_series(m.d0, m.d1, interval '1 day') g
    where r.active and r.bookable and extract(isodow from g)::int = any (r.days)
      and (select count(*) from bookings b where b.role_id = r.id and b.shift_date = g::date and b.status = 'booked') < r.min_per_day)
  select case when not coalesce((select monthly_rota_email from settings where id = 1), true) then '[]'::jsonb
  else coalesce((
    select jsonb_agg(jsonb_build_object(
             'email', p.email,
             'first_name', split_part(btrim(p.full_name), ' ', 1),
             'month', to_char((select d0 from m), 'FMMonth YYYY'),
             'roles', (select jsonb_agg(r.name order by r.sort) from roles r where r.id = any (my_role_ids(p.id)) and r.active and r.bookable),
             'booked', (select count(*) from bookings b, m where b.person_id = p.id and b.status = 'booked' and b.shift_date between m.d0 and m.d1),
             'short_days', coalesce((select jsonb_agg(to_char(x.day, 'FMDay FMDD FMMonth') order by x.day) from (
                 select distinct s.day from short s
                 where s.role_id = any (my_role_ids(p.id))
                   and not exists (select 1 from bookings b where b.person_id = p.id and b.shift_date = s.day and b.status = 'booked')
                 order by s.day limit 8) x), '[]'::jsonb))
           order by p.full_name)
    from people p
    where p.status = 'approved' and p.induction_completed_at is not null and coalesce(p.email, '') <> ''
      and exists (select 1 from roles r where r.id = any (my_role_ids(p.id)) and r.active and r.bookable)), '[]'::jsonb)
  end
$$;

revoke execute on function public.shift_reminders_today() from public, anon, authenticated;
revoke execute on function public.monthly_rota_invites(date) from public, anon, authenticated;
