-- =====================================================================
-- Staffordshire Community Hub – database schema
-- Run in Supabase: SQL Editor → paste → Run (files 001, 002, 003, 004 in order)
-- =====================================================================

-- ---------- Settings (one row) ----------
create table public.settings (
  id                     int primary key default 1 check (id = 1),
  hub_lat                double precision,
  hub_lng                double precision,
  checkin_radius_m       int  not null default 150 check (checkin_radius_m between 20 and 2000),
  door_code_mode         text not null default 'auto' check (door_code_mode in ('auto', 'manual')),
  door_code_manual       text,
  code_secret            text not null default md5(random()::text || clock_timestamp()::text),
  foodbank_max_visits    int  not null default 6,
  foodbank_window_months int  not null default 6,
  admin_emails           text[] not null default '{}',
  site_url               text not null default 'https://staffordshirecommunityhub.org',
  updated_at             timestamptz not null default now()
);
insert into public.settings (id) values (1);

-- ---------- Volunteer / staff roles ----------
create table public.roles (
  id           bigint generated always as identity primary key,
  name         text not null unique,
  description  text not null default '',
  days         int[] not null default '{2,3,4,5}',      -- ISO weekday: 1=Mon … 7=Sun
  start_time   time not null default '10:00',
  end_time     time not null default '16:00',
  min_per_day  int  not null default 1 check (min_per_day >= 0),
  max_per_day  int  not null default 5 check (max_per_day >= 1),
  bookable     boolean not null default true,            -- false = no rota (e.g. Manager)
  active       boolean not null default true,
  sort         int  not null default 0,
  check (max_per_day >= min_per_day),
  check (end_time > start_time),
  check (days <@ array[1,2,3,4,5,6,7])
);

-- ---------- People: the core record for every volunteer and member of staff ----------
create table public.people (
  id                       uuid primary key references auth.users (id) on delete cascade,
  full_name                text not null check (length(full_name) between 2 and 120),
  email                    text not null,
  phone                    text not null,
  person_type              text not null default 'volunteer' check (person_type in ('volunteer', 'staff')),
  status                   text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'inactive')),
  is_admin                 boolean not null default false,
  created_at               timestamptz not null default now(),
  approved_at              timestamptz,
  approved_by              uuid references public.people (id),
  -- Application (completed by the person after approval)
  dob                      date,
  address                  text,
  postcode                 text,
  emergency_name           text,
  emergency_relation       text,
  emergency_phone          text,
  medical_info             text,
  access_needs             text,
  skills                   text,
  languages                text,
  availability_notes       text,
  dbs_status               text check (dbs_status in ('none', 'applied', 'have')),
  dbs_number               text,
  dbs_issue_date           date,
  reference_name           text,
  reference_contact        text,
  photo_consent            boolean,
  data_consent             boolean,
  application_completed_at timestamptz,
  induction_completed_at   timestamptz
);
create index people_status_idx on public.people (status);

-- Private notes about a person – admins only
create table public.admin_notes (
  id          bigint generated always as identity primary key,
  person_id   uuid not null references public.people (id) on delete cascade,
  note        text not null check (length(note) between 1 and 4000),
  created_by  uuid references public.people (id),
  created_at  timestamptz not null default now()
);

-- Which roles a person asked for, and whether an admin approved each one
create table public.person_roles (
  person_id  uuid   not null references public.people (id) on delete cascade,
  role_id    bigint not null references public.roles (id) on delete cascade,
  status     text   not null default 'requested' check (status in ('requested', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  primary key (person_id, role_id)
);

-- ---------- Online induction ----------
create table public.induction_modules (
  id         bigint generated always as identity primary key,
  title      text not null,
  body       text not null default '',                  -- plain text, paragraphs separated by blank lines
  questions  jsonb not null default '[]',               -- [{"q":"…","options":["…","…"],"answer":0}]
  role_id    bigint references public.roles (id) on delete set null,  -- null = everyone
  sort       int not null default 0,
  active     boolean not null default true
);

create table public.induction_progress (
  person_id  uuid   not null references public.people (id) on delete cascade,
  module_id  bigint not null references public.induction_modules (id) on delete cascade,
  passed_at  timestamptz not null default now(),
  primary key (person_id, module_id)
);

-- ---------- Rota ----------
create table public.bookings (
  id            bigint generated always as identity primary key,
  person_id     uuid   not null references public.people (id) on delete cascade,
  role_id       bigint not null references public.roles (id) on delete cascade,
  shift_date    date   not null,
  status        text   not null default 'booked' check (status in ('booked', 'cancelled')),
  created_at    timestamptz not null default now(),
  cancelled_at  timestamptz
);
create unique index bookings_one_active on public.bookings (person_id, role_id, shift_date) where status = 'booked';
create index bookings_date_idx on public.bookings (shift_date) where status = 'booked';

-- ---------- Attendance (check in / out) ----------
create table public.attendance (
  id                    bigint generated always as identity primary key,
  person_id             uuid not null references public.people (id) on delete cascade,
  work_date             date not null,
  check_in              timestamptz not null,
  check_in_distance_m   int,
  check_out             timestamptz,
  check_out_distance_m  int,
  hours                 numeric(5, 2),
  unique (person_id, work_date)
);

-- ---------- Stafford Foodbank emergency requests ----------
create table public.foodbank_requests (
  id               bigint generated always as identity primary key,
  ref              text unique,
  created_at       timestamptz not null default now(),
  -- Who filled it in
  submitted_by     text not null check (submitted_by in ('self', 'referrer')),
  referrer_org     text,
  referrer_name    text,
  referrer_email   text,
  referrer_phone   text,
  client_consent   boolean not null default false,
  -- Client
  full_name        text not null,
  address          text not null,
  postcode         text not null,
  dob              date not null,
  email            text,
  phone            text not null,
  phone_key        text not null,          -- digits only, for matching
  postcode_key     text not null,          -- no spaces, upper case
  name_key         text not null,          -- letters only, lower case
  crisis           text not null,
  employment       text not null,
  under5           int not null default 0,
  under10          int not null default 0,
  under18          int not null default 0,
  adults           int not null default 1,
  household        int generated always as (under5 + under10 + under18 + adults) stored,
  refugee          boolean not null default false,
  refugee_count    int not null default 0,
  allergies        boolean not null,
  allergy_details  text,
  hygiene          boolean not null,
  hygiene_details  text,
  pets             boolean not null,
  pet_details      text,
  further_info     text,
  agreed_rules     boolean not null,
  data_consent     boolean not null,
  -- Worked out automatically
  visit_total      int not null default 1,
  visit_recent     int not null default 1,
  matched_on       text,
  stage            text,
  limit_alert      boolean not null default false,
  -- Office use only
  status           text not null default 'new' check (status in ('new', 'in_progress', 'done', 'cancelled')),
  referral_org_office text,
  people_fed       int,
  weights_out_kg   numeric(7, 2),
  financial_outcome numeric(9, 2),
  staff_notes      text,
  handled_by       uuid references public.people (id),
  check (under5 between 0 and 20 and under10 between 0 and 20 and under18 between 0 and 20 and adults between 0 and 20),
  check (under5 + under10 + under18 + adults >= 1)
);
create index foodbank_phone_idx    on public.foodbank_requests (phone_key);
create index foodbank_dob_idx      on public.foodbank_requests (dob);
create index foodbank_created_idx  on public.foodbank_requests (created_at desc);
