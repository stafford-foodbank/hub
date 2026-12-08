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

-- ######################## 008_professional_emails ########################
-- =====================================================================
-- Use the hub's own email address for admin alerts instead of the old Gmail.
-- manager@ is an alias that arrives in the manager's inbox.
-- Only changes the setting if it still has the old Gmail, so a list that an
-- admin has already edited in Admin → Settings is left alone.
-- =====================================================================

update public.settings
   set admin_emails = '{manager@staffordshirecommunityhub.org}',
       updated_at = now()
 where id = 1
   and admin_emails = '{staffordshirecommunityhub@gmail.com}';

-- ######################## 009_signed_copies ########################
-- =====================================================================
-- 009 – Signed copies by email
--   • Foodbank form: the person (or referrer) now signs with a finger.
--     The signature is kept with the request, and the "notify" function emails a
--     signed PDF copy, laid out like the paper form, to the foodbank inbox.
--   • Settings: foodbank_email = where the signed foodbank forms go.
--     Signed copies contain health and refugee details, so the function only sends
--     them to addresses on the hub's own domain (never to a personal Gmail).
--   • Induction records and volunteer certificates are emailed as PDFs by the
--     same function (no database change needed for those).
-- Run once in Supabase → SQL Editor, after 001–008.
-- =====================================================================

alter table public.foodbank_requests
  add column if not exists signature jsonb;   -- {"w":width,"h":height,"s":[[x,y,x,y,…],…]} from the signature pad

alter table public.settings
  add column if not exists foodbank_email text default 'staffordfoodbank@staffordshirecommunityhub.org';

do $$ begin
  alter table public.settings add constraint settings_foodbank_email_check
    check (foodbank_email is null or foodbank_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$');
exception when duplicate_object then null; end $$;

-- Same as in 003, plus the signature.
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
  v_sig jsonb := case when jsonb_typeof(p->'signature') = 'object' then p->'signature' end;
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
  -- signature: optional here (an old copy of the page may still be open), required by the new page
  if v_sig is not null and not (case when jsonb_typeof(v_sig->'s') = 'array' and jsonb_typeof(v_sig->'w') = 'number' and jsonb_typeof(v_sig->'h') = 'number'
                                     then jsonb_array_length(v_sig->'s') between 1 and 300 and length(v_sig::text) <= 60000 else false end) then
    raise exception 'The signature could not be read. Please clear it and sign again.';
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
    agreed_rules, data_consent, visit_total, visit_recent, matched_on, stage, limit_alert, signature)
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
    true, true, v_total, v_recent, v_matched, v_stage, v_alert, v_sig);
  return jsonb_build_object('ok', true, 'ref', v_ref);
end $$;

-- ######################## 010_drawn_signatures ########################
-- =====================================================================
-- 010 – Signatures drawn with a finger (like on paper)
--   • Volunteer Agreement (My details) and every induction section now have a
--     signature box, as well as the typed name.
--   • The drawings are kept with the person / the induction section, and appear in the
--     signed induction record PDF that the "notify" function emails to the managers.
-- Safe to run more than once. Run after 001–009.
-- =====================================================================

alter table public.induction_progress add column if not exists drawing jsonb;          -- {"w","h","s":[[x,y,…],…]}
alter table public.people             add column if not exists agreement_drawing jsonb;

-- Is this a signature from the signature box? (same shape as the foodbank form)
create or replace function public.valid_drawing(j jsonb)
returns boolean language sql immutable set search_path = public as $$
  select case when jsonb_typeof(j) = 'object' and jsonb_typeof(j->'s') = 'array'
                   and jsonb_typeof(j->'w') = 'number' and jsonb_typeof(j->'h') = 'number'
              then jsonb_array_length(j->'s') between 1 and 300 and length(j::text) <= 60000
              else false end
$$;

