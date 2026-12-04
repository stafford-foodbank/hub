-- =====================================================================
-- 012 – UK GDPR: retention periods, subject access and erasure
--   • Settings: how long each kind of record is kept (months).
--   • purge_expired_data(): deletes records that are past their period.
--     Runs every night at 03:15 (pg_cron) and admins can run it from Settings.
--   • admin_retention_review(): volunteers/staff with no activity for a long
--     time, so the manager can decide whether to delete them.
--   • export_person(id): everything held about a person, as JSON
--     (a volunteer can download their own; admins can download anyone's).
--   • admin_erase_person(id, confirm_name): deletes a person and their account.
-- Run once in Supabase → SQL Editor, after 001–011. Safe to run twice.
-- =====================================================================

alter table public.settings
  add column if not exists foodbank_keep_months   int not null default 36,
  add column if not exists attendance_keep_months int not null default 36,
  add column if not exists rejected_keep_months   int not null default 6,
  add column if not exists leaver_review_months   int not null default 24;

do $$ begin
  alter table public.settings add constraint settings_retention_check check (
    foodbank_keep_months between 6 and 120 and attendance_keep_months between 6 and 120
    and rejected_keep_months between 1 and 24 and leaver_review_months between 6 and 120);
exception when duplicate_object then null; end $$;

-- "Approved by", "issued by", "done by" … links must not stop a person being
-- deleted: make every such link clear itself (set null) instead of blocking.
do $$
declare c record;
begin
  for c in
    select con.conname, con.conrelid::regclass as tbl, a.attname
    from pg_constraint con
    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
    where con.contype = 'f' and con.confrelid = 'public.people'::regclass
      and con.confdeltype = 'a' and array_length(con.conkey, 1) = 1
  loop
    execute format('alter table %s alter column %I drop not null', c.tbl, c.attname);
    execute format('alter table %s drop constraint %I', c.tbl, c.conname);
    execute format('alter table %s add constraint %I foreign key (%I) references public.people (id) on delete set null',
                   c.tbl, c.conname, c.attname);
  end loop;
end $$;

create or replace function public.purge_expired_data()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s settings;
  n_fb int; n_att int; n_book int; n_rej int; n_done int;
begin
  -- auth.uid() is null only for cron / the service key (anon cannot call this at all)
  if not (auth.uid() is null or public.is_admin()) then raise exception 'Admins only.'; end if;
  select * into s from settings where id = 1;

  delete from foodbank_requests where created_at < now() - make_interval(months => s.foodbank_keep_months);
  get diagnostics n_fb = row_count;

  delete from attendance where work_date < london_today() - make_interval(months => s.attendance_keep_months);
  get diagnostics n_att = row_count;

  delete from bookings where shift_date < london_today() - make_interval(months => s.attendance_keep_months);
  get diagnostics n_book = row_count;

  delete from routine_done where work_date < london_today() - make_interval(months => s.attendance_keep_months);
  get diagnostics n_done = row_count;

  -- Applications that were turned down: delete the account after the set time.
  delete from auth.users u using people p
   where p.id = u.id and p.status = 'rejected' and not p.is_admin
     and coalesce(p.approved_at, p.created_at) < now() - make_interval(months => s.rejected_keep_months);
  get diagnostics n_rej = row_count;

  return jsonb_build_object('foodbank_requests', n_fb, 'attendance', n_att, 'bookings', n_book,
                            'routine_ticks', n_done, 'rejected_applications', n_rej, 'ran_at', now());
end $$;

create or replace function public.admin_retention_review()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s settings;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  select * into s from settings where id = 1;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.full_name, 'status', x.status, 'last_seen', x.last_seen) order by x.last_seen)
    from (
      select p.id, p.full_name, p.status,
             greatest(coalesce((select max(a.work_date) from attendance a where a.person_id = p.id), date '1900-01-01'),
                      coalesce((select max(b.shift_date) from bookings b where b.person_id = p.id), date '1900-01-01'),
                      (coalesce(p.approved_at, p.created_at) at time zone 'Europe/London')::date) as last_seen
      from people p
      where not p.is_admin and p.status in ('approved', 'inactive', 'pending')
    ) x
    where x.last_seen < london_today() - make_interval(months => s.leaver_review_months)), '[]'::jsonb);
end $$;

