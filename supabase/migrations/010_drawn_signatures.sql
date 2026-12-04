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