-- ---------- Induction: typed name + drawn signature ----------
-- (the drawing is optional here so an old copy of the page still works; the new page asks for it)
drop function if exists public.submit_induction(bigint, int[], text);
create or replace function public.submit_induction(p_module_id bigint, p_answers int[], p_signature text, p_drawing jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  m induction_modules;
  v_total int; v_right int := 0; i int; v_left int;
  v_sig text := btrim(coalesce(p_signature, ''));
begin
  if not is_approved() then raise exception 'Your account is waiting for approval.'; end if;
  if length(v_sig) < 2 then raise exception 'Please type your full name to sign this section.'; end if;
  if p_drawing is not null and not valid_drawing(p_drawing) then
    raise exception 'The signature could not be read. Please clear it and sign again.';
  end if;
  select * into m from induction_modules where id = p_module_id and id in (select required_modules(v_uid));
  if not found then raise exception 'Induction section not found.'; end if;
  v_total := jsonb_array_length(m.questions);
  for i in 0 .. v_total - 1 loop
    if p_answers[i + 1] is not distinct from (m.questions -> i ->> 'answer')::int then v_right := v_right + 1; end if;
  end loop;
  if v_right = v_total then
    insert into induction_progress (person_id, module_id, signature, drawing) values (v_uid, p_module_id, v_sig, p_drawing)
      on conflict (person_id, module_id) do update
        set signature = excluded.signature, drawing = coalesce(excluded.drawing, induction_progress.drawing), passed_at = now();
    select count(*) into v_left from required_modules(v_uid) rm
      where rm not in (select module_id from induction_progress where person_id = v_uid);
    if v_left = 0 then
      perform trusted();
      update people set induction_completed_at = coalesce(induction_completed_at, now()) where id = v_uid;
    end if;
  end if;
  return jsonb_build_object('passed', v_right = v_total, 'right', v_right, 'total', v_total);
end $$;

revoke execute on function public.submit_induction(bigint, int[], text, jsonb) from public, anon;
grant execute on function public.submit_induction(bigint, int[], text, jsonb) to authenticated;

-- ---------- Volunteer Agreement: same as in 006, plus the drawn signature ----------
create or replace function public.save_application(p jsonb, p_submit boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  r people;
  missing text[] := '{}';
  v_sig text := btrim(coalesce(p->>'signature', ''));
  v_decl boolean := coalesce((p->>'decl_nature')::boolean, false) and coalesce((p->>'decl_health_safety')::boolean, false)
                    and coalesce((p->>'decl_code_of_conduct')::boolean, false) and length(v_sig) >= 2;
  v_draw jsonb := case when jsonb_typeof(p->'signature_drawing') = 'object' then p->'signature_drawing' end;
begin
  select * into r from people where id = v_uid;
  if not found then raise exception 'Please join first.'; end if;
  if r.status <> 'approved' then raise exception 'Your account is waiting for approval.'; end if;
  if v_draw is not null and not valid_drawing(v_draw) then
    raise exception 'The signature could not be read. Please clear it and sign again.';
  end if;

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
    agreement_signature = case when v_decl then v_sig else null end,
    agreement_drawing   = case when not v_decl then null when v_draw is not null then v_draw else agreement_drawing end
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

revoke execute on function public.valid_drawing(jsonb) from public, anon;

-- ######################## 011_welcome_section ########################
-- =====================================================================
-- 011 – "New to Stafford?" section on the home page, managed in Admin → Settings
--   • settings.welcome holds the section: shown or hidden, the headings, the three
--     boxes, the note and the short welcomes in other languages.
--   • public_welcome() lets the public home page read it (nothing else in settings).
-- Safe to run more than once. Run after 001–010.
-- =====================================================================

alter table public.settings add column if not exists welcome jsonb;

do $$ begin
  alter table public.settings add constraint settings_welcome_check
    check (welcome is null or (jsonb_typeof(welcome) = 'object' and length(welcome::text) <= 20000));
exception when duplicate_object then null; end $$;

-- Starting text = what the home page shows today (only if nothing has been saved yet)
update public.settings set welcome = '{
  "enabled": true,
  "kicker": "New to Stafford?",
  "title": "Refugees and people seeking asylum are welcome here",
  "lead": "Whatever your situation, you can come to us. You don''t need perfect English, and you can sign up yourself – you don''t need a referral.",
  "tiles": [
    {
      "title": "Emergency food",
      "text": "Free and confidential. A week''s food hamper, plus hygiene products and nappies when you need them. Sign up online or visit us."
    },
    {
      "title": "Good food at low prices",
      "text": "Our Community Social Supermarket sells quality surplus food at affordable prices, through a simple membership scheme. Open to everyone."
    },
    {
      "title": "Help to move forward",
      "text": "Our organisers can sit down with you to talk about your situation, and help you find other services such as Citizens Advice."
    }
  ],
  "note": "A support worker or charity can also fill in the form for you.",
  "languages": [
    {
      "label": "العربية · Arabic",
      "text": "أهلاً بكم في ستافورد. إذا كنتم بحاجة إلى طعام فنحن نستطيع المساعدة. سلال الطعام الطارئة مجانية وسرّية. يمكنكم تعبئة الاستمارة بأنفسكم، أو زيارتنا."
    },
    {
      "label": "فارسی · Farsi",
      "text": "به استافورد خوش آمدید. اگر به غذا نیاز دارید، ما می‌توانیم کمک کنیم. بسته‌های غذای اضطراری رایگان و محرمانه است. می‌توانید خودتان فرم را پر کنید یا نزد ما بیایید."
    },
    {
      "label": "Українська · Ukrainian",
      "text": "Ласкаво просимо до Стаффорда. Якщо вам потрібна їжа, ми можемо допомогти. Екстрені продуктові набори безкоштовні та конфіденційні. Ви можете самі заповнити форму або прийти до нас."
    },
    {
      "label": "Français · French",
      "text": "Bienvenue à Stafford. Si vous avez besoin de nourriture, nous pouvons vous aider. Les colis alimentaires d''urgence sont gratuits et confidentiels. Vous pouvez remplir le formulaire vous-même ou venir nous voir."
    }
  ]
}'::jsonb
 where id = 1 and welcome is null;

create or replace function public.public_welcome()
returns jsonb language sql stable security definer set search_path = public as $$
  select welcome from settings where id = 1
$$;

revoke execute on function public.public_welcome() from public;
grant execute on function public.public_welcome() to anon, authenticated;

-- ######################## 012_data_retention ########################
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

-- ######################## 013_volunteer_reminders ########################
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

-- ######################## 014_monthly_rota_day ########################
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

-- ######################## 015_surplus_offers ########################
-- =====================================================================
-- 015 – "Give your surplus": food and useful items, collected by volunteer drivers
--   1. Anyone – a shop, café, business or a member of the public – offers surplus
--      food or useful items (clothes, blankets, toiletries, household goods…) on
--      the website (/give/), with photos, for collection or to drop off.
--   2. The admin checks the photos and details and approves or declines.
--      On approval the offer goes to all volunteer drivers, or straight to one driver.
--   3. A driver claims it, sees the address and phone, collects it and records it.
--   4. Emails go out automatically at each step (Edge Function "notify").
--   UK food safety: nothing past its use-by date; chilled/frozen food kept cold;
--   food from the public sealed, labelled and not home-made.
--   Offers and their photos are deleted after 12 months.
-- Run once in Supabase → SQL Editor, after 014. Safe to run twice.
-- =====================================================================

create table if not exists public.surplus_offers (
  id              bigint generated always as identity primary key,
  ref             text unique,
  created_at      timestamptz not null default now(),
  donor_type      text not null check (donor_type in ('business', 'individual')),
  business_name   text,
  contact_name    text not null,
  phone           text not null,
  email           text,
  address         text,
  postcode        text,
  description     text not null,
  categories      text[] not null default '{}',
  quantity        text,
  use_by          date,
  photos          text[] not null default '{}',     -- paths in the private "offers" storage bucket
  handover        text not null check (handover in ('collect', 'dropoff')),
  collect_date    date,
  collect_from    time,
  collect_to      time,
  notes           text,
  confirmed_safe  boolean not null default false,
  data_consent    boolean not null default false,
  status          text not null default 'pending'
                  check (status in ('pending', 'approved', 'claimed', 'collected', 'declined', 'cancelled')),
  reviewed_by     uuid references public.people (id) on delete set null,
  reviewed_at     timestamptz,
  decline_reason  text,
  driver_id       uuid references public.people (id) on delete set null,
  claimed_at      timestamptz,
  collected_at    timestamptz,
  collected_kg    numeric(7,1) check (collected_kg is null or collected_kg between 0 and 5000),
  staff_notes     text,
  updated_at      timestamptz not null default now()
);
create index if not exists surplus_offers_status_idx on public.surplus_offers (status, created_at desc);

alter table public.surplus_offers enable row level security;
revoke all on public.surplus_offers from anon;
grant select, update, delete on public.surplus_offers to authenticated;
drop policy if exists offers_admin_read on public.surplus_offers;
drop policy if exists offers_admin_update on public.surplus_offers;
drop policy if exists offers_admin_delete on public.surplus_offers;
create policy offers_admin_read   on public.surplus_offers for select to authenticated using (public.is_admin());
create policy offers_admin_update on public.surplus_offers for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy offers_admin_delete on public.surplus_offers for delete to authenticated using (public.is_admin());

-- The driver role (no rota booking: drivers pick collections when they can)
insert into public.roles (name, description, days, start_time, end_time, min_per_day, max_per_day, bookable, sort)
values ('Collections driver', 'Collecting surplus food and donations from shops and local people with your own car, when you are free',
        '{1,2,3,4,5,6,7}', '08:00', '20:00', 0, 10, false, 8)
on conflict (name) do nothing;

alter table public.settings add column if not exists offers_keep_months int not null default 12;

create or replace function public.is_driver(p_person uuid default auth.uid())
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from people p join person_roles pr on pr.person_id = p.id join roles r on r.id = pr.role_id
                 where p.id = p_person and p.status = 'approved' and p.induction_completed_at is not null   -- induction includes food hygiene
                   and pr.status = 'approved' and r.name = 'Collections driver' and r.active)
