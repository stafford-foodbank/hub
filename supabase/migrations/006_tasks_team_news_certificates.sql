-- =====================================================================
-- 006 – Daily tasks, certificates, "Meet the team", news, signatures
--
--   • Tasks: one-off tasks from Eileen/admins (or suggested by AI and approved),
--     plus routine tasks per role and weekday (e.g. "Check fridge temperatures").
--     Everyone sees "Today" after checking in: their tasks + who else is in.
--   • Certificates: food hygiene, first aid, DBS… with expiry dates and the file,
--     checked and verified by an admin.
--   • Meet the team: each person writes their own public profile and photo,
--     gives consent with a typed signature, and an admin approves it.
--   • News: any approved volunteer can write news; an admin approves it.
--   • Signatures: typed-name signatures on every induction section and the
--     volunteer agreement; a "start date" for people who started before the system.
-- Run once in Supabase → SQL Editor, after 001–005.
-- =====================================================================

-- ---------------------------------------------------------------------
-- People: start date + agreement signature
-- ---------------------------------------------------------------------
alter table public.people
  add column if not exists start_date          date,   -- when they started volunteering (can be before the system)
  add column if not exists agreement_signature text;   -- typed full name

alter table public.induction_progress
  add column if not exists signature text;

-- keep the new people columns away from volunteers' direct edits
create or replace function public.people_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon')
     or coalesce(current_setting('app.trusted', true), '') = 'on' then
    return new;
  end if;
  if public.is_admin() then
    if new.id = auth.uid() and old.is_admin and not new.is_admin then
      raise exception 'You cannot remove your own admin access.';
    end if;
    if new.status = 'approved' and old.status <> 'approved' then
      new.approved_at := now();
      new.approved_by := auth.uid();
    end if;
    if new.signed_off_at is not null and old.signed_off_at is null then
      new.signed_off_by := auth.uid();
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
  new.declarations_at          := old.declarations_at;
  new.agreement_signature      := old.agreement_signature;
  new.one_to_one_at            := old.one_to_one_at;
  new.signed_off_at            := old.signed_off_at;
  new.signed_off_by            := old.signed_off_by;
  return new;
end $$;

