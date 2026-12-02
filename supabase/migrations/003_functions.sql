-- =====================================================================
-- Functions the website calls (supabase.rpc('name', {...})).
-- Each one checks who is calling and what they are allowed to do.
-- =====================================================================

create or replace function public.london_today()
returns date language sql stable as $$ select (now() at time zone 'Europe/London')::date $$;

create or replace function public.trusted()
returns void language sql as $$ select set_config('app.trusted', 'on', true) $$;

-- Distance in metres between two points (haversine)
create or replace function public.distance_m(lat1 float8, lng1 float8, lat2 float8, lng2 float8)
returns float8 language sql immutable as $$
  select 2 * 6371000 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)));
$$;

-- Today's door code: 4 digits that change every day, or a code the manager typed in
create or replace function public.door_code(p_date date)
returns text language sql stable security definer set search_path = public as $$
  select case
    when s.door_code_mode = 'manual' and coalesce(s.door_code_manual, '') <> '' then s.door_code_manual
    else lpad(((('x' || substr(md5(s.code_secret || p_date::text), 1, 6))::bit(24)::int) % 10000)::text, 4, '0')
  end
  from settings s where s.id = 1;
$$;

-- Roles a person has been approved for
create or replace function public.my_role_ids(p_person uuid)
returns bigint[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(role_id), '{}') from person_roles where person_id = p_person and status = 'approved';
$$;

-- Induction modules this person must pass (general ones + ones for their approved roles)
create or replace function public.required_modules(p_person uuid)
returns setof bigint language sql stable security definer set search_path = public as $$
  select m.id from induction_modules m
  where m.active and (m.role_id is null or m.role_id = any (public.my_role_ids(p_person)));
$$;

-- =====================================================================
-- 1. Joining
-- =====================================================================
create or replace function public.register_person(p_full_name text, p_phone text, p_role_ids bigint[])
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid   uuid := auth.uid();
  v_email text;
  v_name  text := btrim(regexp_replace(coalesce(p_full_name, ''), '\s+', ' ', 'g'));
  v_phone text := btrim(coalesce(p_phone, ''));
begin
  if v_uid is null then raise exception 'Please sign in first.'; end if;
  if exists (select 1 from people where id = v_uid) then
    return jsonb_build_object('ok', true, 'already', true);
  end if;
  if length(v_name) < 2 then raise exception 'Please enter your full name.'; end if;
  if length(regexp_replace(v_phone, '\D', '', 'g')) < 10 then raise exception 'Please enter a valid phone number.'; end if;
  if coalesce(array_length(p_role_ids, 1), 0) = 0 then raise exception 'Please choose at least one role.'; end if;

  select email into v_email from auth.users where id = v_uid;
  insert into people (id, full_name, email, phone) values (v_uid, v_name, coalesce(v_email, ''), v_phone);
  insert into person_roles (person_id, role_id)
    select v_uid, r.id from roles r where r.id = any (p_role_ids) and r.active
    on conflict do nothing;
  return jsonb_build_object('ok', true);
end $$;

-- Everything the volunteer portal needs about the signed-in person, in one call
create or replace function public.my_state()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  p     people;
  v_required int; v_passed int;
begin
  if v_uid is null then return jsonb_build_object('signed_in', false); end if;
  select * into p from people where id = v_uid;
  if not found then return jsonb_build_object('signed_in', true, 'registered', false); end if;

  select count(*) into v_required from required_modules(v_uid);
  select count(*) into v_passed from induction_progress ip where ip.person_id = v_uid and ip.module_id in (select required_modules(v_uid));

  return jsonb_build_object(
    'signed_in', true, 'registered', true,
    'person', to_jsonb(p),
    'roles', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'status', pr.status, 'bookable', r.bookable) order by r.sort, r.name)
                       from person_roles pr join roles r on r.id = pr.role_id where pr.person_id = v_uid), '[]'),
    'induction', jsonb_build_object('required', v_required, 'passed', v_passed),
    'can_book', p.status = 'approved' and p.application_completed_at is not null and p.induction_completed_at is not null,
    'today', jsonb_build_object(
      'date', london_today(),
      'attendance', (select to_jsonb(a) from attendance a where a.person_id = v_uid and a.work_date = london_today())),
    'month_hours', (select coalesce(sum(hours), 0) from attendance a
                    where a.person_id = v_uid and date_trunc('month', a.work_date) = date_trunc('month', london_today()))
  );