$$;

-- Photos: anyone may upload into offers/incoming/… (images only, 5 MB each);
-- only admins and drivers can look at them; only admins can delete them.
insert into storage.buckets (id, name, public) values ('offers', 'offers', false) on conflict (id) do nothing;
do $$ begin
  update storage.buckets set file_size_limit = 5242880, allowed_mime_types = '{image/jpeg,image/png,image/webp}' where id = 'offers';
exception when undefined_column then null; end $$;
drop policy if exists "offers: anyone can upload photos" on storage.objects;
drop policy if exists "offers: admins and drivers can view" on storage.objects;
drop policy if exists "offers: admins can delete" on storage.objects;
create policy "offers: anyone can upload photos" on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'offers' and (storage.foldername(name))[1] = 'incoming');
create policy "offers: admins and drivers can view" on storage.objects for select to authenticated
  using (bucket_id = 'offers' and (public.is_admin() or public.is_driver()));
create policy "offers: admins can delete" on storage.objects for delete to authenticated
  using (bucket_id = 'offers' and public.is_admin());

-- ---------------------------------------------------------------------
-- 1. Public form
-- ---------------------------------------------------------------------
create or replace function public.submit_surplus_offer(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  FOOD constant text[] := '{tins,fresh,bakery,chilled,frozen}';
  v_type text := p->>'donor_type';
  v_how text := p->>'handover';
  v_name text := btrim(regexp_replace(coalesce(p->>'contact_name', ''), '\s+', ' ', 'g'));
  v_phone text := regexp_replace(coalesce(p->>'phone', ''), '\D', '', 'g');
  v_email text := nullif(btrim(coalesce(p->>'email', '')), '');
  v_pc text := nullif(upper(btrim(regexp_replace(coalesce(p->>'postcode', ''), '\s+', ' ', 'g'))), '');
  v_desc text := btrim(coalesce(p->>'description', ''));
  v_cats text[]; v_photos text[];
  v_use_by date; v_date date; v_from time; v_to time;
  v_id bigint; v_ref text;
begin
  if coalesce(p->>'website', '') <> '' then return jsonb_build_object('ok', true, 'ref', 'OK'); end if;   -- bot trap
  if v_type not in ('business', 'individual') then raise exception 'Please say if you are a business or a member of the public.'; end if;
  if v_how not in ('collect', 'dropoff') then raise exception 'Please choose collection or drop-off.'; end if;
  if v_type = 'business' and length(coalesce(btrim(p->>'business_name'), '')) < 2 then raise exception 'Please enter the business name.'; end if;
  if length(v_name) < 2 then raise exception 'Please enter your name.'; end if;
  if v_phone like '44%' and length(v_phone) = 12 then v_phone := '0' || substr(v_phone, 3); end if;
  if length(v_phone) not between 10 and 13 then raise exception 'Please enter a valid phone number.'; end if;
  if v_email is not null and v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'Please enter a valid email, or leave it empty.'; end if;
  if length(v_desc) < 3 then raise exception 'Please tell us what you would like to give.'; end if;

  select coalesce(array_agg(distinct c), '{}') into v_cats
    from jsonb_array_elements_text(coalesce(p->'categories', '[]'::jsonb)) c
   where c in ('tins', 'fresh', 'bakery', 'chilled', 'frozen', 'clothes', 'bedding', 'toiletries', 'household', 'furniture', 'baby', 'other');
  if cardinality(v_cats) = 0 then raise exception 'Please tick at least one type.'; end if;

  select coalesce(array_agg(x), '{}') into v_photos
    from (select x from jsonb_array_elements_text(coalesce(p->'photos', '[]'::jsonb)) x limit 5) t
   where x ~ '^incoming/[0-9a-f-]{36}/[A-Za-z0-9._-]{1,80}$';

  begin v_use_by := nullif(p->>'use_by', '')::date; exception when others then raise exception 'Please enter a valid use-by date.'; end;
  if v_use_by is not null and v_use_by < london_today() then
    raise exception 'Sorry – by law we cannot accept food that is past its use-by date.';
  end if;

  if v_how = 'collect' then
    if length(coalesce(btrim(p->>'address'), '')) < 5 then raise exception 'Please enter the collection address.'; end if;
    if v_pc is null or v_pc !~ '^[A-Z]{1,2}[0-9][A-Z0-9]? ?[0-9][A-Z]{2}$' then raise exception 'Please enter a valid UK postcode.'; end if;
    begin v_date := (p->>'collect_date')::date; v_from := (p->>'collect_from')::time; v_to := (p->>'collect_to')::time;
    exception when others then raise exception 'Please choose a collection day and times.'; end;
    if v_date is null or v_from is null or v_to is null then raise exception 'Please choose a collection day and times.'; end if;
    if v_date < london_today() or v_date > london_today() + 30 then raise exception 'Please choose a collection day in the next 30 days.'; end if;
    if v_to <= v_from then raise exception 'The "until" time must be after the "from" time.'; end if;
    if v_use_by is not null and v_date > v_use_by then raise exception 'The collection day must be on or before the use-by date.'; end if;
  elsif v_pc is not null and v_pc !~ '^[A-Z]{1,2}[0-9][A-Z0-9]? ?[0-9][A-Z]{2}$' then
    raise exception 'Please enter a valid UK postcode, or leave it empty.';
  end if;

  if (p->>'confirmed_safe')::boolean is not true then
    raise exception '%', case when v_cats && FOOD then 'Please confirm the food safety points.' else 'Please confirm the items are clean and in good condition.' end;
  end if;
  if (p->>'data_consent')::boolean is not true then raise exception 'Please agree to us keeping your details for this donation.'; end if;

  if (select count(*) from surplus_offers where phone = v_phone and created_at > now() - interval '10 minutes') >= 3
     or (select count(*) from surplus_offers where created_at > now() - interval '10 minutes') >= 40 then
    raise exception 'Too many offers in a short time – please wait a few minutes, or call us.';
  end if;

  v_id := nextval(pg_get_serial_sequence('public.surplus_offers', 'id'));
  v_ref := 'GIVE-' || to_char(london_today(), 'YYMMDD') || '-' || v_id;
  insert into surplus_offers (id, ref, donor_type, business_name, contact_name, phone, email, address, postcode, description, categories,
                              quantity, use_by, photos, handover, collect_date, collect_from, collect_to, notes, confirmed_safe, data_consent)
  overriding system value
  values (v_id, v_ref, v_type, case when v_type = 'business' then left(btrim(p->>'business_name'), 120) end, left(v_name, 120), v_phone,
          left(v_email, 120), case when v_how = 'collect' then left(btrim(p->>'address'), 300) end, v_pc, left(v_desc, 1000), v_cats,
          left(nullif(btrim(coalesce(p->>'quantity', '')), ''), 200), case when v_cats && FOOD then v_use_by end, v_photos, v_how,
          case when v_how = 'collect' then v_date end, case when v_how = 'collect' then v_from end, case when v_how = 'collect' then v_to end,
          left(nullif(btrim(coalesce(p->>'notes', '')), ''), 1000), true, true);
  return jsonb_build_object('ok', true, 'ref', v_ref);
end $$;

-- ---------------------------------------------------------------------
-- 2. Admin review: approve (to all drivers, or to one driver), decline, mark received
-- ---------------------------------------------------------------------
create or replace function public.admin_review_offer(p_id bigint, p_action text, p_driver uuid default null, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o surplus_offers;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  select * into o from surplus_offers where id = p_id for update;
  if not found then raise exception 'Offer not found.'; end if;

  if p_action = 'approve' then
    if o.status not in ('pending', 'declined') then raise exception 'This offer has already been dealt with.'; end if;
    if p_driver is not null then
      if o.handover <> 'collect' then raise exception 'Drop-off offers do not need a driver.'; end if;
      if not public.is_driver(p_driver) then raise exception 'That person is not an approved Collections driver.'; end if;
      update surplus_offers set status = 'claimed', driver_id = p_driver, claimed_at = now(), reviewed_by = auth.uid(), reviewed_at = now(),
             decline_reason = null, updated_at = now() where id = p_id;
    else
      update surplus_offers set status = 'approved', reviewed_by = auth.uid(), reviewed_at = now(), decline_reason = null, updated_at = now() where id = p_id;
    end if;
  elsif p_action = 'assign' then
    if o.status not in ('approved', 'claimed') or o.handover <> 'collect' then raise exception 'Only approved collections can be given to a driver.'; end if;
    if p_driver is null or not public.is_driver(p_driver) then raise exception 'Please choose an approved Collections driver.'; end if;
    update surplus_offers set status = 'claimed', driver_id = p_driver, claimed_at = now(), updated_at = now() where id = p_id;
  elsif p_action = 'decline' then
    if o.status in ('collected') then raise exception 'This offer has already been collected.'; end if;
    update surplus_offers set status = 'declined', driver_id = null, reviewed_by = auth.uid(), reviewed_at = now(),
           decline_reason = left(nullif(btrim(coalesce(p_reason, '')), ''), 500), updated_at = now() where id = p_id;
  elsif p_action = 'received' then
    if o.status not in ('approved', 'claimed') then raise exception 'Approve the offer first.'; end if;
    update surplus_offers set status = 'collected', collected_at = now(), updated_at = now() where id = p_id;
  else
    raise exception 'Unknown action.';
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Drivers the admin can choose from
create or replace function public.admin_drivers()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.full_name) order by p.full_name)
                   from people p where public.is_driver(p.id)), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- 3. Drivers
