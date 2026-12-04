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
