-- =====================================================================
-- Security: Row Level Security (who can see and change which rows)
--
--   Public (not logged in) : can read active roles; can only SUBMIT a foodbank
--                            request through the submit_foodbank_request function.
--   Volunteer / staff      : can see and edit their own record only; everything
--                            else goes through checked functions (003_functions.sql).
--   Admin (Eileen etc.)    : can see and manage everything.
-- =====================================================================

-- ---------- Helper checks (security definer so they can read people safely) ----------
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from people where id = auth.uid() and is_admin and status = 'approved');
$$;

create or replace function public.is_approved()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from people where id = auth.uid() and status = 'approved');
$$;

-- ---------- Turn on RLS everywhere ----------
alter table public.settings            enable row level security;
alter table public.roles               enable row level security;
alter table public.people              enable row level security;
alter table public.admin_notes         enable row level security;
alter table public.person_roles        enable row level security;
alter table public.induction_modules   enable row level security;
alter table public.induction_progress  enable row level security;
alter table public.bookings            enable row level security;
alter table public.attendance          enable row level security;
alter table public.foodbank_requests   enable row level security;

-- settings: admins only (the door-code secret lives here)
create policy settings_admin_all on public.settings
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- roles: everyone can read active roles (needed for the join form); admins manage
create policy roles_read on public.roles
  for select to anon, authenticated using (active or public.is_admin());
create policy roles_admin_write on public.roles
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- people: own row or admin. New rows only through register_person().
create policy people_read on public.people
  for select to authenticated using (id = auth.uid() or public.is_admin());
create policy people_update on public.people
  for update to authenticated using (id = auth.uid() or public.is_admin())
  with check (id = auth.uid() or public.is_admin());
create policy people_admin_delete on public.people
  for delete to authenticated using (public.is_admin());

-- admin notes: admins only
create policy notes_admin_all on public.admin_notes
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- person_roles: see own; ask for an extra role (status 'requested' only); admins decide
create policy person_roles_read on public.person_roles
  for select to authenticated using (person_id = auth.uid() or public.is_admin());
create policy person_roles_request on public.person_roles
  for insert to authenticated with check (
    (person_id = auth.uid() and status = 'requested') or public.is_admin());
create policy person_roles_admin_update on public.person_roles
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy person_roles_admin_delete on public.person_roles
  for delete to authenticated using (public.is_admin());

-- induction modules hold the answers, so only admins read the table directly.
-- Volunteers get questions WITHOUT answers through get_induction().
create policy induction_admin_all on public.induction_modules
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy induction_progress_read on public.induction_progress
  for select to authenticated using (person_id = auth.uid() or public.is_admin());
create policy induction_progress_admin on public.induction_progress
  for delete to authenticated using (public.is_admin());

-- bookings & attendance: read own (admins all). Writes go through functions.
create policy bookings_read on public.bookings
  for select to authenticated using (person_id = auth.uid() or public.is_admin());
create policy bookings_admin_write on public.bookings
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy attendance_read on public.attendance
  for select to authenticated using (person_id = auth.uid() or public.is_admin());
create policy attendance_admin_write on public.attendance
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- foodbank requests: admins only. The public submits through submit_foodbank_request().
create policy foodbank_admin_read on public.foodbank_requests
  for select to authenticated using (public.is_admin());
create policy foodbank_admin_update on public.foodbank_requests
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy foodbank_admin_delete on public.foodbank_requests
  for delete to authenticated using (public.is_admin());

-- ---------- Protect sensitive columns on people ----------
-- A volunteer may edit their own contact/application details, but never their
-- status, admin flag, approval or completion dates. Trusted functions set the
-- 'app.trusted' flag for the length of one transaction.
create or replace function public.people_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  -- Changes made in the Supabase dashboard/SQL editor, or by the checked
  -- functions in 003_functions.sql, are allowed.
  if current_user not in ('authenticated', 'anon')
     or coalesce(current_setting('app.trusted', true), '') = 'on' then
    return new;
  end if;
  if public.is_admin() then
    -- Stop an admin removing their own admin rights by mistake
    if new.id = auth.uid() and old.is_admin and not new.is_admin then
      raise exception 'You cannot remove your own admin access.';
    end if;
    if new.status = 'approved' and old.status <> 'approved' then
      new.approved_at := now();
      new.approved_by := auth.uid();
    end if;
    return new;
  end if;
  new.id                       := old.id;
  new.email                    := old.email;
  new.status                   := old.status;
  new.is_admin                 := old.is_admin;
  new.person_type              := old.person_type;
  new.created_at               := old.created_at;
  new.approved_at              := old.approved_at;
  new.approved_by              := old.approved_by;
  new.application_completed_at := old.application_completed_at;
  new.induction_completed_at   := old.induction_completed_at;
  return new;
end $$;

create trigger people_guard before update on public.people
  for each row execute function public.people_guard();

-- ---------- Table privileges (RLS still applies on top) ----------
-- Given explicitly, so the system works even if "Grant API access to new tables" was turned off.
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke all on all tables in schema public from anon;
grant select on public.roles to anon;
grant usage on schema public to anon, authenticated;
