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
