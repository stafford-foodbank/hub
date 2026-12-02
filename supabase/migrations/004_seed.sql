-- =====================================================================
-- Starting data. Everything here can be changed later in the admin dashboard.
-- =====================================================================

-- Hub location (Stafford Foodbank, Bellasis Street). Check it, then adjust in Admin → Settings.
update public.settings set hub_lat = 52.8061, hub_lng = -2.1173,
  admin_emails = '{staffordshirecommunityhub@gmail.com}' where id = 1;

-- Roles: days are ISO weekdays (1 = Monday … 7 = Sunday)
insert into public.roles (name, description, days, start_time, end_time, min_per_day, max_per_day, bookable, sort) values
  ('Foodbank team',  'Sorting deliveries, packing hampers and welcoming visitors', '{1,2,3,4,5,6}', '10:00', '16:00', 5, 7, true,  1),
  ('Community Hub',  'Front of house, the social supermarket and the community space', '{2,3,4,5}', '09:30', '16:00', 2, 4, true,  2),
  ('Workshop',       'Running or helping with workshops and activities', '{2,3,4,5}', '10:00', '16:00', 1, 3, true,  3),
  ('Barber',         'Free haircuts for visitors', '{6}', '11:00', '14:00', 1, 2, true,  4),
  ('IT',             'Computers, the website and helping visitors online', '{2,3,4,5}', '10:00', '16:00', 0, 2, true,  5),
  ('Staff',          'Paid or regular staff shifts', '{1,2,3,4,5,6}', '09:30', '16:00', 1, 3, true,  6),
  ('Manager',        'Managers and coordinators (no rota booking)', '{1,2,3,4,5,6}', '09:30', '16:00', 0, 3, false, 7);

-- Induction: SAMPLE content so the system works on day one.
-- Replace it with the hub's real induction in Admin → Induction.
insert into public.induction_modules (title, body, questions, role_id, sort) values
('Welcome to Staffordshire Community Hub',
 E'Thank you for volunteering with us. The hub runs Stafford Foodbank, the Community Social Supermarket and the Surplus Food Project.\n\nEvery visitor is treated with dignity and respect, whatever their situation. Always sign in when you arrive and sign out when you leave, using the volunteer page on your phone.\n\nIf you cannot come to a shift you booked, cancel it as early as possible so another volunteer can take your place.',
 '[{"q":"What should you do if you cannot make a shift you booked?","options":["Just do not turn up","Cancel it on the volunteer page as early as possible","Send a friend instead"],"answer":1},
   {"q":"When should you check in and out?","options":["When you arrive and when you leave","Only on your first day","Never"],"answer":0}]', null, 1),
('Health and safety',
 E'Lift with your legs, not your back, and ask for help with anything heavy. Keep walkways and fire exits clear at all times.\n\nReport any accident, spill or hazard to the manager on duty straight away. Know where the first aid kit and fire exits are on your first shift.',
 '[{"q":"You see a spill on the floor. What do you do?","options":["Ignore it","Report it or make it safe straight away","Wait until the end of the shift"],"answer":1},
   {"q":"Fire exits should be…","options":["Kept clear at all times","Used for storing boxes","Locked during opening hours"],"answer":0}]', null, 2),
('Safeguarding',
 E'Some of the people we support are vulnerable. If you are worried that someone is at risk of harm, tell the safeguarding lead or the manager on duty the same day.\n\nDo not promise to keep a secret, and do not investigate yourself. Write down what you saw or heard, in the person''s own words.',
 '[{"q":"A visitor tells you something that worries you about their safety. What do you do?","options":["Promise to keep it secret","Tell the safeguarding lead or manager the same day","Investigate it yourself"],"answer":1}]', null, 3),
('Confidentiality and data protection',
 E'Everything visitors tell us is confidential. Never share names, addresses or stories outside the hub, including on social media.\n\nOnly look at information you need for your role, and never take photos of forms or screens.',
 '[{"q":"Can you post a photo of a visitor on your social media?","options":["Yes, if they look happy","No, never without the hub''s written permission","Only on a private account"],"answer":1}]', null, 4);

insert into public.induction_modules (title, body, questions, role_id, sort)
select 'Food hygiene',
 E'Wash your hands before handling food and wear gloves where provided. Check use-by dates: food past its use-by date must never be given out.\n\nKeep chilled food in the fridge and record fridge temperatures as instructed. Ask a manager if you are unsure about any item.',
 '[{"q":"Food past its use-by date should be…","options":["Given out quickly","Thrown away / set aside, never given out","Put back on the shelf"],"answer":1}]',
 id, 5 from public.roles where name = 'Foodbank team';

-- =====================================================================
-- FIRST ADMIN (run once, after Eileen has joined on the volunteer page):
--   update public.people set status = 'approved', is_admin = true, person_type = 'staff'
--   where email = 'her-email@example.com';
--   update public.person_roles set status = 'approved' where person_id =
--     (select id from public.people where email = 'her-email@example.com');
-- =====================================================================