-- Application now also takes the start date and a typed signature
create or replace function public.save_application(p jsonb, p_submit boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  r people;
  missing text[] := '{}';
  v_sig text := btrim(coalesce(p->>'signature', ''));
  v_decl boolean := coalesce((p->>'decl_nature')::boolean, false) and coalesce((p->>'decl_health_safety')::boolean, false)
                    and coalesce((p->>'decl_code_of_conduct')::boolean, false) and length(v_sig) >= 2;
begin
  select * into r from people where id = v_uid;
  if not found then raise exception 'Please join first.'; end if;
  if r.status <> 'approved' then raise exception 'Your account is waiting for approval.'; end if;

  perform trusted();
  update people set
    full_name          = coalesce(nullif(btrim(p->>'full_name'), ''), full_name),
    phone              = coalesce(nullif(btrim(p->>'phone'), ''), phone),
    dob                = nullif(p->>'dob', '')::date,
    start_date         = nullif(p->>'start_date', '')::date,
    address            = nullif(btrim(p->>'address'), ''),
    postcode           = upper(nullif(btrim(p->>'postcode'), '')),
    area               = nullif(btrim(p->>'area'), ''),
    interests          = coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(p->'interests', '[]')) x), '{}'),
    gender             = nullif(btrim(p->>'gender'), ''),
    ethnicity          = nullif(btrim(p->>'ethnicity'), ''),
    emergency_name     = nullif(btrim(p->>'emergency_name'), ''),
    emergency_relation = nullif(btrim(p->>'emergency_relation'), ''),
    emergency_phone    = nullif(btrim(p->>'emergency_phone'), ''),
    medical_info       = nullif(btrim(p->>'medical_info'), ''),
    access_needs       = nullif(btrim(p->>'access_needs'), ''),
    skills             = nullif(btrim(p->>'skills'), ''),
    languages          = nullif(btrim(p->>'languages'), ''),
    availability_notes = nullif(btrim(p->>'availability_notes'), ''),
    dbs_status         = nullif(p->>'dbs_status', ''),
    dbs_number         = nullif(btrim(p->>'dbs_number'), ''),
    dbs_issue_date     = nullif(p->>'dbs_issue_date', '')::date,
    reference_name     = nullif(btrim(p->>'reference_name'), ''),
    reference_contact  = nullif(btrim(p->>'reference_contact'), ''),
    photo_consent      = (p->>'photo_consent')::boolean,
    data_consent       = (p->>'data_consent')::boolean,
    declarations_at    = case when v_decl then coalesce(declarations_at, now()) else null end,
    agreement_signature = case when v_decl then v_sig else null end
  where id = v_uid
  returning * into r;

  if p_submit then
    if r.dob is null then missing := array_append(missing, 'date of birth'); end if;
    if r.address is null then missing := array_append(missing, 'address'); end if;
    if r.postcode is null then missing := array_append(missing, 'postcode'); end if;
    if r.emergency_name is null or r.emergency_phone is null then missing := array_append(missing, 'emergency contact'); end if;
    if r.dbs_status is null then missing := array_append(missing, 'DBS question'); end if;
    if r.data_consent is not true then missing := array_append(missing, 'data consent'); end if;
    if r.declarations_at is null then missing := array_append(missing, 'the three agreement ticks and your signature'); end if;
    if r.start_date is not null and r.start_date > london_today() then raise exception 'Your start date cannot be in the future.'; end if;
    if r.dob is not null and r.dob > london_today() - interval '16 years' then
      raise exception 'Volunteers must be 16 or over. Please speak to the manager.';
    end if;
    if array_length(missing, 1) > 0 then
      raise exception 'Please complete: %', array_to_string(missing, ', ');
    end if;
    update people set application_completed_at = coalesce(application_completed_at, now()) where id = v_uid;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Induction: every section must now be signed (typed full name). Sections with no