-- Everything we hold about one person (subject access request).
create or replace function public.export_person(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb; admin boolean := public.is_admin();
begin
  if not (admin or p_id = auth.uid()) then raise exception 'You can only download your own information.'; end if;
  select jsonb_build_object(
    'exported_at', now(),
    'controller', 'Staffordshire Community Hub CIC (company 09644409), 18 Gaolgate Street, Stafford ST16 2BQ',
    'person', to_jsonb(p),
    'roles', (select coalesce(jsonb_agg(jsonb_build_object('role', r.name, 'status', pr.status)), '[]') from person_roles pr join roles r on r.id = pr.role_id where pr.person_id = p_id),
    'induction', (select coalesce(jsonb_agg(to_jsonb(i) - 'person_id'), '[]') from induction_progress i where i.person_id = p_id),
    'bookings', (select coalesce(jsonb_agg(to_jsonb(b) - 'person_id' order by b.shift_date), '[]') from bookings b where b.person_id = p_id),
    'attendance', (select coalesce(jsonb_agg(to_jsonb(a) - 'person_id' order by a.work_date), '[]') from attendance a where a.person_id = p_id),
    'training_certificates', (select coalesce(jsonb_agg(to_jsonb(c) - 'person_id'), '[]') from certificates c where c.person_id = p_id),
    'certificates_of_volunteering', (select coalesce(jsonb_agg(to_jsonb(vc) - 'person_id'), '[]') from volunteer_certificates vc where vc.person_id = p_id),
    'team_profile', (select to_jsonb(t) - 'person_id' from team_profiles t where t.person_id = p_id),
    'tasks', (select coalesce(jsonb_agg(jsonb_build_object('title', t.title, 'date', t.due_date, 'status', t.status)), '[]') from tasks t where t.assigned_to = p_id),
    'news_written', (select coalesce(jsonb_agg(jsonb_build_object('title', n.title, 'status', n.status, 'created_at', n.created_at)), '[]') from news n where n.author_id = p_id),
    'staff_notes', case when admin then (select coalesce(jsonb_agg(to_jsonb(an) - 'person_id'), '[]') from admin_notes an where an.person_id = p_id) end
  ) into v from people p where p.id = p_id;
  if v is null then raise exception 'Person not found.'; end if;
  return v;
end $$;

-- Delete a person completely (right to erasure). The caller must type the
-- person's full name to confirm. Files in Storage are listed in the result so
-- the admin page can delete them too.
create or replace function public.admin_erase_person(p_id uuid, p_confirm text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_name text; v_files jsonb;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  if p_id = auth.uid() then raise exception 'You cannot delete your own account here.'; end if;
  select full_name into v_name from people where id = p_id;
  if v_name is null then raise exception 'Person not found.'; end if;
  if (select is_admin from people where id = p_id) then raise exception 'Remove their admin rights first.'; end if;
  if lower(btrim(coalesce(p_confirm, ''))) <> lower(btrim(v_name)) then raise exception 'Type the person''s full name exactly to confirm.'; end if;

  select jsonb_build_object(
    'certificates', (select coalesce(jsonb_agg(file_path), '[]') from certificates where person_id = p_id and file_path is not null),
    'avatars', (select coalesce(jsonb_agg(photo_path), '[]') from team_profiles where person_id = p_id and photo_path is not null))
  into v_files;

  delete from auth.users where id = p_id;      -- cascades to people and everything linked to them
  delete from people where id = p_id;          -- in case there is no auth user
  return jsonb_build_object('deleted', v_name, 'files', v_files);
end $$;

revoke execute on function public.purge_expired_data() from public, anon;
revoke execute on function public.admin_retention_review() from public, anon;
revoke execute on function public.export_person(uuid) from public, anon;
revoke execute on function public.admin_erase_person(uuid, text) from public, anon;
grant execute on function public.purge_expired_data() to authenticated;
grant execute on function public.admin_retention_review() to authenticated;
grant execute on function public.export_person(uuid) to authenticated;
grant execute on function public.admin_erase_person(uuid, text) to authenticated;

-- Nightly clean-up at 03:15 UK time-ish (cron runs in UTC). Needs the pg_cron
-- extension (Supabase → Integrations → Cron). If it is not available this
-- block only prints a notice; admins can still use "Run clean-up now".
do $$ begin
  begin create extension if not exists pg_cron; exception when others then null; end;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    execute $c$select cron.schedule('purge-expired-data', '15 3 * * *', 'select public.purge_expired_data()')$c$;
  else
    raise notice 'pg_cron not available: turn on Cron in Supabase, then run this file again.';
  end if;
end $$;
