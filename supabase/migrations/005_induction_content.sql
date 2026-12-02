-- =====================================================================
-- 005 – The hub's real induction (from Eileen's paperwork, Dec 2026)
--   • SCH Code of Conduct 2026
--   • SCH Essentials of Food Hygiene 2026
--   • SCH Volunteer Data Protection Statement 2025
--   • SCH Volunteer Agreement 2025 → extra fields on the volunteer's record
--   • 12-week probation: one-to-one meeting + manager sign-off
-- Run once in Supabase → SQL Editor, after 001–004.
-- =====================================================================

-- ---------- Extra fields from the Volunteer Agreement ----------
alter table public.people
  add column if not exists area           text,                 -- area/neighbourhood where I am active
  add column if not exists interests      text[] not null default '{}',  -- skills/training/volunteering I would like
  add column if not exists gender         text,
  add column if not exists ethnicity      text,                 -- optional
  add column if not exists declarations_at timestamptz,         -- the three "To be completed by the volunteer" ticks
  add column if not exists one_to_one_at  date,                 -- probation one-to-one with the manager
  add column if not exists signed_off_at  timestamptz,          -- induction signed off by the hub
  add column if not exists signed_off_by  uuid references public.people (id);

-- Volunteers cannot set these themselves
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
  new.one_to_one_at            := old.one_to_one_at;
  new.signed_off_at            := old.signed_off_at;
  new.signed_off_by            := old.signed_off_by;
  return new;
end $$;