-- questions are "read and sign".
drop function if exists public.submit_induction(bigint, int[]);
create or replace function public.submit_induction(p_module_id bigint, p_answers int[], p_signature text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  m induction_modules;
  v_total int; v_right int := 0; i int; v_left int;
  v_sig text := btrim(coalesce(p_signature, ''));
begin
  if not is_approved() then raise exception 'Your account is waiting for approval.'; end if;
  if length(v_sig) < 2 then raise exception 'Please type your full name to sign this section.'; end if;
  select * into m from induction_modules where id = p_module_id and id in (select required_modules(v_uid));
  if not found then raise exception 'Induction section not found.'; end if;
  v_total := jsonb_array_length(m.questions);
  for i in 0 .. v_total - 1 loop
    if p_answers[i + 1] is not distinct from (m.questions -> i ->> 'answer')::int then v_right := v_right + 1; end if;
  end loop;
  if v_right = v_total then
    insert into induction_progress (person_id, module_id, signature) values (v_uid, p_module_id, v_sig)
      on conflict (person_id, module_id) do update set signature = excluded.signature, passed_at = now();
    select count(*) into v_left from required_modules(v_uid) rm
      where rm not in (select module_id from induction_progress where person_id = v_uid);
    if v_left = 0 then
      perform trusted();
      update people set induction_completed_at = coalesce(induction_completed_at, now()) where id = v_uid;
    end if;
  end if;
  return jsonb_build_object('passed', v_right = v_total, 'right', v_right, 'total', v_total);
end $$;

-- ---------------------------------------------------------------------
-- Tasks
-- ---------------------------------------------------------------------
create table if not exists public.tasks (
  id           bigint generated always as identity primary key,
  title        text not null check (length(title) between 2 and 200),
  details      text,
  assigned_to  uuid references public.people (id) on delete cascade,   -- one person, or…
  role_id      bigint references public.roles (id) on delete cascade,   -- …everyone on this role that day, or both null = everyone
  due_date     date not null default (now() at time zone 'Europe/London')::date,
  priority     text not null default 'normal' check (priority in ('normal', 'high')),
  status       text not null default 'open' check (status in ('suggested', 'open', 'done', 'cancelled')),
  source       text not null default 'admin' check (source in ('admin', 'ai')),
  created_by   uuid references public.people (id),
  created_at   timestamptz not null default now(),
  done_at      timestamptz,
  done_by      uuid references public.people (id),
  done_note    text
);
create index if not exists tasks_due_idx on public.tasks (due_date) where status in ('open', 'suggested');

-- Routine tasks that repeat on set weekdays (Eileen sets these once)
create table if not exists public.routine_tasks (
  id        bigint generated always as identity primary key,
  title     text not null check (length(title) between 2 and 200),
  details   text,
  role_id   bigint references public.roles (id) on delete cascade,      -- null = everyone in that day
  days      int[] not null default '{1,2,3,4,5,6}',
  active    boolean not null default true,
  sort      int not null default 0,
  check (days <@ array[1,2,3,4,5,6,7])
);
create table if not exists public.routine_done (
  routine_id bigint not null references public.routine_tasks (id) on delete cascade,
  work_date  date not null,
  person_id  uuid not null references public.people (id) on delete cascade,
  done_at    timestamptz not null default now(),
  primary key (routine_id, work_date)
);

alter table public.tasks         enable row level security;
alter table public.routine_tasks enable row level security;
alter table public.routine_done  enable row level security;
create policy tasks_admin_all    on public.tasks         for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy routine_admin_all  on public.routine_tasks for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy routine_done_read  on public.routine_done  for select to authenticated using (public.is_admin() or person_id = auth.uid());
-- volunteers read and complete tasks through my_today(), complete_task() and complete_routine()

-- Roles a person is working today: from today's bookings, otherwise all their approved roles
create or replace function public.roles_today(p_person uuid)
returns bigint[] language sql stable security definer set search_path = public as $$
  select coalesce(
    (select array_agg(distinct role_id) from bookings where person_id = p_person and shift_date = london_today() and status = 'booked'),
    my_role_ids(p_person));
$$;

-- "Today" screen: tasks for me + routines for my roles + who else is in
create or replace function public.my_today()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_roles bigint[];
  v_today date := london_today();
  v_dow int := extract(isodow from london_today())::int;
begin
  if not is_approved() then raise exception 'Your account is waiting for approval.'; end if;
  v_roles := roles_today(v_uid);
  return jsonb_build_object(
    'date', v_today,
    'roles', (select coalesce(jsonb_agg(name order by sort), '[]') from roles where id = any (v_roles)),
    'tasks', coalesce((select jsonb_agg(jsonb_build_object(
        'id', t.id, 'title', t.title, 'details', t.details, 'priority', t.priority, 'due', t.due_date,
        'overdue', t.due_date < v_today, 'done', t.status = 'done', 'source', t.source,
        'for', case when t.assigned_to is not null then 'you' when t.role_id is not null then (select name from roles where id = t.role_id) else 'everyone' end,
        'done_by', (select split_part(full_name, ' ', 1) from people where id = t.done_by))
        order by t.status = 'done', t.priority = 'high' desc, t.due_date, t.id)
      from tasks t
      where (t.status = 'open' and t.due_date <= v_today or t.status = 'done' and t.done_at at time zone 'Europe/London' >= v_today)
        and (t.assigned_to = v_uid or (t.assigned_to is null and (t.role_id is null or t.role_id = any (v_roles))))), '[]'),
    'routines', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'title', r.title, 'details', r.details,
        'for', coalesce((select name from roles where id = r.role_id), 'everyone'),
        'done', d.routine_id is not null,
        'done_by', (select split_part(full_name, ' ', 1) from people where id = d.person_id)) order by d.routine_id is not null, r.sort, r.id)
      from routine_tasks r left join routine_done d on d.routine_id = r.id and d.work_date = v_today
      where r.active and v_dow = any (r.days) and (r.role_id is null or r.role_id = any (v_roles))), '[]'),
    'team_today', coalesce((select jsonb_agg(distinct split_part(p.full_name, ' ', 1))
      from people p where p.id <> v_uid and (
        exists (select 1 from attendance a where a.person_id = p.id and a.work_date = v_today and a.check_out is null)
        or exists (select 1 from bookings b where b.person_id = p.id and b.shift_date = v_today and b.status = 'booked'))), '[]')
  );