end $$;

-- =====================================================================
-- 2. Application form (after approval)
-- =====================================================================
create or replace function public.save_application(p jsonb, p_submit boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  r people;
  missing text[] := '{}';
begin
  select * into r from people where id = v_uid;
  if not found then raise exception 'Please join first.'; end if;
  if r.status <> 'approved' then raise exception 'Your account is waiting for approval.'; end if;

  perform trusted();
  update people set
    full_name          = coalesce(nullif(btrim(p->>'full_name'), ''), full_name),
    phone              = coalesce(nullif(btrim(p->>'phone'), ''), phone),
    dob                = nullif(p->>'dob', '')::date,
    address            = nullif(btrim(p->>'address'), ''),
    postcode           = upper(nullif(btrim(p->>'postcode'), '')),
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
    data_consent       = (p->>'data_consent')::boolean
  where id = v_uid
  returning * into r;

  if p_submit then
    if r.dob is null then missing := array_append(missing, 'date of birth'); end if;
    if r.address is null then missing := array_append(missing, 'address'); end if;
    if r.postcode is null then missing := array_append(missing, 'postcode'); end if;
    if r.emergency_name is null or r.emergency_phone is null then missing := array_append(missing, 'emergency contact'); end if;
    if r.dbs_status is null then missing := array_append(missing, 'DBS question'); end if;
    if r.data_consent is not true then missing := array_append(missing, 'data consent'); end if;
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

-- =====================================================================
-- 3. Induction
-- =====================================================================
create or replace function public.get_induction()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if not is_approved() then raise exception 'Your account is waiting for approval.'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', m.id, 'title', m.title, 'body', m.body,
      'questions', (select coalesce(jsonb_agg(jsonb_build_object('q', q->>'q', 'options', q->'options')), '[]')
                    from jsonb_array_elements(m.questions) q),
      'passed', exists (select 1 from induction_progress ip where ip.person_id = v_uid and ip.module_id = m.id)
    ) order by m.sort, m.id)
    from induction_modules m where m.id in (select required_modules(v_uid))), '[]');
end $$;

create or replace function public.submit_induction(p_module_id bigint, p_answers int[])
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  m induction_modules;
  v_total int; v_right int := 0; i int;
  v_left int;
begin
  if not is_approved() then raise exception 'Your account is waiting for approval.'; end if;
  select * into m from induction_modules where id = p_module_id and id in (select required_modules(v_uid));
  if not found then raise exception 'Induction section not found.'; end if;
  v_total := jsonb_array_length(m.questions);
  for i in 0 .. v_total - 1 loop
    if p_answers[i + 1] is not distinct from (m.questions -> i ->> 'answer')::int then v_right := v_right + 1; end if;
  end loop;
  if v_right = v_total then
    insert into induction_progress (person_id, module_id) values (v_uid, p_module_id) on conflict do nothing;
    select count(*) into v_left from required_modules(v_uid) rm
      where rm not in (select module_id from induction_progress where person_id = v_uid);
    if v_left = 0 then
      perform trusted();
      update people set induction_completed_at = coalesce(induction_completed_at, now()) where id = v_uid;
    end if;
  end if;
  return jsonb_build_object('passed', v_right = v_total, 'right', v_right, 'total', v_total);
end $$;