-- ---------- Application form now includes the Volunteer Agreement ----------
create or replace function public.save_application(p jsonb, p_submit boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  r people;
  missing text[] := '{}';
  v_decl boolean := coalesce((p->>'decl_nature')::boolean, false) and coalesce((p->>'decl_health_safety')::boolean, false)
                    and coalesce((p->>'decl_code_of_conduct')::boolean, false);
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
    declarations_at    = case when v_decl then coalesce(declarations_at, now()) else null end
  where id = v_uid
  returning * into r;

  if p_submit then
    if r.dob is null then missing := array_append(missing, 'date of birth'); end if;
    if r.address is null then missing := array_append(missing, 'address'); end if;
    if r.postcode is null then missing := array_append(missing, 'postcode'); end if;
    if r.emergency_name is null or r.emergency_phone is null then missing := array_append(missing, 'emergency contact'); end if;
    if r.dbs_status is null then missing := array_append(missing, 'DBS question'); end if;
    if r.data_consent is not true then missing := array_append(missing, 'data consent'); end if;
    if r.declarations_at is null then missing := array_append(missing, 'the three agreement ticks'); end if;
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

-- ---------- Replace the sample induction with the hub's real paperwork ----------
delete from public.induction_modules where title in
  ('Welcome to Staffordshire Community Hub', 'Health and safety', 'Safeguarding', 'Confidentiality and data protection', 'Food hygiene');

insert into public.induction_modules (title, body, questions, role_id, sort) values
('Code of Conduct',
 E'Volunteering at Staffordshire Community Hub involves:\n\n• Always listening to your trainers and to other volunteers on site.\n• Being honest about how much volunteering you can do. There is no set amount – your supervisor will advise you which days and times to attend.\n• Being reliable and not letting other volunteers down. We monitor attendance and time keeping on every shift.\n• Asking for help and training when you need it – this is VERY important!\n• Always respecting other people''s backgrounds and beliefs. We operate a zero-tolerance policy on this.\n• Keeping each other safe and secure on site, and reporting any concerns to your supervisor.\n• Having fun, being creative and learning new skills along the journey.\n\nEvery volunteer has a 12-week probationary period and an induction list to complete. This includes ALL induction paperwork completed and signed off, and a successful one-to-one meeting with the manager.\n\nWe ask for your contact details and some basic background information for two reasons:\n• Safety – so we can contact you, and for insurance purposes.\n• Programme monitoring and reporting – we report on the number of volunteers and check that we are reaching all sections of our community in Staffordshire.\n\nYou are very important to Community Organisers and to the wider community. Thank you for getting involved in Stafford''s first Surplus Food Environmental Project.',
 '[{"q":"You are not sure how to do a task. What should you do?","options":["Guess and carry on","Ask for help and training – this is very important","Leave it for someone else"],"answer":1},
   {"q":"How long is the probationary period for new volunteers?","options":["1 week","12 weeks","There is no probation"],"answer":1},
   {"q":"What is the hub''s policy on disrespecting other people''s backgrounds or beliefs?","options":["Zero tolerance","A warning first","It depends on the situation"],"answer":0},
   {"q":"Who tells you which days and times to attend?","options":["Your supervisor","Other volunteers","Nobody – just turn up"],"answer":0}]', null, 1),

('Essentials of Food Hygiene',
 E'Everyone volunteering must read and understand this before helping at the Surplus Food Project.\n\n• Keep yourself clean. If possible, wear clean black trousers and top – a uniform will be supplied.\n• Always wash your hands thoroughly: before handling food, after visiting the toilet, after handling raw foods or waste, before starting work, after every break and after blowing your nose.\n• Before you start work, tell your supervisor about any skin, nose, throat, stomach or bowel trouble, or an infected wound. You are breaking the law if you don''t.\n• Make sure cuts and sores are covered with a waterproof, high-visibility dressing.\n• Avoid unnecessary handling of food.\n• Do not smoke, eat or drink in a food room, and never cough or sneeze over food.\n• Clean as you go, and keep all equipment and surfaces clean.\n• If you see something wrong, tell your supervisor.\n• Follow any safety instructions on food packaging or from your supervisor.\n• Keep perishable food refrigerated at all times.\n• Keep raw and cooked food separate.',
 '[{"q":"You have had a stomach upset since last night. What must you do?","options":["Come in and say nothing","Tell your supervisor before starting work","Just wear gloves"],"answer":1},
   {"q":"How should a cut on your hand be covered?","options":["It does not need covering","With a waterproof, high-visibility dressing","With a tissue"],"answer":1},
   {"q":"When must you wash your hands?","options":["Only at the start of the day","Before handling food, after the toilet, after breaks and after handling raw food or waste","Only if they look dirty"],"answer":1},
   {"q":"Raw and cooked food should be…","options":["Kept separate","Stored together to save space","Put in the same box"],"answer":0},
   {"q":"Can you eat or drink in a food room?","options":["Yes, if you are careful","No – never smoke, eat or drink in a food room","Only drinks"],"answer":1}]', null, 2),

('Data Protection',
 E'The hub''s systems record a range of data, including personal data about clients. Some of it is sensitive. All client personal data must always be kept and handled securely, and must never be revealed to others or used inappropriately. Our projects are registered with the Information Commissioner''s Office (ICO) and aim to comply fully with the Data Protection Act. Anyone with access to client data must act responsibly and follow our data protection policy.\n\nBy completing this section you agree that:\n\n• I will not leave member forms, vouchers or other paperwork containing client data where others may see them.\n• I will only access, change, delete or share client data when it is necessary to keep accurate records or to carry out tasks I have been asked to do.\n• I will not disclose any information – especially sensitive information – or share client data with any other organisation or person, unless directed by the hub manager.\n• I will not export or print client data from our systems unless the hub manager explicitly asks me to.\n• I will keep my data and other information on work systems, including passwords, secure at all times.\n• I will keep my passwords confidential and never share my account with anyone, even colleagues.\n• I will never discuss data or information I come across at any of our projects, even after I leave – including information about suppliers and partner networks.\n\nIf you are not sure what any of this means, ask your line manager or volunteer co-ordinator.',
 '[{"q":"A friend asks if someone they know uses the foodbank. What do you do?","options":["Tell them – it is only a friend","Say nothing: client information is never shared unless the hub manager directs it","Check the system and let them know"],"answer":1},
   {"q":"A colleague forgot their password and asks to use your account. What do you do?","options":["Share it, they are a colleague","Never share your account or password, even with colleagues","Write your password down for them"],"answer":1},
   {"q":"When can you print or export client data?","options":["Whenever it is useful","Only when the hub manager explicitly asks you to","Never ask, just do it at the end of the day"],"answer":1},
   {"q":"Do these rules still apply after you stop volunteering?","options":["Yes, you must never discuss the information, even after you leave","No, only while volunteering"],"answer":0}]', null, 3);

-- If anyone already finished the old sample induction, they must do the real one
update public.people set induction_completed_at = null where induction_completed_at is not null and signed_off_at is null;