end $$;

create or replace function public.complete_task(p_task_id bigint, p_done boolean default true, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); t tasks;
begin
  if not is_approved() then raise exception 'Your account is waiting for approval.'; end if;
  select * into t from tasks where id = p_task_id and status in ('open', 'done')
    and (is_admin() or assigned_to = v_uid or (assigned_to is null and (role_id is null or role_id = any (roles_today(v_uid)))));
  if not found then raise exception 'Task not found.'; end if;
  update tasks set status = case when p_done then 'done' else 'open' end,
    done_at = case when p_done then now() end, done_by = case when p_done then v_uid end,
    done_note = case when p_done then nullif(btrim(coalesce(p_note, '')), '') end
  where id = p_task_id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.complete_routine(p_routine_id bigint, p_done boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if not is_approved() then raise exception 'Your account is waiting for approval.'; end if;
  if not exists (select 1 from routine_tasks r where r.id = p_routine_id and r.active
                 and (r.role_id is null or r.role_id = any (roles_today(v_uid)) or is_admin())) then
    raise exception 'Task not found.';
  end if;
  if p_done then
    insert into routine_done (routine_id, work_date, person_id) values (p_routine_id, london_today(), v_uid) on conflict do nothing;
  else
    delete from routine_done where routine_id = p_routine_id and work_date = london_today();
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------
-- Certificates (files go in the private "certificates" storage bucket)
-- ---------------------------------------------------------------------
create table if not exists public.certificates (
  id           bigint generated always as identity primary key,
  person_id    uuid not null references public.people (id) on delete cascade,
  cert_type    text not null check (length(cert_type) between 2 and 120),
  issuer       text,
  issued_on    date,
  expires_on   date,
  file_path    text,                 -- "<person id>/<file>" in the certificates bucket
  status       text not null default 'pending' check (status in ('pending', 'verified', 'rejected')),
  admin_note   text,
  verified_by  uuid references public.people (id),
  verified_at  timestamptz,
  created_at   timestamptz not null default now(),
  check (expires_on is null or issued_on is null or expires_on >= issued_on)
);
alter table public.certificates enable row level security;
create policy certs_read on public.certificates for select to authenticated using (person_id = auth.uid() or public.is_admin());
create policy certs_add on public.certificates for insert to authenticated
  with check ((person_id = auth.uid() and status = 'pending' and verified_by is null and public.is_approved()) or public.is_admin());
create policy certs_delete_own_pending on public.certificates for delete to authenticated
  using ((person_id = auth.uid() and status = 'pending') or public.is_admin());
create policy certs_admin_update on public.certificates for update to authenticated using (public.is_admin()) with check (public.is_admin());

create or replace function public.certs_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.status <> old.status and new.status in ('verified', 'rejected') then
    new.verified_by := auth.uid(); new.verified_at := now();
  end if;
  return new;
end $$;
create trigger certs_guard before update on public.certificates for each row execute function public.certs_guard();

-- ---------------------------------------------------------------------
-- Meet the team (public profiles – only after consent + admin approval)
-- ---------------------------------------------------------------------
create table if not exists public.team_profiles (
  person_id      uuid primary key references public.people (id) on delete cascade,
  display_name   text not null check (length(display_name) between 2 and 80),
  job_title      text check (length(job_title) <= 80),
  bio            text check (length(bio) <= 600),
  photo_path     text,              -- in the public "avatars" bucket
  show_on_site   boolean not null default false,
  consent_signature text,
  consent_at     timestamptz,
  status         text not null default 'draft' check (status in ('draft', 'pending', 'approved', 'rejected')),
  admin_note     text,
  approved_by    uuid references public.people (id),
  approved_at    timestamptz,
  updated_at     timestamptz not null default now(),
  sort           int not null default 0
);
alter table public.team_profiles enable row level security;
create policy team_read on public.team_profiles for select to authenticated using (person_id = auth.uid() or public.is_admin());
create policy team_admin_all on public.team_profiles for all to authenticated using (public.is_admin()) with check (public.is_admin());
-- volunteers save their profile through save_team_profile()

create or replace function public.save_team_profile(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_show boolean := coalesce((p->>'show_on_site')::boolean, false);
  v_sig text := btrim(coalesce(p->>'consent_signature', ''));
begin
  if not is_approved() then raise exception 'Your account is waiting for approval.'; end if;
  if length(btrim(coalesce(p->>'display_name', ''))) < 2 then raise exception 'Please enter the name to show.'; end if;
  if v_show and length(v_sig) < 2 then raise exception 'Please type your full name to give permission to publish.'; end if;
  if coalesce(p->>'photo_path', '') <> '' and split_part(p->>'photo_path', '/', 1) <> v_uid::text then
    raise exception 'Invalid photo.';
  end if;
  insert into team_profiles as t (person_id, display_name, job_title, bio, photo_path, show_on_site, consent_signature, consent_at, status, updated_at)
  values (v_uid, left(btrim(p->>'display_name'), 80), nullif(left(btrim(p->>'job_title'), 80), ''), nullif(left(btrim(p->>'bio'), 600), ''),
          nullif(p->>'photo_path', ''), v_show, case when v_show then v_sig end, case when v_show then now() end,
          case when v_show then 'pending' else 'draft' end, now())
  on conflict (person_id) do update set
    display_name = excluded.display_name, job_title = excluded.job_title, bio = excluded.bio, photo_path = excluded.photo_path,
    show_on_site = excluded.show_on_site, consent_signature = excluded.consent_signature, consent_at = excluded.consent_at,
    status = excluded.status, admin_note = null, approved_by = null, approved_at = null, updated_at = now();
  return jsonb_build_object('ok', true, 'status', case when v_show then 'pending' else 'draft' end);
end $$;

create or replace function public.team_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.status = 'approved' and old.status <> 'approved' then new.approved_by := auth.uid(); new.approved_at := now(); end if;
  return new;
end $$;
create trigger team_guard before update on public.team_profiles for each row execute function public.team_guard();

-- Public list for the website (no login): approved, opted-in, active people only
create or replace function public.public_team()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('name', t.display_name, 'title', t.job_title, 'bio', t.bio, 'photo', t.photo_path)
                  order by t.sort, t.display_name), '[]')
  from team_profiles t join people p on p.id = t.person_id
  where t.status = 'approved' and t.show_on_site and p.status = 'approved';