-- ---------------------------------------------------------------------
-- Approved collections show only the area (first half of the postcode).
-- Collections this driver has taken show the full address and phone.
create or replace function public.driver_offers()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_driver() then raise exception 'This is for volunteers with the Collections driver role.'; end if;
  return jsonb_build_object(
    'open', coalesce((select jsonb_agg(jsonb_build_object(
              'id', o.id, 'ref', o.ref, 'donor', case when o.donor_type = 'business' then o.business_name else 'A local resident' end,
              'area', split_part(o.postcode, ' ', 1), 'description', o.description, 'categories', o.categories, 'quantity', o.quantity,
              'use_by', o.use_by, 'photos', o.photos, 'date', o.collect_date, 'from', to_char(o.collect_from, 'HH24:MI'), 'to', to_char(o.collect_to, 'HH24:MI'))
              order by o.collect_date, o.collect_from)
            from surplus_offers o where o.status = 'approved' and o.handover = 'collect' and o.collect_date >= london_today()), '[]'::jsonb),
    'mine', coalesce((select jsonb_agg(jsonb_build_object(
              'id', o.id, 'ref', o.ref, 'donor', coalesce(o.business_name, 'Member of the public'), 'contact', o.contact_name, 'phone', o.phone,
              'address', o.address, 'postcode', o.postcode, 'description', o.description, 'categories', o.categories, 'quantity', o.quantity,
              'use_by', o.use_by, 'photos', o.photos, 'notes', o.notes,
              'date', o.collect_date, 'from', to_char(o.collect_from, 'HH24:MI'), 'to', to_char(o.collect_to, 'HH24:MI'))
              order by o.collect_date, o.collect_from)
            from surplus_offers o where o.status = 'claimed' and o.driver_id = auth.uid()), '[]'::jsonb));
