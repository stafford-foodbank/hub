-- =====================================================================
-- 007 – Volunteer certificates issued BY the hub
--   Eileen (or an admin) confirms that a person volunteered with the hub:
--   dates, hours, roles, skills shown and a personal statement, signed with her name.
--   The volunteer gets a printable certificate page, and anyone (e.g. an employer)
--   can check it is genuine with its private verification link.
-- Run once in Supabase → SQL Editor, after 001–006.
-- =====================================================================

create table if not exists public.volunteer_certificates (
  id               bigint generated always as identity primary key,
  cert_no          text unique,
  person_id        uuid not null references public.people (id) on delete cascade,
  person_name      text not null check (length(person_name) between 2 and 120),
  period_from      date not null,
  period_to        date,                       -- empty = still volunteering
  hours            numeric(7, 1) not null default 0 check (hours >= 0),
  roles            text,
  skills           text[] not null default '{}',
  statement        text not null check (length(statement) between 20 and 2000),
  signatory_name   text not null check (length(signatory_name) between 2 and 120),
  signatory_title  text,
  issued_by        uuid references public.people (id),
  issued_at        timestamptz not null default now(),
  verify_code      text not null unique default substr(md5(random()::text || clock_timestamp()::text), 1, 12),
  revoked          boolean not null default false,
  revoked_reason   text,
  check (period_to is null or period_to >= period_from)
);

alter table public.volunteer_certificates enable row level security;
create policy vcert_read on public.volunteer_certificates for select to authenticated using (person_id = auth.uid() or public.is_admin());
create policy vcert_admin_insert on public.volunteer_certificates for insert to authenticated with check (public.is_admin());
create policy vcert_admin_update on public.volunteer_certificates for update to authenticated using (public.is_admin()) with check (public.is_admin());
grant select, insert, update on public.volunteer_certificates to authenticated;
revoke all on public.volunteer_certificates from anon;

-- Certificate number SCH-2026-0001, and who issued it
create or replace function public.vcert_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.cert_no := 'SCH-' || to_char(now() at time zone 'Europe/London', 'YYYY') || '-' || lpad(new.id::text, 4, '0');
    new.issued_by := coalesce(auth.uid(), new.issued_by);
    new.issued_at := now();
  else
    -- a certificate cannot be rewritten after issue; it can only be withdrawn
    new.cert_no := old.cert_no; new.person_id := old.person_id; new.verify_code := old.verify_code;
    new.issued_by := old.issued_by; new.issued_at := old.issued_at;
  end if;
  return new;
end $$;
create trigger vcert_guard before insert or update on public.volunteer_certificates for each row execute function public.vcert_guard();

-- Figures to pre-fill the form (admins only)
create or replace function public.certificate_prefill(p_person uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare p people;
begin
  if not is_admin() then raise exception 'Admins only.'; end if;
  select * into p from people where id = p_person;
  if not found then raise exception 'Person not found.'; end if;
  return jsonb_build_object(
    'name', p.full_name,
    'from', coalesce(p.start_date, p.approved_at::date, p.created_at::date),
    'hours', (select coalesce(round(sum(hours), 1), 0) from attendance where person_id = p_person),
    'shifts', (select count(*) from attendance where person_id = p_person),
    'roles', (select string_agg(r.name, ', ' order by r.sort) from person_roles pr join roles r on r.id = pr.role_id where pr.person_id = p_person and pr.status = 'approved'),
    'induction_done', p.induction_completed_at is not null,
    'signed_off', p.signed_off_at is not null,
    'training', (select coalesce(jsonb_agg(cert_type), '[]') from certificates where person_id = p_person and status = 'verified'));
end $$;

-- Public check: anyone with the private link can see the certificate (nothing else)
create or replace function public.public_certificate(p_code text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('cert_no', cert_no, 'name', person_name, 'from', period_from, 'to', period_to, 'hours', hours,
           'roles', roles, 'skills', skills, 'statement', statement, 'signatory', signatory_name, 'signatory_title', signatory_title,
           'issued', issued_at, 'revoked', revoked, 'revoked_reason', revoked_reason)
  from volunteer_certificates where verify_code = p_code and length(p_code) >= 10;
$$;

revoke execute on function public.vcert_guard() from public, anon, authenticated;
revoke execute on function public.certificate_prefill(uuid) from public, anon;
grant execute on function public.certificate_prefill(uuid) to authenticated;
grant execute on function public.public_certificate(text) to anon, authenticated;