$$;

-- ---------------------------------------------------------------------
-- News (volunteers write, admins approve)
-- ---------------------------------------------------------------------
create table if not exists public.news (
  id            bigint generated always as identity primary key,
  title         text not null check (length(title) between 3 and 140),
  body          text not null check (length(body) between 10 and 4000),
  image_path    text,               -- in the public "news" bucket
  author_id     uuid references public.people (id) on delete set null,
  status        text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  admin_note    text,
  created_at    timestamptz not null default now(),
  published_at  timestamptz,
  approved_by   uuid references public.people (id)
);
alter table public.news enable row level security;
create policy news_read on public.news for select to authenticated using (author_id = auth.uid() or public.is_admin());
create policy news_write_own on public.news for insert to authenticated
  with check ((author_id = auth.uid() and status = 'pending' and published_at is null and approved_by is null and public.is_approved()) or public.is_admin());
create policy news_delete_own_pending on public.news for delete to authenticated using ((author_id = auth.uid() and status = 'pending') or public.is_admin());
create policy news_admin_update on public.news for update to authenticated using (public.is_admin()) with check (public.is_admin());

create or replace function public.news_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.status = 'approved' and old.status <> 'approved' then
    new.published_at := coalesce(new.published_at, now()); new.approved_by := auth.uid();
  end if;
  return new;
