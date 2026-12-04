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
  (7, 'Admin emails now',  (select array_to_string(admin_emails, ', ') from public.settings where id = 1)),
  (8, 'Foodbank inbox now', (select coalesce(foodbank_email, '(not set)') from public.settings where id = 1)),
  (9, 'Welcome section now', (select case when (welcome->>'enabled')::boolean is false then 'hidden' else 'shown' end from public.settings where id = 1))
) t(n, item, result) order by n;