-- =====================================================================
-- 4. Rota
-- =====================================================================
-- Days and counts for a date range. Volunteers see their approved roles; admins see all.
create or replace function public.get_rota(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_admin boolean := is_admin();
begin
  if not is_approved() then raise exception 'Your account is waiting for approval.'; end if;
  if p_to < p_from or p_to - p_from > 120 then raise exception 'Please choose a shorter date range.'; end if;
  return coalesce((
    select jsonb_agg(x order by x->>'date', (x->>'sort')::int, x->>'role')
    from (
      select jsonb_build_object(
        'date', d::date, 'role_id', r.id, 'role', r.name, 'sort', r.sort,
        'start', to_char(r.start_time, 'HH24:MI'), 'end', to_char(r.end_time, 'HH24:MI'),
        'min', r.min_per_day, 'max', r.max_per_day,
        'count', (select count(*) from bookings b where b.role_id = r.id and b.shift_date = d::date and b.status = 'booked'),
        'mine', (select b.id from bookings b where b.role_id = r.id and b.shift_date = d::date and b.status = 'booked' and b.person_id = v_uid),
        'names', (select coalesce(jsonb_agg(case when v_admin then p.full_name else split_part(p.full_name, ' ', 1) end order by b.created_at), '[]')
                  from bookings b join people p on p.id = b.person_id
                  where b.role_id = r.id and b.shift_date = d::date and b.status = 'booked')
      ) x
      from generate_series(p_from, p_to, interval '1 day') d
      join roles r on r.active and r.bookable and extract(isodow from d)::int = any (r.days)
      where v_admin or r.id = any (my_role_ids(v_uid))
    ) s), '[]');
end $$;

create or replace function public.book_shift(p_role_id bigint, p_date date)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  p people; r roles; v_count int;
begin
  select * into p from people where id = v_uid;
  if not found or p.status <> 'approved' then raise exception 'Your account is waiting for approval.'; end if;
  if p.application_completed_at is null then raise exception 'Please complete your application form first.'; end if;
  if p.induction_completed_at is null then raise exception 'Please complete your induction first.'; end if;
  select * into r from roles where id = p_role_id and active;
  if not found or not r.bookable then raise exception 'This role cannot be booked.'; end if;
  if not p_role_id = any (my_role_ids(v_uid)) then raise exception 'You are not approved for this role yet.'; end if;
  if p_date < london_today() or p_date > london_today() + 120 then raise exception 'Please choose a date in the next four months.'; end if;
  if not extract(isodow from p_date)::int = any (r.days) then raise exception 'This role does not run on that day.'; end if;

  -- one booking at a time per role/day, so two people cannot take the last place together
  perform pg_advisory_xact_lock(p_role_id::int, (p_date - date '2000-01-01'));
  if exists (select 1 from bookings where person_id = v_uid and role_id = p_role_id and shift_date = p_date and status = 'booked') then
    raise exception 'You have already booked this.';
  end if;
  select count(*) into v_count from bookings where role_id = p_role_id and shift_date = p_date and status = 'booked';
  if v_count >= r.max_per_day then raise exception 'Sorry, this shift is now full.'; end if;

  insert into bookings (person_id, role_id, shift_date) values (v_uid, p_role_id, p_date);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.cancel_shift(p_booking_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b bookings;
begin
  select * into b from bookings where id = p_booking_id and status = 'booked'
    and (person_id = auth.uid() or is_admin());
  if not found then raise exception 'Booking not found.'; end if;
  if b.shift_date < london_today() and not is_admin() then raise exception 'You cannot cancel a past shift.'; end if;
  update bookings set status = 'cancelled', cancelled_at = now() where id = b.id;
  return jsonb_build_object('ok', true, 'late', b.shift_date <= london_today() + 1);
end $$;

-- =====================================================================
-- 5. Check in / check out (must be at the hub AND know today's door code)
-- =====================================================================
create or replace function public.check_in(p_code text, p_lat float8, p_lng float8, p_acc float8)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); s settings; v_dist int;
begin
  if not is_approved() then raise exception 'Your account is waiting for approval.'; end if;
  select * into s from settings where id = 1;
  if s.hub_lat is null then raise exception 'The hub location has not been set up yet. Please tell a manager.'; end if;
  if btrim(upper(coalesce(p_code, ''))) <> upper(door_code(london_today())) then
    raise exception 'That door code is not right. Please check the board by the door.';
  end if;
  if p_lat is null or p_lng is null then raise exception 'Please allow location access and try again.'; end if;
  v_dist := round(distance_m(p_lat, p_lng, s.hub_lat, s.hub_lng));
  if v_dist - least(coalesce(p_acc, 0), 100) > s.checkin_radius_m then
    raise exception 'You need to be at the hub to check in. You seem to be about % m away.', v_dist;
  end if;
  if exists (select 1 from attendance where person_id = v_uid and work_date = london_today()) then
    raise exception 'You have already checked in today.';
  end if;
  insert into attendance (person_id, work_date, check_in, check_in_distance_m) values (v_uid, london_today(), now(), v_dist);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.check_out(p_lat float8, p_lng float8, p_acc float8)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); s settings; a attendance; v_dist int;
begin
  select * into a from attendance where person_id = v_uid and work_date = london_today();
  if not found then raise exception 'You have not checked in today.'; end if;
  if a.check_out is not null then raise exception 'You have already checked out today.'; end if;
  select * into s from settings where id = 1;
  if p_lat is null or p_lng is null then raise exception 'Please allow location access and try again.'; end if;
  v_dist := round(distance_m(p_lat, p_lng, s.hub_lat, s.hub_lng));
  if v_dist - least(coalesce(p_acc, 0), 100) > s.checkin_radius_m then
    raise exception 'You need to be at the hub to check out. You seem to be about % m away.', v_dist;
  end if;
  update attendance set check_out = now(), check_out_distance_m = v_dist,
    hours = round((extract(epoch from now() - check_in) / 3600)::numeric, 2)
  where id = a.id;
  return jsonb_build_object('ok', true);
end $$;

-- =====================================================================
-- 6. Stafford Foodbank emergency form (public – no login)
-- =====================================================================
create or replace function public.submit_foodbank_request(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s settings;
  v_by text := p->>'submitted_by';
  v_name text := btrim(regexp_replace(coalesce(p->>'full_name', ''), '\s+', ' ', 'g'));
  v_phone_key text := regexp_replace(coalesce(p->>'phone', ''), '\D', '', 'g');
  v_pc text := upper(btrim(regexp_replace(coalesce(p->>'postcode', ''), '\s+', ' ', 'g')));
  v_pc_key text; v_name_key text; v_dob date;
  v_total int; v_recent int; v_matched text; v_stage text; v_alert boolean := false;
  v_id bigint; v_ref text;
  v_allergies boolean := (p->>'allergies')::boolean;
begin
  -- basic checks
  if coalesce(p->>'website', '') <> '' then return jsonb_build_object('ok', true, 'ref', 'OK'); end if;  -- bot trap
  if v_by not in ('self', 'referrer') then raise exception 'Please say who is filling in the form.'; end if;
  if v_by = 'referrer' then
    if coalesce(btrim(p->>'referrer_org'), '') = '' or coalesce(btrim(p->>'referrer_email'), '') !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
      raise exception 'Please enter your organisation and a valid work email.';
    end if;
    if (p->>'client_consent')::boolean is not true then
      raise exception 'Please confirm the person has agreed to this referral.';
    end if;
  end if;
  if length(v_name) < 2 then raise exception 'Please enter the full name.'; end if;
  if length(coalesce(btrim(p->>'address'), '')) < 5 then raise exception 'Please enter the address.'; end if;
  if v_pc !~ '^[A-Z]{1,2}[0-9][A-Z0-9]? ?[0-9][A-Z]{2}$' then raise exception 'Please enter a valid UK postcode.'; end if;
  begin v_dob := (p->>'dob')::date; exception when others then v_dob := null; end;
  if v_dob is null or v_dob > london_today() or v_dob < date '1900-01-01' then raise exception 'Please enter a valid date of birth.'; end if;
  if v_phone_key like '44%' and length(v_phone_key) = 12 then v_phone_key := '0' || substr(v_phone_key, 3); end if;
  if length(v_phone_key) not between 10 and 13 then raise exception 'Please enter a valid phone number.'; end if;
  if coalesce(btrim(p->>'crisis'), '') = '' then raise exception 'Please describe the crisis.'; end if;
  if coalesce(btrim(p->>'employment'), '') = '' then raise exception 'Please choose a status.'; end if;
  if v_allergies is null or (p->>'hygiene') is null or (p->>'pets') is null then raise exception 'Please answer the allergy, hygiene and pet questions.'; end if;
  if v_allergies and coalesce(btrim(p->>'allergy_details'), '') = '' then raise exception 'Please give details of the allergies.'; end if;
  if (p->>'agreed_rules')::boolean is not true or (p->>'data_consent')::boolean is not true then
    raise exception 'Please agree to the rules and to us keeping this information.';
  end if;

  -- simple flood protection
  if (select count(*) from foodbank_requests where phone_key = v_phone_key and created_at > now() - interval '10 minutes') >= 2
     or (select count(*) from foodbank_requests where created_at > now() - interval '10 minutes') >= 40 then
    raise exception 'We have just received this form. Please wait a few minutes before sending it again.';
  end if;

  v_pc_key := replace(v_pc, ' ', '');
  v_name_key := lower(regexp_replace(v_name, '[^A-Za-z]', '', 'g'));

  -- same person = same phone, OR same date of birth with the same name or the same postcode
  select * into s from settings where id = 1;
  select count(*) + 1,
         count(*) filter (where created_at >= now() - make_interval(months => s.foodbank_window_months)) + 1,
         string_agg(distinct case
           when phone_key = v_phone_key then 'phone'
           when name_key = v_name_key then 'name + date of birth'
           else 'postcode + date of birth' end, ', ')
    into v_total, v_recent, v_matched
  from foodbank_requests
  where status <> 'cancelled'
    and (phone_key = v_phone_key or (dob = v_dob and (name_key = v_name_key or postcode_key = v_pc_key)));

  v_stage := case
    when v_recent > s.foodbank_max_visits then 'LIMIT: ' || v_recent || ' visits in ' || s.foodbank_window_months || ' months – extenuating circumstances only'
    when v_recent = s.foodbank_max_visits then 'LIMIT reached: visit ' || v_recent || ' of ' || s.foodbank_max_visits
    when v_recent = s.foodbank_max_visits - 1 then 'Visit ' || v_recent || ' – one visit left before the limit'
    when v_total = 1 then 'Visit 1 – emergency hamper'
    when v_total = 2 then 'Visit 2 – offer organiser support'
    else 'Visit ' || v_total || ' – Community Social Supermarket plan' end;
  v_alert := v_recent >= s.foodbank_max_visits - 1;

  v_id  := nextval(pg_get_serial_sequence('public.foodbank_requests', 'id'));
  v_ref := 'SFB-' || to_char(now() at time zone 'Europe/London', 'YYMMDD') || '-' || lpad(v_id::text, 4, '0');
  insert into foodbank_requests (
    id, ref, people_fed,
    submitted_by, referrer_org, referrer_name, referrer_email, referrer_phone, client_consent,
    full_name, address, postcode, dob, email, phone, phone_key, postcode_key, name_key,
    crisis, employment, under5, under10, under18, adults, refugee, refugee_count,
    allergies, allergy_details, hygiene, hygiene_details, pets, pet_details, further_info,
    agreed_rules, data_consent, visit_total, visit_recent, matched_on, stage, limit_alert)
  overriding system value
  values (
    v_id, v_ref,
    least(greatest(coalesce((p->>'under5')::int, 0), 0), 20) + least(greatest(coalesce((p->>'under10')::int, 0), 0), 20)
      + least(greatest(coalesce((p->>'under18')::int, 0), 0), 20) + least(greatest(coalesce((p->>'adults')::int, 1), 0), 20),
    v_by, nullif(btrim(p->>'referrer_org'), ''), nullif(btrim(p->>'referrer_name'), ''), nullif(btrim(p->>'referrer_email'), ''),
    nullif(btrim(p->>'referrer_phone'), ''), coalesce((p->>'client_consent')::boolean, v_by = 'self'),
    left(v_name, 120), left(btrim(p->>'address'), 300), v_pc, v_dob, nullif(btrim(p->>'email'), ''), left(btrim(p->>'phone'), 20),
    v_phone_key, v_pc_key, v_name_key,
    left(btrim(p->>'crisis'), 2000), left(btrim(p->>'employment'), 160),
    least(greatest(coalesce((p->>'under5')::int, 0), 0), 20), least(greatest(coalesce((p->>'under10')::int, 0), 0), 20),
    least(greatest(coalesce((p->>'under18')::int, 0), 0), 20), least(greatest(coalesce((p->>'adults')::int, 1), 0), 20),
    coalesce((p->>'refugee')::boolean, false), least(greatest(coalesce((p->>'refugee_count')::int, 0), 0), 20),
    v_allergies, nullif(left(btrim(p->>'allergy_details'), 800), ''),
    (p->>'hygiene')::boolean, nullif(left(btrim(p->>'hygiene_details'), 300), ''),
    (p->>'pets')::boolean, nullif(left(btrim(p->>'pet_details'), 200), ''),
    nullif(left(btrim(p->>'further_info'), 2000), ''),
    true, true, v_total, v_recent, v_matched, v_stage, v_alert);
  return jsonb_build_object('ok', true, 'ref', v_ref);
end $$;

-- =====================================================================
-- 7. Admin helpers
-- =====================================================================
create or replace function public.admin_overview()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admins only.'; end if;
  return jsonb_build_object(
    'door_code', door_code(london_today()),
    'pending_people', (select count(*) from people where status = 'pending'),
    'pending_roles', (select count(*) from person_roles pr join people p on p.id = pr.person_id where pr.status = 'requested' and p.status = 'approved'),
    'active_people', (select count(*) from people where status = 'approved'),
    'new_requests', (select count(*) from foodbank_requests where status = 'new'),
    'requests_this_month', (select count(*) from foodbank_requests where created_at >= date_trunc('month', now())),
    'people_fed_this_month', (select coalesce(sum(coalesce(people_fed, household)), 0) from foodbank_requests where created_at >= date_trunc('month', now()) and status <> 'cancelled'),
    'hours_this_month', (select coalesce(sum(hours), 0) from attendance where work_date >= date_trunc('month', london_today())),
    'here_today', (select coalesce(jsonb_agg(jsonb_build_object('name', p.full_name, 'in', to_char(a.check_in at time zone 'Europe/London', 'HH24:MI'), 'out', to_char(a.check_out at time zone 'Europe/London', 'HH24:MI')) order by a.check_in), '[]')
                   from attendance a join people p on p.id = a.person_id where a.work_date = london_today())
  );
end $$;

-- ---------- Who may call what ----------
revoke execute on all functions in schema public from public, anon;
grant execute on function public.submit_foodbank_request(jsonb) to anon, authenticated;
grant execute on function public.register_person(text, text, bigint[]), public.my_state(), public.save_application(jsonb, boolean),
  public.get_induction(), public.submit_induction(bigint, int[]), public.get_rota(date, date), public.book_shift(bigint, date),
  public.cancel_shift(bigint), public.check_in(text, float8, float8, float8), public.check_out(float8, float8, float8),
  public.admin_overview(), public.is_admin(), public.is_approved() to authenticated;
grant execute on function public.is_admin() to anon;  -- used by the roles read policy
revoke execute on function public.door_code(date), public.trusted(), public.my_role_ids(uuid), public.required_modules(uuid) from authenticated;
