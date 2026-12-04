-- =====================================================================
-- 016 – Public impact numbers on the home page ("Our impact")
--   • impact_years: totals per year, never names.
--       kind 'manual'   – figures from before this system (old sheets, paper),
--                         typed in once by an admin (Admin → Settings → Impact).
--       kind 'archived' – added automatically by the nightly clean-up just
--                         before old personal records are deleted, so the
--                         totals stay right after the details are gone.
--   • public_impact(): this year and all years, = manual + archived + live data.
--     Anyone can read it (the website calls it). Numbers below 5 are hidden.
--   • Setting impact_public (on): Admin → Settings.
-- Run once in Supabase → SQL Editor, after 015. Safe to run twice.
-- =====================================================================

alter table public.settings add column if not exists impact_public boolean not null default true;

create table if not exists public.impact_years (
  year             int  not null check (year between 2000 and 2100),
  kind             text not null check (kind in ('manual', 'archived')),
  people_fed       int     not null default 0 check (people_fed >= 0),
  parcels          int     not null default 0 check (parcels >= 0),
  volunteer_hours  numeric not null default 0 check (volunteer_hours >= 0),
  kg_saved         numeric not null default 0 check (kg_saved >= 0),
  donations        int     not null default 0 check (donations >= 0),
  updated_at       timestamptz not null default now(),
  primary key (year, kind)
);
alter table public.impact_years enable row level security;
revoke all on public.impact_years from anon;
grant select, insert, update, delete on public.impact_years to authenticated;
drop policy if exists impact_admin_read on public.impact_years;
drop policy if exists impact_admin_write on public.impact_years;
create policy impact_admin_read  on public.impact_years for select to authenticated using (public.is_admin());
create policy impact_admin_write on public.impact_years for all to authenticated
  using (public.is_admin() and kind = 'manual') with check (public.is_admin() and kind = 'manual');

-- Live totals per year from the records we still hold
create or replace function public.impact_live()
returns table (year int, people_fed bigint, parcels bigint, volunteer_hours numeric, kg_saved numeric, donations bigint)
language sql stable security definer set search_path = public as $$
  with y as (
    select extract(year from created_at at time zone 'Europe/London')::int y, sum(coalesce(people_fed, household)) pf, count(*) pc, 0::numeric h, 0::numeric kg, 0::bigint dn
      from foodbank_requests where status <> 'cancelled' group by 1
    union all
    select extract(year from work_date)::int, 0, 0, sum(coalesce(hours, 0)), 0, 0 from attendance group by 1
    union all
    select extract(year from collected_at at time zone 'Europe/London')::int, 0, 0, 0, sum(coalesce(collected_kg, 0)), count(*)
      from surplus_offers where status = 'collected' and collected_at is not null group by 1)
  select y, sum(pf)::bigint, sum(pc)::bigint, sum(h), sum(kg), sum(dn)::bigint from y group by y
$$;

create or replace function public.public_impact()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_year int := extract(year from now() at time zone 'Europe/London')::int;
  hide constant int := 5;
  t record; a record; v_since int;
begin
  if not coalesce((select impact_public from settings where id = 1), true) then return jsonb_build_object('enabled', false); end if;
  with all_rows as (
    select year, people_fed::numeric pf, parcels::numeric pc, volunteer_hours h, kg_saved kg, donations::numeric dn from impact_years
    union all
    select year, people_fed, parcels, volunteer_hours, kg_saved, donations from impact_live())
  select
    coalesce(sum(pf) filter (where year = v_year), 0) pf_y, coalesce(sum(pc) filter (where year = v_year), 0) pc_y,
    coalesce(sum(h) filter (where year = v_year), 0) h_y, coalesce(sum(kg) filter (where year = v_year), 0) kg_y, coalesce(sum(dn) filter (where year = v_year), 0) dn_y,
    coalesce(sum(pf), 0) pf_a, coalesce(sum(pc), 0) pc_a, coalesce(sum(h), 0) h_a, coalesce(sum(kg), 0) kg_a, coalesce(sum(dn), 0) dn_a,
    min(year) filter (where pf + pc + h + kg + dn > 0) since
  into t from all_rows;
  return jsonb_build_object(
    'enabled', true, 'year', v_year, 'since', t.since,
    'this_year', jsonb_build_object(
      'people_fed', case when t.pf_y < hide then 0 else round(t.pf_y) end, 'parcels', case when t.pc_y < hide then 0 else round(t.pc_y) end,
      'volunteer_hours', case when t.h_y < hide then 0 else round(t.h_y) end, 'kg_saved', case when t.kg_y < hide then 0 else round(t.kg_y) end,
      'donations', case when t.dn_y < hide then 0 else round(t.dn_y) end),
    'all_time', jsonb_build_object(
      'people_fed', case when t.pf_a < hide then 0 else round(t.pf_a) end, 'parcels', case when t.pc_a < hide then 0 else round(t.pc_a) end,
      'volunteer_hours', case when t.h_a < hide then 0 else round(t.h_a) end, 'kg_saved', case when t.kg_a < hide then 0 else round(t.kg_a) end,
      'donations', case when t.dn_a < hide then 0 else round(t.dn_a) end),
    'volunteers', (select case when count(*) < hide then 0 else count(*) end from people where status = 'approved'));