end $$;

create or replace function public.claim_surplus_offer(p_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ref text;
begin
  if not public.is_driver() then raise exception 'This is for volunteers with the Collections driver role.'; end if;
  update surplus_offers set status = 'claimed', driver_id = auth.uid(), claimed_at = now(), updated_at = now()
   where id = p_id and status = 'approved' and handover = 'collect'
  returning ref into v_ref;                                    -- one update: two drivers can never take the same collection
  if v_ref is null then raise exception 'Sorry – someone else has just taken this collection.'; end if;
  return jsonb_build_object('ok', true, 'ref', v_ref);
end $$;

create or replace function public.release_surplus_offer(p_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  update surplus_offers set status = 'approved', driver_id = null, claimed_at = null, updated_at = now()
   where id = p_id and status = 'claimed' and driver_id = auth.uid();
  if not found then raise exception 'This collection is not yours.'; end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.collect_surplus_offer(p_id bigint, p_kg numeric default null, p_notes text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if p_kg is not null and (p_kg < 0 or p_kg > 5000) then raise exception 'Please enter the weight in kg (0 – 5000), or leave it empty.'; end if;
  update surplus_offers set status = 'collected', collected_at = now(), collected_kg = round(p_kg, 1),
         staff_notes = concat_ws(E'\n', nullif(staff_notes, ''), nullif(btrim(coalesce(p_notes, '')), '')), updated_at = now()
   where id = p_id and status = 'claimed' and driver_id = auth.uid();
  if not found then raise exception 'This collection is not yours.'; end if;
  return jsonb_build_object('ok', true);
end $$;

-- For the Edge Functions (service key only)
create or replace function public.driver_emails()
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct p.email), '{}') from people p where public.is_driver(p.id) and coalesce(p.email, '') <> ''
$$;
-- Photos no longer linked to any offer (deleted offers, or uploads from forms never sent), older than a day
create or replace function public.orphan_offer_photos()
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(o.name), '{}') from storage.objects o
   where o.bucket_id = 'offers' and o.created_at < now() - interval '1 day'
     and not exists (select 1 from surplus_offers s where o.name = any (s.photos))