end $$;
create trigger news_guard before update on public.news for each row execute function public.news_guard();

create or replace function public.public_news(p_limit int default 6)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x), '[]') from (
    select jsonb_build_object('id', n.id, 'title', n.title, 'body', n.body, 'image', n.image_path, 'date', n.published_at,
             'author', (select split_part(full_name, ' ', 1) from people where id = n.author_id)) x
    from news n where n.status = 'approved' order by n.published_at desc limit least(greatest(p_limit, 1), 20)) s;
$$;

-- ---------------------------------------------------------------------
-- Admin to-do list (worked out live – nothing to maintain)
-- ---------------------------------------------------------------------
create or replace function public.todo_items()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_today date := london_today(); items jsonb := '[]';
begin
  items := items
    || coalesce((select jsonb_agg(jsonb_build_object('kind', 'approve', 'text', 'Approve or reject ' || full_name, 'link', 'approvals')) from people where status = 'pending'), '[]')
    || coalesce((select jsonb_agg(jsonb_build_object('kind', 'foodbank', 'text', 'Foodbank request ' || ref || case when allergies then ' (ALLERGY)' else '' end, 'link', 'foodbank'))
                 from foodbank_requests where status = 'new'), '[]')
    || coalesce((select jsonb_agg(jsonb_build_object('kind', 'shift', 'text', r.name || ' on ' || to_char(d::date, 'Dy DD Mon') || ' needs ' || (r.min_per_day - c.n) || ' more', 'link', 'rota'))
                 from generate_series(v_today, v_today + 6, interval '1 day') d
                 join roles r on r.active and r.bookable and extract(isodow from d)::int = any (r.days)
                 cross join lateral (select count(*) n from bookings b where b.role_id = r.id and b.shift_date = d::date and b.status = 'booked') c
                 where c.n < r.min_per_day), '[]')
    || coalesce((select jsonb_agg(jsonb_build_object('kind', 'probation', 'text', 'Probation ends ' || to_char(coalesce(start_date, approved_at::date) + 84, 'DD Mon') || ' for ' || full_name
                   || case when one_to_one_at is null then ' – book their one-to-one' else ' – sign off their induction' end, 'link', 'people'))
                 from people where status = 'approved' and signed_off_at is null and coalesce(start_date, approved_at::date) + 84 <= v_today + 14), '[]')
    || coalesce((select jsonb_agg(jsonb_build_object('kind', 'cert', 'text', 'Check ' || c.cert_type || ' certificate from ' || p.full_name, 'link', 'certificates'))
                 from certificates c join people p on p.id = c.person_id where c.status = 'pending'), '[]')
    || coalesce((select jsonb_agg(jsonb_build_object('kind', 'expiry', 'text', p.full_name || '''s ' || c.cert_type || ' expires ' || to_char(c.expires_on, 'DD Mon YYYY'), 'link', 'certificates'))
                 from certificates c join people p on p.id = c.person_id where c.status = 'verified' and c.expires_on <= v_today + 30), '[]')
    || coalesce((select jsonb_agg(jsonb_build_object('kind', 'news', 'text', 'Approve news: ' || title, 'link', 'content')) from news where status = 'pending'), '[]')
    || coalesce((select jsonb_agg(jsonb_build_object('kind', 'team', 'text', 'Approve team profile: ' || display_name, 'link', 'content')) from team_profiles where status = 'pending'), '[]')
    || coalesce((select jsonb_agg(jsonb_build_object('kind', 'ai', 'text', 'Review AI-suggested task: ' || title, 'link', 'tasks')) from tasks where status = 'suggested'), '[]')
    || coalesce((select jsonb_agg(jsonb_build_object('kind', 'task', 'text', 'Overdue: ' || title, 'link', 'tasks')) from tasks where status = 'open' and due_date < v_today), '[]');
  return items;
end $$;

create or replace function public.admin_todo()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admins only.'; end if;
  return todo_items();
end $$;

-- For the daily email and AI suggestions (Edge Functions, service role only)
create or replace function public.admin_digest()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'date', london_today(),
    'door_code', door_code(london_today()),
    'todo', todo_items(),
    'booked_today', (select coalesce(jsonb_agg(jsonb_build_object('role', r.name, 'count', c.n, 'min', r.min_per_day)), '[]')
                     from roles r cross join lateral (select count(*) n from bookings b where b.role_id = r.id and b.shift_date = london_today() and b.status = 'booked') c
                     where r.active and r.bookable and extract(isodow from london_today())::int = any (r.days)),
    'open_tasks', (select coalesce(jsonb_agg(title), '[]') from tasks where status in ('open', 'suggested')),
    'routines', (select coalesce(jsonb_agg(title), '[]') from routine_tasks where active),
    'roles', (select coalesce(jsonb_agg(name), '[]') from roles where active));
$$;

-- ---------------------------------------------------------------------
-- Storage buckets and who may use them
--   certificates – private: the owner and admins only
--   avatars      – public files (shown on the website after approval)
--   news         – public files
-- Files are always saved in a folder named after the person's id.
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public) values
  ('certificates', 'certificates', false), ('avatars', 'avatars', true), ('news', 'news', true)
on conflict (id) do nothing;

create policy "own files: upload" on storage.objects for insert to authenticated
  with check (bucket_id in ('certificates', 'avatars', 'news') and (storage.foldername(name))[1] = auth.uid()::text and public.is_approved());
create policy "own files: replace" on storage.objects for update to authenticated
  using (bucket_id in ('certificates', 'avatars', 'news') and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id in ('certificates', 'avatars', 'news') and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own files: delete" on storage.objects for delete to authenticated
  using (bucket_id in ('certificates', 'avatars', 'news') and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));
create policy "certificates: owner or admin can read" on storage.objects for select to authenticated
  using (bucket_id = 'certificates' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));

-- ---------------------------------------------------------------------
-- Permissions for the new functions
-- ---------------------------------------------------------------------
grant select, insert, update, delete on public.tasks, public.routine_tasks, public.routine_done, public.certificates, public.team_profiles, public.news to authenticated;
revoke all on public.tasks, public.routine_tasks, public.routine_done, public.certificates, public.team_profiles, public.news from anon;
revoke execute on function public.roles_today(uuid), public.people_guard(), public.certs_guard(), public.team_guard(), public.news_guard(),
  public.todo_items(), public.admin_digest() from public, anon, authenticated;
revoke execute on function public.submit_induction(bigint, int[], text), public.my_today(), public.complete_task(bigint, boolean, text),
  public.complete_routine(bigint, boolean), public.save_team_profile(jsonb), public.admin_todo() from public, anon;
grant execute on function public.submit_induction(bigint, int[], text), public.my_today(), public.complete_task(bigint, boolean, text),
  public.complete_routine(bigint, boolean), public.save_team_profile(jsonb), public.admin_todo() to authenticated;
grant execute on function public.public_team(), public.public_news(int) to anon, authenticated;

-- A few routine tasks to start with (edit them in Admin → Tasks)
insert into public.routine_tasks (title, details, role_id, days, sort)
select v.title, v.details, (select id from public.roles where name = v.role), v.days::int[], v.sort
from (values
  ('Check and record fridge and freezer temperatures', 'Write the readings on the sheet by the fridge. Tell a manager if a fridge is above 5°C.', 'Foodbank team', '{1,2,3,4,5,6}', 1),
  ('Check use-by dates and rotate stock', 'Oldest food to the front. Anything past its use-by date must be set aside – never given out.', 'Foodbank team', '{1,2,3,4,5,6}', 2),
  ('Clean surfaces and sweep the food area at the end of the shift', null, 'Foodbank team', '{1,2,3,4,5,6}', 3),
  ('Open up: lights on, signs out, door code on the board', null, 'Community Hub', '{2,3,4,5}', 1)
) as v(title, details, role, days, sort)
where not exists (select 1 from public.routine_tasks);