end $$;

-- Add totals of records about to be deleted into impact_years ('archived')
create or replace function public.impact_archive(p_year int, p_pf numeric, p_pc numeric, p_h numeric, p_kg numeric, p_dn numeric)
returns void language sql security definer set search_path = public as $$
  insert into impact_years as i (year, kind, people_fed, parcels, volunteer_hours, kg_saved, donations)
  values (p_year, 'archived', coalesce(p_pf, 0), coalesce(p_pc, 0), coalesce(p_h, 0), coalesce(p_kg, 0), coalesce(p_dn, 0))
  on conflict (year, kind) do update set people_fed = i.people_fed + excluded.people_fed, parcels = i.parcels + excluded.parcels,
    volunteer_hours = i.volunteer_hours + excluded.volunteer_hours, kg_saved = i.kg_saved + excluded.kg_saved,
    donations = i.donations + excluded.donations, updated_at = now()
$$;

-- The nightly clean-up (as in 015), now keeping the totals first
create or replace function public.purge_expired_data()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s settings; r record;
  n_fb int; n_att int; n_book int; n_rej int; n_done int; n_offer int;
begin
  -- auth.uid() is null only for cron / the service key (anon cannot call this at all)
  if not (auth.uid() is null or public.is_admin()) then raise exception 'Admins only.'; end if;
  select * into s from settings where id = 1;

  for r in select extract(year from created_at at time zone 'Europe/London')::int y, sum(coalesce(people_fed, household)) pf, count(*) pc
             from foodbank_requests where created_at < now() - make_interval(months => s.foodbank_keep_months) and status <> 'cancelled' group by 1
  loop perform impact_archive(r.y, r.pf, r.pc, 0, 0, 0); end loop;
  delete from foodbank_requests where created_at < now() - make_interval(months => s.foodbank_keep_months);
  get diagnostics n_fb = row_count;

  for r in select extract(year from work_date)::int y, sum(coalesce(hours, 0)) h
             from attendance where work_date < london_today() - make_interval(months => s.attendance_keep_months) group by 1
  loop perform impact_archive(r.y, 0, 0, r.h, 0, 0); end loop;
  delete from attendance where work_date < london_today() - make_interval(months => s.attendance_keep_months);
  get diagnostics n_att = row_count;

  delete from bookings where shift_date < london_today() - make_interval(months => s.attendance_keep_months);
  get diagnostics n_book = row_count;
  delete from routine_done where work_date < london_today() - make_interval(months => s.attendance_keep_months);
  get diagnostics n_done = row_count;

  for r in select extract(year from collected_at at time zone 'Europe/London')::int y, sum(coalesce(collected_kg, 0)) kg, count(*) dn
             from surplus_offers where created_at < now() - make_interval(months => s.offers_keep_months) and status = 'collected' and collected_at is not null group by 1
  loop perform impact_archive(r.y, 0, 0, 0, r.kg, r.dn); end loop;
  delete from surplus_offers where created_at < now() - make_interval(months => s.offers_keep_months);
  get diagnostics n_offer = row_count;            -- their photos are removed by the morning function (orphan_offer_photos)

  delete from auth.users u using people p
   where p.id = u.id and p.status = 'rejected' and not p.is_admin
     and coalesce(p.approved_at, p.created_at) < now() - make_interval(months => s.rejected_keep_months);
  get diagnostics n_rej = row_count;

  return jsonb_build_object('foodbank_requests', n_fb, 'attendance', n_att, 'bookings', n_book, 'routine_ticks', n_done,
                            'surplus_offers', n_offer, 'rejected_applications', n_rej, 'ran_at', now());
end $$;

-- For the admin page: live totals per year, so the admin can see what is already counted
create or replace function public.admin_impact_live()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('year', l.year, 'people_fed', l.people_fed + coalesce(a.people_fed, 0), 'parcels', l.parcels + coalesce(a.parcels, 0),
                     'volunteer_hours', round(l.volunteer_hours + coalesce(a.volunteer_hours, 0)), 'kg_saved', round(l.kg_saved + coalesce(a.kg_saved, 0)),
                     'donations', l.donations + coalesce(a.donations, 0)) order by l.year desc)
                   from impact_live() l left join impact_years a on a.year = l.year and a.kind = 'archived'), '[]'::jsonb);
end $$;

revoke execute on function public.public_impact(), public.impact_live(), public.impact_archive(int, numeric, numeric, numeric, numeric, numeric),
  public.admin_impact_live() from public, anon;
grant execute on function public.public_impact() to anon, authenticated;
grant execute on function public.admin_impact_live() to authenticated;
revoke execute on function public.impact_live(), public.impact_archive(int, numeric, numeric, numeric, numeric, numeric) from authenticated;