$$;

-- ---------------------------------------------------------------------
-- The admin to-do list (dashboard and the 7am email): as in 006, plus offers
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
    || coalesce((select jsonb_agg(jsonb_build_object('kind', 'task', 'text', 'Overdue: ' || title, 'link', 'tasks')) from tasks where status = 'open' and due_date < v_today), '[]')
    -- 015: surplus offers
    || coalesce((select jsonb_agg(jsonb_build_object('kind', 'offer', 'text', 'Check surplus offer ' || ref || ' from ' || coalesce(business_name, contact_name)
                   || case when handover = 'collect' then ' (collection ' || to_char(collect_date, 'Dy DD Mon') || ')' else ' (drop-off)' end, 'link', 'offers') order by created_at)
                 from surplus_offers where status = 'pending'), '[]')
    || coalesce((select jsonb_agg(jsonb_build_object('kind', 'offer', 'text', 'No driver yet for collection ' || ref || ' on ' || to_char(collect_date, 'Dy DD Mon')
                   || ' (' || split_part(postcode, ' ', 1) || ')', 'link', 'offers') order by collect_date)
                 from surplus_offers where status = 'approved' and handover = 'collect' and collect_date between v_today and v_today + 1), '[]');
  return items;
end $$;

-- ---------------------------------------------------------------------
-- Retention: add offers to the nightly clean-up (as in 012, plus offers)
-- ---------------------------------------------------------------------
create or replace function public.purge_expired_data()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s settings;
  n_fb int; n_att int; n_book int; n_rej int; n_done int; n_offer int;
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
  delete from surplus_offers where created_at < now() - make_interval(months => s.offers_keep_months);
  get diagnostics n_offer = row_count;            -- their photos are removed by the morning function (orphan_offer_photos)
  delete from auth.users u using people p
   where p.id = u.id and p.status = 'rejected' and not p.is_admin
     and coalesce(p.approved_at, p.created_at) < now() - make_interval(months => s.rejected_keep_months);
  get diagnostics n_rej = row_count;

  return jsonb_build_object('foodbank_requests', n_fb, 'attendance', n_att, 'bookings', n_book, 'routine_ticks', n_done,
                            'surplus_offers', n_offer, 'rejected_applications', n_rej, 'ran_at', now());
end $$;

revoke execute on function public.submit_surplus_offer(jsonb) from public;
grant execute on function public.submit_surplus_offer(jsonb) to anon, authenticated;
revoke execute on function public.is_driver(uuid), public.admin_review_offer(bigint, text, uuid, text), public.admin_drivers(),
  public.driver_offers(), public.claim_surplus_offer(bigint), public.release_surplus_offer(bigint),
  public.collect_surplus_offer(bigint, numeric, text), public.driver_emails(), public.orphan_offer_photos() from public, anon;
grant execute on function public.is_driver(uuid), public.admin_review_offer(bigint, text, uuid, text), public.admin_drivers(),
  public.driver_offers(), public.claim_surplus_offer(bigint), public.release_surplus_offer(bigint),
  public.collect_surplus_offer(bigint, numeric, text) to authenticated;
revoke execute on function public.driver_emails(), public.orphan_offer_photos() from authenticated;

-- ######################## 016_public_impact ########################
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

-- ######################## 017_referral_only ########################
-- =====================================================================
-- 017 – Stafford Foodbank works by referral
--   People in need first see Citizens Advice (or another support service),
--   who refer them with the online form. The form is for organisations only.
--   • Setting allow_self_referral (off): Admin → Settings. Turn it on only if
--     the manager decides people may ask for themselves again.
--   • A trigger refuses requests that are not from a referrer while it is off,
--     so the rule holds even if someone sends the form some other way.
-- Run once in Supabase → SQL Editor, after 016. Safe to run twice.
-- =====================================================================

alter table public.settings add column if not exists allow_self_referral boolean not null default false;

create or replace function public.foodbank_referral_only()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.submitted_by, 'self') <> 'referrer'
     and not coalesce((select allow_self_referral from settings where id = 1), false) then
    raise exception 'Stafford Foodbank works by referral. Please contact Citizens Advice Stafford on 0808 278 7874 (or the service supporting you) and they will refer you.';
  end if;
  return new;
end $$;

drop trigger if exists foodbank_referral_only on public.foodbank_requests;
create trigger foodbank_referral_only before insert on public.foodbank_requests
  for each row execute function public.foodbank_referral_only();

-- The "New to Stafford?" section on the home page said people could sign up themselves.
-- Change those sentences – only where they still have the original wording, so text the
-- manager has edited in Admin → Settings is kept.
update public.settings set welcome = jsonb_set(welcome, '{lead}', to_jsonb('Whatever your situation, you can come to us, and you don''t need perfect English. For emergency food, Citizens Advice Stafford (free on 0808 278 7874) or the service supporting you will refer you to us.'::text))
 where id = 1 and welcome->>'lead' = 'Whatever your situation, you can come to us. You don''t need perfect English, and you can sign up yourself – you don''t need a referral.';
update public.settings set welcome = jsonb_set(welcome, '{tiles,0,text}', to_jsonb('Free and confidential. A week''s food hamper, plus hygiene products and nappies when you need them. Ask Citizens Advice or your support worker to refer you.'::text))
 where id = 1 and welcome #>> '{tiles,0,text}' = 'Free and confidential. A week''s food hamper, plus hygiene products and nappies when you need them. Sign up online or visit us.';
update public.settings set welcome = jsonb_set(welcome, '{note}', to_jsonb('Citizens Advice Stafford: free on 0808 278 7874, or drop in on Thursdays (10am–12.30pm, 1pm–2.30pm) at 1a St Mary''s Place, ST16 2AR.'::text))
 where id = 1 and welcome->>'note' = 'A support worker or charity can also fill in the form for you.';
update public.settings set welcome = jsonb_set(welcome, '{languages}', (
    select coalesce(jsonb_agg(case l->>'text'
      when 'أهلاً بكم في ستافورد. إذا كنتم بحاجة إلى طعام فنحن نستطيع المساعدة. سلال الطعام الطارئة مجانية وسرّية. يمكنكم تعبئة الاستمارة بأنفسكم، أو زيارتنا.' then jsonb_set(l, '{text}', to_jsonb('أهلاً بكم في ستافورد. إذا كنتم بحاجة إلى طعام فنحن نستطيع المساعدة. سلال الطعام الطارئة مجانية وسرّية. للحصول عليها، تواصلوا أولاً مع Citizens Advice في ستافورد على الرقم المجاني 0808 278 7874، أو مع الجهة التي تساعدكم، وهم يحوّلونكم إلينا.'::text))
      when 'به استافورد خوش آمدید. اگر به غذا نیاز دارید، ما می‌توانیم کمک کنیم. بسته‌های غذای اضطراری رایگان و محرمانه است. می‌توانید خودتان فرم را پر کنید یا نزد ما بیایید.' then jsonb_set(l, '{text}', to_jsonb('به استافورد خوش آمدید. اگر به غذا نیاز دارید، ما می‌توانیم کمک کنیم. بسته‌های غذای اضطراری رایگان و محرمانه است. برای دریافت آن، ابتدا با Citizens Advice استافورد با شماره رایگان 0808 278 7874 یا با سازمانی که به شما کمک می‌کند تماس بگیرید تا شما را به ما معرفی کنند.'::text))
      when 'Ласкаво просимо до Стаффорда. Якщо вам потрібна їжа, ми можемо допомогти. Екстрені продуктові набори безкоштовні та конфіденційні. Ви можете самі заповнити форму або прийти до нас.' then jsonb_set(l, '{text}', to_jsonb('Ласкаво просимо до Стаффорда. Якщо вам потрібна їжа, ми можемо допомогти. Екстрені продуктові набори безкоштовні та конфіденційні. Щоб отримати їх, спершу зверніться до Citizens Advice у Стаффорді за безкоштовним номером 0808 278 7874 або до організації, яка вам допомагає, — вони направлять вас до нас.'::text))
      when 'Bienvenue à Stafford. Si vous avez besoin de nourriture, nous pouvons vous aider. Les colis alimentaires d''urgence sont gratuits et confidentiels. Vous pouvez remplir le formulaire vous-même ou venir nous voir.' then jsonb_set(l, '{text}', to_jsonb('Bienvenue à Stafford. Si vous avez besoin de nourriture, nous pouvons vous aider. Les colis alimentaires d''urgence sont gratuits et confidentiels. Pour en bénéficier, contactez d''abord Citizens Advice à Stafford au 0808 278 7874 (appel gratuit) ou l''organisme qui vous accompagne : ils vous orienteront vers nous.'::text))
      else l end order by n), '[]'::jsonb)
    from jsonb_array_elements(welcome->'languages') with ordinality as x(l, n)))
 where id = 1 and jsonb_typeof(welcome->'languages') = 'array';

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
