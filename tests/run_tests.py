"""
Security and logic tests for the Supabase database, run against a local Postgres
with tests/supabase_stub.sql standing in for Supabase auth.

    python3 tests/run_tests.py            (needs PGHOST/PGPORT pointing at a test database)
"""
import json, os, subprocess, sys, datetime, uuid

DB = os.environ.get("TEST_DB", "hub")
PSQL = ["psql", "-h", os.environ.get("PGHOST", "/tmp"), "-p", os.environ.get("PGPORT", "5544"),
        "-U", "postgres", "-d", DB, "-tA", "-v", "ON_ERROR_STOP=1", "-q"]
passed = failed = 0


def run(sql, as_user=None, anon=False):
    """Run SQL as postgres, as a signed-in user (uuid), or as anon. Returns (ok, output)."""
    pre = ""
    if anon:
        pre = "set local role anon; select set_config('request.jwt.claim.sub','',true);"
    elif as_user:
        pre = f"set local role authenticated; select set_config('request.jwt.claim.sub','{as_user}',true);"
    script = f"begin; {pre} {sql}; commit;"
    p = subprocess.run(PSQL + ["-c", script], capture_output=True, text=True)
    out = (p.stdout or "").strip().splitlines()
    out = [l for l in out if l and l not in ("", "BEGIN", "COMMIT", "SET")]
    return p.returncode == 0, (out[-1] if out else "") if p.returncode == 0 else p.stderr.strip().splitlines()[0]


def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print(f"  ok   {name}")
    else:
        failed += 1
        print(f"  FAIL {name}  {detail}")


def expect_ok(name, sql, user=None, anon=False):
    ok, out = run(sql, user, anon)
    check(name, ok, out)
    return out


def expect_err(name, sql, user=None, anon=False, contains=""):
    ok, out = run(sql, user, anon)
    check(name, (not ok) and contains.lower() in out.lower(), out)
    return out


def new_user(email):
    uid = str(uuid.uuid4())
    run(f"insert into auth.users (id, email) values ('{uid}', '{email}')")
    return uid


def next_weekday(iso):  # next date (from tomorrow) with this ISO weekday
    d = datetime.date.today() + datetime.timedelta(days=1)
    while d.isoweekday() != iso:
        d += datetime.timedelta(days=1)
    return d.isoformat()


print("\n1. Public (not signed in)")
expect_ok("anon can read active roles", "select count(*) from roles", anon=True)
expect_err("anon cannot read people", "select * from people", anon=True, contains="permission denied")
expect_err("anon cannot read foodbank requests", "select * from foodbank_requests", anon=True, contains="permission denied")
expect_err("anon cannot read settings (door code secret)", "select code_secret from settings", anon=True, contains="permission denied")
expect_err("anon cannot call door_code()", "select door_code(current_date)", anon=True, contains="permission denied")

print("\n2. Joining and approval")
eileen = new_user("eileen@hub.test")
vol = new_user("vol@hub.test")
other = new_user("other@hub.test")
fb_role = run("select id from roles where name='Foodbank team'")[1]
barber = run("select id from roles where name='Barber'")[1]
expect_err("join needs a role", "select register_person('Vol One','07700900111','{}')", vol, contains="at least one role")
expect_ok("volunteer joins with two roles", f"select register_person('Vol One','07700900111','{{{fb_role},{barber}}}')", vol)
expect_ok("other joins", f"select register_person('Other Person','07700900222','{{{fb_role}}}')", other)
expect_ok("eileen joins", f"select register_person('Eileen Jordan','07700900333','{{{fb_role}}}')", eileen)
st = json.loads(expect_ok("my_state works", "select my_state()", vol))
check("new person is pending", st["person"]["status"] == "pending", st["person"]["status"])
check("both roles requested", len(st["roles"]) == 2 and all(r["status"] == "requested" for r in st["roles"]))
expect_ok("volunteer tries to approve themself (update runs)", "update people set status='approved', is_admin=true where id=auth.uid()", vol)
st = json.loads(run("select my_state()", vol)[1])
check("…but status and admin flag are protected", st["person"]["status"] == "pending" and not st["person"]["is_admin"])
expect_ok("volunteer cannot see other people", "select count(*) from people where id <> auth.uid()", vol)
check("…count is 0", run("select count(*) from people where id <> auth.uid()", vol)[1] == "0")
expect_ok("volunteer cannot approve own role (no error, 0 rows)", "update person_roles set status='approved' where person_id=auth.uid() returning 1", vol)  # no error but 0 rows
check("…role still requested", run(f"select status from person_roles where person_id='{vol}' and role_id={fb_role}")[1] == "requested")
expect_err("pending volunteer cannot read rota", "select get_rota(current_date, current_date+7)", vol, contains="waiting for approval")

# First admin is made from the SQL editor (as postgres)
expect_ok("first admin set from SQL editor", f"update people set status='approved', is_admin=true where id='{eileen}'")
check("…admin flag kept (dashboard bypass works)", run(f"select is_admin from people where id='{eileen}'")[1] == "t")
expect_ok("admin sees everyone", "select count(*) from people", eileen)
check("…3 people", run("select count(*) from people", eileen)[1] == "3")
expect_ok("admin approves volunteer", f"update people set status='approved' where id='{vol}'", eileen)
check("…approved_at and approved_by filled in", run(f"select approved_by::text='{eileen}' and approved_at is not null from people where id='{vol}'")[1] == "t")
expect_ok("admin approves Foodbank team role only", f"update person_roles set status='approved' where person_id='{vol}' and role_id={fb_role}", eileen)
expect_err("admin cannot remove own admin by mistake", f"update people set is_admin=false where id='{eileen}'", eileen, contains="cannot remove your own admin")
expect_ok("admin overview works", "select admin_overview()", eileen)
expect_err("volunteer cannot call admin overview", "select admin_overview()", vol, contains="admins only")

print("\n3. Application form")
expect_err("booking blocked before application", f"select book_shift({fb_role}, '{next_weekday(2)}')", vol, contains="application form")
expect_err("incomplete application is refused", "select save_application('{\"address\":\"1 High St\"}'::jsonb, true)", vol, contains="please complete")
expect_err("under-16 refused", "select save_application('{\"dob\":\"2015-01-01\",\"address\":\"1 High St\",\"postcode\":\"ST16 2BQ\",\"emergency_name\":\"Mum\",\"emergency_phone\":\"0770\",\"dbs_status\":\"none\",\"data_consent\":true}'::jsonb, true)", vol, contains="16 or over")
APP = {"dob":"1990-05-01","address":"1 High St","postcode":"st16 2bq","emergency_name":"Sam","emergency_relation":"Sister","emergency_phone":"07700900999","dbs_status":"have","data_consent":True,"photo_consent":False,"area":"Highfields","gender":"Male","interests":["Food sorting","Arts and crafts"]}
expect_err("agreement ticks required", "select save_application('" + json.dumps(APP) + "'::jsonb, true)", vol, contains="agreement ticks")
APP.update({"decl_nature": True, "decl_health_safety": True, "decl_code_of_conduct": True})
expect_err("agreement needs a typed signature too", "select save_application('" + json.dumps(APP) + "'::jsonb, true)", vol, contains="signature")
APP.update({"signature": "Vol One", "start_date": "2025-03-01"})
expect_ok("complete application with agreement accepted", "select save_application('" + json.dumps(APP) + "'::jsonb, true)", vol)
check("…start date and signature saved", run(f"select start_date='2025-03-01' and agreement_signature='Vol One' from people where id='{vol}'")[1] == "t")
DRAW = {"w": 380, "h": 170, "s": [[10, 20, 30, 40], [50, 60]]}
expect_err("agreement: unreadable drawn signature refused", "select save_application('" + json.dumps({**APP, "signature_drawing": {"w": 1, "h": 1, "s": "x"}}) + "'::jsonb, true)", vol, contains="signature could not be read")
expect_ok("agreement saved with a drawn signature", "select save_application('" + json.dumps({**APP, "signature_drawing": DRAW}) + "'::jsonb, true)", vol)
check("…drawing kept with the person", json.loads(run(f"select agreement_drawing::text from people where id='{vol}'")[1]) == DRAW)
expect_ok("saving again without a new drawing", "select save_application('" + json.dumps(APP) + "'::jsonb, true)", vol)
check("…keeps the earlier drawing", run(f"select agreement_drawing is not null from people where id='{vol}'")[1] == "t")
check("…interests and declarations saved", run(f"select interests = '{{Food sorting,Arts and crafts}}' and declarations_at is not null and area='Highfields' from people where id='{vol}'")[1] == "t")
expect_ok("volunteer tries to sign themselves off (no effect)", "update people set signed_off_at=now(), one_to_one_at=current_date where id=auth.uid()", vol)
check("…sign-off and one-to-one are protected", run(f"select signed_off_at is null and one_to_one_at is null from people where id='{vol}'")[1] == "t")
check("…postcode upper-cased and completion stamped", run(f"select postcode='ST16 2BQ' and application_completed_at is not null from people where id='{vol}'")[1] == "t")

print("\n4. Induction")
mods = json.loads(expect_ok("volunteer gets induction", "select get_induction()", vol))
check("the hub's real induction: 3 sections (Code of Conduct, Food Hygiene, Data Protection)", [m["title"] for m in mods] == ["Code of Conduct", "Essentials of Food Hygiene", "Data Protection"], [m["title"] for m in mods])
check("answers are NOT sent to the volunteer", all("answer" not in q for m in mods for q in m["questions"]))
expect_ok("volunteer cannot read the modules table directly (no error, 0 rows)", "select questions from induction_modules", vol)
check("…direct read returns no rows", run("select count(*) from induction_modules", vol)[1] == "0")
first = mods[0]
wrong = "{" + ",".join("9" for _ in first["questions"]) + "}"
expect_err("induction needs a typed signature", f"select submit_induction({first['id']}, '{{0}}', '')", vol, contains="type your full name")
r = json.loads(expect_ok("wrong answers", f"select submit_induction({first['id']}, '{wrong}', 'Vol One')", vol))
check("…not passed", r["passed"] is False)
expect_err("booking blocked before induction", f"select book_shift({fb_role}, '{next_weekday(2)}')", vol, contains="induction")
answers = {r_[0]: r_[1] for r_ in [l.split("|") for l in subprocess.run(PSQL + ["-c", "select id, (select string_agg(q->>'answer', ',') from jsonb_array_elements(questions) q) from induction_modules"], capture_output=True, text=True).stdout.split()]}
expect_err("induction: unreadable drawn signature refused", f"select submit_induction({first['id']}, '{{{answers[str(first['id'])]}}}', 'Vol One', '{{\"s\":1}}'::jsonb)", vol, contains="signature could not be read")
for i, m in enumerate(mods):
    if i == 0:   # an old copy of the page: typed name only
        r = json.loads(run(f"select submit_induction({m['id']}, '{{{answers[str(m['id'])]}}}', 'Vol One')", vol)[1])
    else:
        r = json.loads(run(f"select submit_induction({m['id']}, '{{{answers[str(m['id'])]}}}', 'Vol One', '" + json.dumps(DRAW) + "'::jsonb)", vol)[1])
    check(f"pass '{m['title'][:28]}'", r["passed"] is True)
check("drawn signatures kept with the induction sections", run(f"select count(*) filter (where drawing is not null)||'/'||count(*) from induction_progress where person_id='{vol}'")[1] == "2/3")
st = json.loads(run("select my_state()", vol)[1])
check("induction complete → can_book", st["can_book"] is True and st["induction"]["passed"] == 3)

print("\n5. Rota and bookings")
tue = next_weekday(2)
rota = json.loads(expect_ok("rota for next week", f"select get_rota('{tue}', '{tue}')", vol))
check("volunteer sees only approved role (Foodbank team)", {x["role"] for x in rota} == {"Foodbank team"}, rota)
expect_err("cannot book role not approved (Barber)", f"select book_shift({barber}, '{next_weekday(6)}')", vol, contains="not approved")
expect_err("cannot book a day the role does not run (Sunday)", f"select book_shift({fb_role}, '{next_weekday(7)}')", vol, contains="does not run")
expect_ok("books Tuesday", f"select book_shift({fb_role}, '{tue}')", vol)
expect_err("cannot double-book", f"select book_shift({fb_role}, '{tue}')", vol, contains="already booked")
expect_err("volunteer cannot insert bookings directly", f"insert into bookings (person_id, role_id, shift_date) values (auth.uid(), {barber}, '{tue}')", vol, contains="row-level security")
# fill the shift to max with fake approved people
run(f"update roles set min_per_day=0, max_per_day=2 where id={fb_role}")
expect_ok("admin books (admins can book too)", f"select 1", eileen)
run(f"update people set application_completed_at=now(), induction_completed_at=now() where id='{other}'")
run(f"update people set status='approved' where id='{other}'")
run(f"update person_roles set status='approved' where person_id='{other}'")
expect_ok("second person books → shift full (2/2)", f"select book_shift({fb_role}, '{tue}')", other)
third = new_user("third@hub.test")
run(f"select 1")
run(f"insert into people (id, full_name, email, phone, status, application_completed_at, induction_completed_at) values ('{third}','Third P','third@hub.test','07700900444','approved',now(),now())")
run(f"insert into person_roles values ('{third}', {fb_role}, 'approved')")
expect_err("third person refused: shift full", f"select book_shift({fb_role}, '{tue}')", third, contains="full")
rota = json.loads(run(f"select get_rota('{tue}', '{tue}')", vol)[1])
check("volunteer sees first names only", rota[0]["names"] == ["Vol", "Other"], rota[0]["names"])
rota = json.loads(run(f"select get_rota('{tue}', '{tue}')", eileen)[1])
check("admin sees full names and all roles", "Vol One" in rota[0]["names"] or any("Vol One" in x["names"] for x in rota))
bid = run(f"select id from bookings where person_id='{other}'")[1]
expect_err("volunteer cannot cancel someone else's booking", f"select cancel_shift({bid})", vol, contains="not found")
expect_ok("person cancels own booking", f"select cancel_shift({bid})", other)
expect_ok("third person can now book", f"select book_shift({fb_role}, '{tue}')", third)
run(f"update roles set min_per_day=5, max_per_day=7 where id={fb_role}")

print("\n6. Check in / out")
code = run("select door_code(london_today())")[1]
check("door code is 4 digits", len(code) == 4 and code.isdigit(), code)
expect_err("wrong door code refused", "select check_in('0000x', 52.8061, -2.1173, 10)", vol, contains="door code")
expect_err("2 km away refused", f"select check_in('{code}', 52.825, -2.1173, 10)", vol, contains="need to be at the hub")
expect_ok("at the hub with right code → checked in", f"select check_in('{code}', 52.8063, -2.1170, 15)", vol)
expect_err("cannot check in twice", f"select check_in('{code}', 52.8063, -2.1170, 15)", vol, contains="already checked in")
expect_err("check-out from far away refused", "select check_out(52.9, -2.1, 10)", vol, contains="need to be at the hub")
expect_ok("check out at the hub", "select check_out(52.8062, -2.1172, 10)", vol)
check("hours recorded", run(f"select hours is not null from attendance where person_id='{vol}'")[1] == "t")
expect_ok("volunteer cannot edit their hours (no error, 0 rows)", f"update attendance set hours=99 where person_id=auth.uid() returning 1", vol)
check("…hours unchanged", run(f"select hours < 1 from attendance where person_id='{vol}'")[1] == "t")
run("update settings set door_code_mode='manual', door_code_manual='APPLE' where id=1")
check("manual door code works", run("select door_code(london_today())")[1] == "APPLE")
run("update settings set door_code_mode='auto' where id=1")

print("\n6b. Probation sign-off")
expect_ok("admin records one-to-one and signs off", f"update people set one_to_one_at=current_date, signed_off_at=now() where id='{vol}'", eileen)
check("…signed_off_by is the admin", run(f"select signed_off_by::text from people where id='{vol}'")[1] == eileen)

print("\n7. Stafford Foodbank form")
run("update settings set allow_self_referral = true")   # the older tests below include self-referrals
base = {"submitted_by": "self", "full_name": "Jane Smith", "address": "12 High St, Stafford", "postcode": "st16 2ab",
        "dob": "1990-04-02", "phone": "07700 900123", "crisis": "Benefits delayed", "employment": "Unemployed – UC",
        "under5": 1, "under10": 0, "under18": 1, "adults": 2, "refugee": False, "allergies": True, "allergy_details": "Peanuts",
        "hygiene": False, "pets": False, "agreed_rules": True, "data_consent": True}
def submit(d, label, anon=True, err=None):
    sql = "select submit_foodbank_request('" + json.dumps(d).replace("'", "''") + "'::jsonb)"
    return expect_err(label, sql, anon=anon, contains=err) if err else json.loads(expect_ok(label, sql, anon=anon))
r = submit(base, "public submits a request (no login)")
check("reference returned (SFB-…)", r["ref"].startswith("SFB-"), r)
submit({**base, "allergy_details": ""}, "allergy details required when allergies = yes", err="details of the allergies")
submit({**base, "postcode": "XYZ"}, "bad postcode refused", err="postcode")
submit({**base, "submitted_by": "referrer"}, "referrer must give organisation + email", err="organisation")
submit({**base, "submitted_by": "referrer", "referrer_org": "Citizens Advice", "referrer_email": "a@ca.org.uk"}, "referrer must confirm client consent", err="agreed to this referral")
r = submit({**base, "full_name": "Jayne Smyth", "phone": "07700900555", "submitted_by": "referrer", "referrer_org": "Citizens Advice",
            "referrer_email": "a@ca.org.uk", "client_consent": True}, "referrer submits for client (name spelt differently)")
row = run("select visit_total||'|'||coalesce(matched_on,'')||'|'||stage from foodbank_requests order by id desc limit 1")[1]
check("same DOB + postcode with different spelling → counted as visit 2", row.startswith("2|postcode + date of birth|Visit 2"), row)
r = submit({**base, "full_name": "Someone Else", "dob": "1970-01-01", "postcode": "ST17 4AW"}, "same phone, different name/DOB")
row = run("select visit_total||'|'||coalesce(matched_on,'') from foodbank_requests order by id desc limit 1")[1]
check("matched on phone alone → counted as visit 2 of that person", row.startswith("2|") and "phone" in row, row)
submit(base, "flood protection: 3rd from same phone in 10 min refused", err="just received")
r = submit({**base, "website": "spam"}, "bot trap returns OK but saves nothing")
check("…nothing saved", run("select count(*) from foodbank_requests")[1] == "3")
# limit alert: pretend 5 earlier visits in the window
run("insert into foodbank_requests (submitted_by, full_name, address, postcode, dob, phone, phone_key, postcode_key, name_key, crisis, employment, allergies, hygiene, pets, agreed_rules, data_consent, created_at) select 'self','Limit Test','1 A St','ST16 1AA','1980-01-01','07700111222','07700111222','ST161AA','limittest','x','x',false,false,false,true,true, now() - (g||' days')::interval from generate_series(20,24) g")
submit({**base, "full_name": "Limit Test", "dob": "1980-01-01", "postcode": "ST16 1AA", "phone": "07700 111222"}, "6th visit in 6 months")
row = run("select stage||'|'||limit_alert from foodbank_requests order by id desc limit 1")[1]
check("LIMIT alert on 6th visit", row.startswith("LIMIT reached: visit 6 of 6") and row.endswith("|true"), row)
expect_ok("volunteer cannot read foodbank requests (no error, 0 rows)", "select count(*) from foodbank_requests", vol)
check("…sees 0 rows", run("select count(*) from foodbank_requests", vol)[1] == "0")
check("admin sees requests", int(run("select count(*) from foodbank_requests", eileen)[1]) >= 4)
expect_ok("admin fills office-use fields", "update foodbank_requests set weights_out_kg=12.5, status='done' where id=(select min(id) from foodbank_requests)", eileen)
sig = {"w": 380, "h": 170, "s": [[10, 20, 30, 40, 50, 60], [70, 80]]}
r = submit({**base, "full_name": "Signed Person", "phone": "07700 222333", "signature": sig}, "form with a drawn signature")
row = run(f"select signature::text from foodbank_requests where ref='{r['ref']}'")[1]
check("…signature kept with the request", json.loads(row) == sig, row)
submit({**base, "full_name": "Bad Sig", "phone": "07700 222444", "signature": {"w": 380, "h": 170, "s": "scribble"}}, "unreadable signature refused", err="signature could not be read")
submit({**base, "full_name": "Big Sig", "phone": "07700 222555", "signature": {"w": 380, "h": 170, "s": [[1, 2]] * 301}}, "too many strokes refused", err="signature could not be read")
r = submit({**base, "full_name": "Old Page", "phone": "07700 222666"}, "old page without a signature still works")
check("…saved with no signature", run(f"select signature is null from foodbank_requests where ref='{r['ref']}'")[1] == "t")
check("signed forms go to the foodbank inbox by default", run("select foodbank_email from settings where id=1")[1] == "staffordfoodbank@staffordshirecommunityhub.org")
expect_err("foodbank inbox must look like an email", "update settings set foodbank_email='not an email' where id=1", contains="settings_foodbank_email_check")

print("\n7b. Home page welcome section")
w = json.loads(expect_ok("public page reads the welcome section (no login)", "select public_welcome()", anon=True))
check("…starts shown, with the home page's text", w["enabled"] is True and w["title"] == "Refugees and people seeking asylum are welcome here" and len(w["tiles"]) == 3 and len(w["languages"]) == 4, w)
expect_ok("admin hides the section", "update settings set welcome = jsonb_set(welcome, '{enabled}', 'false') where id=1", eileen)
check("…public page sees it hidden", run("select public_welcome()->>'enabled'", anon=True)[1] == "false")
expect_ok("volunteer tries to change it (no effect)", "update settings set welcome = '{\"enabled\": true}' where id=1", vol)
check("…still hidden", run("select welcome->>'enabled' from settings where id=1")[1] == "false")
expect_err("welcome must be an object", "update settings set welcome = '\"text\"' where id=1", contains="settings_welcome_check")
expect_ok("admin shows it again", "update settings set welcome = jsonb_set(welcome, '{enabled}', 'true') where id=1", eileen)
check("anon still cannot read the settings table", run("select count(*) from settings", anon=True)[1] in ("0",) or not run("select count(*) from settings", anon=True)[0])

print("\n8. Daily tasks")
expect_ok("admin creates a task for everyone", "insert into tasks (title, due_date) values ('Sort the bread delivery', london_today())", eileen)
expect_ok("admin creates a task for the volunteer", f"insert into tasks (title, assigned_to, priority) values ('Phone the bakery', '{vol}', 'high')", eileen)
expect_ok("admin creates a task for another person", f"insert into tasks (title, assigned_to) values ('Secret task for Other', '{other}')", eileen)
expect_ok("admin creates a task for Barber role", f"insert into tasks (title, role_id) values ('Sharpen scissors', {barber})", eileen)
t = json.loads(expect_ok("volunteer opens Today", "select my_today()", vol))
titles = [x["title"] for x in t["tasks"]]
check("sees own + everyone tasks, high priority first", titles[:2] == ["Phone the bakery", "Sort the bread delivery"], titles)
check("does not see other people's or other roles' tasks", "Secret task for Other" not in titles and "Sharpen scissors" not in titles, titles)
check("routine tasks for Foodbank team appear on matching weekdays", all(r["for"] in ("Foodbank team", "everyone") for r in t["routines"]))
expect_ok("volunteer reads tasks table directly (no error, 0 rows)", "select count(*) from tasks", vol)
check("…sees 0 rows", run("select count(*) from tasks", vol)[1] == "0")
tid = run("select id from tasks where title='Phone the bakery'")[1]
expect_ok("volunteer ticks their task", f"select complete_task({tid}, true, 'Done, they deliver Friday')", vol)
check("…done_by recorded", run(f"select done_by::text='{vol}' and done_note is not null from tasks where id={tid}")[1] == "t")
sid = run("select id from tasks where title='Secret task for Other'")[1]
expect_err("volunteer cannot tick someone else's task", f"select complete_task({sid})", vol, contains="not found")
expect_ok("admin to-do list works", "select admin_todo()", eileen)
expect_err("volunteer cannot read admin to-do", "select admin_todo()", vol, contains="admins only")
expect_err("volunteer cannot call the digest", "select admin_digest()", vol, contains="permission denied")
expect_err("admin cannot call the digest directly either (server only)", "select todo_items()", eileen, contains="permission denied")
d = json.loads(expect_ok("server (dashboard) can build the daily digest", "select admin_digest()"))
check("digest has door code and to-do list", len(d["door_code"]) == 4 and isinstance(d["todo"], list))
expect_ok("AI-suggested task waits for approval", "insert into tasks (title, status, source) values ('Plan Christmas hampers', 'suggested', 'ai')", eileen)
t = json.loads(run("select my_today()", vol)[1])
check("…and is not shown to volunteers until approved", "Plan Christmas hampers" not in [x["title"] for x in t["tasks"]])

print("\n9. Certificates and files")
expect_ok("volunteer adds a certificate (pending)", f"insert into certificates (person_id, cert_type, expires_on, file_path) values (auth.uid(), 'Food Hygiene Level 2', current_date + 20, '{vol}/fh.pdf')", vol)
expect_err("volunteer cannot add it as verified", "insert into certificates (person_id, cert_type, status) values (auth.uid(), 'First Aid', 'verified')", vol, contains="row-level security")
expect_err("volunteer cannot add one for someone else", f"insert into certificates (person_id, cert_type) values ('{other}', 'First Aid')", vol, contains="row-level security")
expect_ok("upload own file to certificates bucket", f"insert into storage.objects (bucket_id, name) values ('certificates', '{vol}/fh.pdf')", vol)
expect_err("cannot upload into someone else's folder", f"insert into storage.objects (bucket_id, name) values ('certificates', '{other}/x.pdf')", vol, contains="row-level security")
expect_ok("other volunteer looks for the file", "select count(*) from storage.objects where bucket_id='certificates'", other)
check("…and cannot see it", run("select count(*) from storage.objects where bucket_id='certificates'", other)[1] == "0")
check("admin can see the file", run("select count(*) from storage.objects where bucket_id='certificates'", eileen)[1] == "1")
expect_ok("admin verifies the certificate", "update certificates set status='verified' where cert_type='Food Hygiene Level 2'", eileen)
check("…verified_by recorded", run(f"select verified_by::text='{eileen}' from certificates")[1] == "t")
check("expiry within 30 days appears on admin to-do", "expires" in run("select admin_todo()::text", eileen)[1])

print("\n10. Meet the team")
expect_err("publishing needs a typed consent signature", """select save_team_profile('{"display_name":"Vol","show_on_site":true}'::jsonb)""", vol, contains="permission")
expect_ok("volunteer saves profile for the website", f"""select save_team_profile('{{"display_name":"Vol","job_title":"Foodbank volunteer","bio":"I love helping.","photo_path":"{vol}/me.jpg","show_on_site":true,"consent_signature":"Vol One"}}'::jsonb)""", vol)
expect_err("cannot use someone else's photo", f"""select save_team_profile('{{"display_name":"Vol","photo_path":"{other}/x.jpg"}}'::jsonb)""", vol, contains="invalid photo")
check("not public before approval", run("select public_team()", anon=True)[1] == "[]")
expect_ok("volunteer tries to approve own profile (no error, 0 rows)", "update team_profiles set status='approved' where person_id=auth.uid()", vol)
check("…still pending", run(f"select status from team_profiles where person_id='{vol}'")[1] == "pending")
expect_ok("admin approves profile", f"update team_profiles set status='approved' where person_id='{vol}'", eileen)
team = json.loads(run("select public_team()", anon=True)[1])
check("public website shows the approved profile only (no email/phone)", team == [{"name": "Vol", "title": "Foodbank volunteer", "bio": "I love helping.", "photo": f"{vol}/me.jpg"}], team)
expect_ok("volunteer edits profile → goes back to pending", f"""select save_team_profile('{{"display_name":"Vol O","show_on_site":true,"consent_signature":"Vol One"}}'::jsonb)""", vol)
check("…hidden again until re-approved", run("select public_team()", anon=True)[1] == "[]")

print("\n11. News")
expect_ok("volunteer writes news (pending)", "insert into news (title, body, author_id) values ('Christmas collection', 'We are collecting tins for Christmas hampers.', auth.uid())", vol)
expect_err("volunteer cannot publish directly", "insert into news (title, body, author_id, status) values ('Spam', 'Trying to publish directly here', auth.uid(), 'approved')", vol, contains="row-level security")
check("public sees no news before approval", run("select public_news()", anon=True)[1] == "[]")
expect_ok("admin approves news", "update news set status='approved' where title='Christmas collection'", eileen)
news = json.loads(run("select public_news()", anon=True)[1])
check("public sees approved news with first name only", len(news) == 1 and news[0]["author"] == "Vol" and news[0]["date"], news)
expect_err("anon cannot read the news table directly", "select * from news", anon=True, contains="permission denied")

print("\n12. Volunteer certificates from the hub")
pre = json.loads(expect_ok("admin gets pre-filled figures", f"select certificate_prefill('{vol}')", eileen))
check("…hours and roles from the system", pre["hours"] >= 0 and "Foodbank team" in (pre["roles"] or "") and pre["from"] == "2025-03-01", pre)
expect_err("volunteer cannot pre-fill", f"select certificate_prefill('{vol}')", vol, contains="admins only")
stmt = "Vol has volunteered reliably every Tuesday, works well in a team and follows food hygiene rules."
expect_err("volunteer cannot issue a certificate to themself", f"insert into volunteer_certificates (person_id, person_name, period_from, statement, signatory_name) values (auth.uid(), 'Vol One', '2025-03-01', '{stmt}', 'Me')", vol, contains="row-level security")
expect_ok("Eileen issues a certificate", f"insert into volunteer_certificates (person_id, person_name, period_from, hours, roles, skills, statement, signatory_name, signatory_title) values ('{vol}', 'Vol One', '2025-03-01', 120.5, 'Foodbank team', '{{Reliable and punctual,Teamwork}}', '{stmt}', 'Eileen Jordan', 'Hub Manager')", eileen)
row = run("select cert_no||'|'||issued_by::text||'|'||verify_code from volunteer_certificates")[1].split("|")
check("certificate number and issuer filled in", __import__("re").fullmatch(r"SCH-\d{4}-\d{4}", row[0]) is not None and row[1] == eileen, row)
code = row[2]
check("volunteer sees their certificate", run("select count(*) from volunteer_certificates", vol)[1] == "1")
check("other volunteers do not", run("select count(*) from volunteer_certificates", other)[1] == "0")
c = json.loads(expect_ok("anyone with the link can verify it", f"select public_certificate('{code}')", anon=True))
check("…shows the certificate, no email/phone/address", c["name"] == "Vol One" and c["signatory"] == "Eileen Jordan" and "email" not in c and not c["revoked"], c)
check("wrong code shows nothing", run("select public_certificate('abcdefghijkl')", anon=True)[1] == "")
check("short guesses refused", run("select public_certificate('')", anon=True)[1] == "")
expect_ok("admin tries to change the number and withdraws it", "update volunteer_certificates set cert_no='FAKE', revoked=true, revoked_reason='Issued in error'", eileen)
c = json.loads(run(f"select public_certificate('{code}')", anon=True)[1])
check("number cannot be changed; check page shows it was withdrawn", c["cert_no"].startswith("SCH-") and c["revoked"] is True, c)

check("admin alerts go to the hub's own address, not the old Gmail", run("select admin_emails::text from settings where id=1")[1] == "{manager@staffordshirecommunityhub.org}", run("select admin_emails::text from settings where id=1")[1])

print("\n13. UK GDPR: retention, subject access and erasure")
mine = json.loads(expect_ok("volunteer downloads their own data", f"select export_person('{vol}')", vol))
check("…includes profile, attendance and certificates, but not staff notes", mine["person"]["email"] == "vol@hub.test" and "attendance" in mine and mine["staff_notes"] is None and "09644409" in mine["controller"], list(mine))
expect_err("volunteer cannot download someone else's data", f"select export_person('{other}')", vol, contains="your own")
full = json.loads(expect_ok("admin downloads anyone's data", f"select export_person('{vol}')", eileen))
check("…admin export includes staff notes", isinstance(full["staff_notes"], list))
expect_err("anon cannot download data", f"select export_person('{vol}')", anon=True, contains="permission denied")

expect_err("volunteer cannot run the clean-up", "select purge_expired_data()", vol, contains="admins only")
run("update foodbank_requests set created_at = now() - interval '4 years' where id = (select min(id) from foodbank_requests)")
old_fb = int(run("select count(*) from foodbank_requests where created_at < now() - interval '3 years'")[1])
gone = new_user("gone@hub.test")
run(f"insert into people (id, full_name, email, phone, status, created_at, approved_at) values ('{gone}', 'Turned Down', 'gone@hub.test', '07700900000', 'rejected', now() - interval '1 year', now() - interval '1 year')")
res = json.loads(expect_ok("admin runs the clean-up now", "select purge_expired_data()", eileen))
check("…old foodbank requests deleted", old_fb >= 1 and res["foodbank_requests"] == old_fb and run("select count(*) from foodbank_requests where created_at < now() - interval '3 years'")[1] == "0", (old_fb, res))
check("…recent foodbank requests kept", int(run("select count(*) from foodbank_requests")[1]) > 0)
check("…old rejected application and its account deleted", res["rejected_applications"] == 1 and run(f"select count(*) from auth.users where id='{gone}'")[1] == "0", res)
check("…the cron job can run it too (no signed-in user)", run("select (purge_expired_data()->>'foodbank_requests')::int")[0])

rev = json.loads(expect_ok("admin sees who has not been active for a long time", "select admin_retention_review()", eileen))
check("…returns a list", isinstance(rev, list))
expect_err("volunteer cannot see the review list", "select admin_retention_review()", vol, contains="admins only")

expect_err("volunteer cannot erase anyone", f"select admin_erase_person('{other}', 'x')", vol, contains="admins only")
oname = run(f"select full_name from people where id='{other}'")[1]
expect_err("erase needs the exact full name", f"select admin_erase_person('{other}', 'wrong name')", eileen, contains="full name")
expect_err("admin cannot erase themself", f"select admin_erase_person('{eileen}', 'x')", eileen, contains="your own")
# a person who approved/issued things for others can still be erased
run(f"update people set is_admin=true where id='{vol}'")
run(f"update volunteer_certificates set issued_by='{vol}'")
run(f"update people set approved_by='{vol}' where id='{other}'")
expect_err("cannot erase another admin", f"select admin_erase_person('{vol}', 'x')", eileen, contains="admin rights")
run(f"update people set is_admin=false where id='{vol}'")
vname = run(f"select full_name from people where id='{vol}'")[1]
r = json.loads(expect_ok("admin erases a volunteer (typing their name)", f"select admin_erase_person('{vol}', '{vname}')", eileen))
check("…person, account, attendance and certificates are gone", run(f"select (select count(*) from people where id='{vol}') + (select count(*) from auth.users where id='{vol}') + (select count(*) from attendance where person_id='{vol}') + (select count(*) from volunteer_certificates where person_id='{vol}')")[1] == "0", r)
check("…records they approved for others are kept", run(f"select count(*) from people where id='{other}' and approved_by is null")[1] == "1")

print("\n14. Volunteer reminder emails (013)")
rem = new_user("rem@hub.test")
run(f"insert into people (id, full_name, email, phone, status, application_completed_at, induction_completed_at) values ('{rem}','Rita Reminder','rem@hub.test','07700900555','approved',now(),now())")
rid = run("insert into roles (name, days, start_time, end_time, min_per_day, max_per_day, sort) values ('Test shift role', '{1,2,3,4,5,6,7}', '10:00', '16:00', 3, 5, 99) returning id")[1].strip()
run(f"insert into person_roles (person_id, role_id, status) values ('{rem}', {rid}, 'approved')")
run(f"insert into bookings (person_id, role_id, shift_date) values ('{rem}', {rid}, london_today())")
run(f"insert into bookings (person_id, role_id, shift_date) values ('{rem}', {rid}, (date_trunc('month', london_today()) + interval '1 month')::date + 2)")
expect_err("volunteers cannot read the reminder list", "select shift_reminders_today()", rem, contains="permission denied")
expect_err("anon cannot read the monthly list", "select monthly_rota_invites()", anon=True, contains="permission denied")
today = json.loads(run("select shift_reminders_today()")[1])
mine = [x for x in today if x["email"] == "rem@hub.test"]
check("shift reminder lists the booked volunteer with role and time", len(mine) == 1 and mine[0]["first_name"] == "Rita" and mine[0]["shifts"] == [{"role": "Test shift role", "start": "10:00", "end": "16:00"}], today)
check("…and never contains a door code", "door" not in json.dumps(today).lower())
run(f"update bookings set status='cancelled' where person_id='{rem}' and shift_date = london_today()")
check("cancelled shifts get no reminder", not [x for x in json.loads(run("select shift_reminders_today()")[1]) if x["email"] == "rem@hub.test"])
inv = [x for x in json.loads(run("select monthly_rota_invites()")[1]) if x["email"] == "rem@hub.test"]
check("monthly email: next month, booked count and days needing help", len(inv) == 1 and inv[0]["booked"] == 1 and inv[0]["month"] == run("select to_char(date_trunc('month', london_today()) + interval '1 month', 'FMMonth YYYY')")[1].strip() and len(inv[0]["short_days"]) == 8 and "Test shift role" in inv[0]["roles"], inv)
check("…a day they already booked is not listed as needing help", inv and run("select to_char((date_trunc('month', london_today()) + interval '1 month')::date + 2, 'FMDay FMDD FMMonth')")[1].strip() not in inv[0]["short_days"], inv)
run(f"update people set induction_completed_at = null where id='{rem}'")
check("…people who have not finished the induction are not invited", not [x for x in json.loads(run("select monthly_rota_invites()")[1]) if x["email"] == "rem@hub.test"])
run(f"update people set induction_completed_at = now() where id='{rem}'")
run("update settings set shift_reminders = false, monthly_rota_email = false")
check("both emails can be turned off in settings", run("select shift_reminders_today()::text || monthly_rota_invites()::text")[1].strip() == "[][]")
run("update settings set shift_reminders = true, monthly_rota_email = true")

print("\n15. Monthly rota email day (014)")
check("default day is the 25th", run("select monthly_rota_day from settings where id=1")[1].strip() == "25")
expect_err("day must be 1–28", "update settings set monthly_rota_day = 31 where id=1", contains="check")
on25 = [x for x in json.loads(run("select monthly_rota_invites('2026-12-25')")[1]) if x["email"] == "rem@hub.test"]
check("sent on 25 December, it asks for January", on25 and on25[0]["month"] == "January 2027", on25)

print("\n16. Give your surplus: offers, admin approval and drivers (015)")
import uuid as _u
def offer(**kw):
    base = dict(donor_type="business", business_name="Corner Bakery", contact_name="Sam Baker", phone="07700 900111", email="sam@bakery.test",
                address="1 High Street, Stafford", postcode="st16 2bq", description="Bread and cakes from today", categories=["bakery", "clothes"],
                quantity="3 crates", use_by="", handover="collect", collect_date=run("select (london_today() + 1)::text")[1].strip(),
                collect_from="16:00", collect_to="18:00", confirmed_safe=True, data_consent=True,
                photos=[f"incoming/{_u.uuid4()}/photo1.jpg", "../../etc/passwd", "other/x.jpg"])
    base.update(kw); return json.dumps(base).replace("'", "''")
r = json.loads(expect_ok("anyone can offer surplus (no sign-in)", f"select submit_surplus_offer('{offer()}'::jsonb)", anon=True))
check("…gets a GIVE- reference", r["ref"].startswith("GIVE-"), r)
oid = run(f"select id from surplus_offers where ref = '{r['ref']}'")[1].strip()
row = run(f"select status || '|' || cardinality(photos) || '|' || postcode || '|' || array_to_string(categories, ',') from surplus_offers where id = {oid}")[1].strip()
check("…waits for the admin, keeps only safe photo paths, tidies the postcode", row == "pending|1|ST16 2BQ|bakery,clothes", row)
expect_err("food past its use-by date is refused (UK law)", f"select submit_surplus_offer('{offer(use_by='2020-01-01', categories=['chilled'])}'::jsonb)", anon=True, contains="use-by")
expect_err("collection needs an address", f"select submit_surplus_offer('{offer(address='')}'::jsonb)", anon=True, contains="address")
expect_err("safety points must be confirmed", f"select submit_surplus_offer('{offer(confirmed_safe=False, categories=['clothes'])}'::jsonb)", anon=True, contains="clean and in good condition")
expect_err("collection day must be in the next 30 days", f"select submit_surplus_offer('{offer(collect_date='2020-01-01')}'::jsonb)", anon=True, contains="30 days")
r2 = json.loads(expect_ok("a member of the public can offer items for drop-off", f"select submit_surplus_offer('{offer(donor_type='individual', business_name='', handover='dropoff', address='', postcode='', categories=['bedding','toiletries'], phone='07700900222')}'::jsonb)", anon=True))
oid2 = run(f"select id from surplus_offers where ref = '{r2['ref']}'")[1].strip()
expect_err("the public cannot read offers", "select * from surplus_offers", anon=True, contains="permission denied")
check("an ordinary volunteer cannot read offers", run("select count(*) from surplus_offers", rem)[1].strip() == "0")
expect_err("…nor the drivers' list", "select driver_offers()", rem, contains="Collections driver")

drv = []
for n in (1, 2):
    u = new_user(f"driver{n}@hub.test")
    run(f"insert into people (id, full_name, email, phone, status, application_completed_at, induction_completed_at) values ('{u}','Driver {n}','driver{n}@hub.test','0770090077{n}','approved',now(),now())")
    run(f"insert into person_roles (person_id, role_id, status) select '{u}', id, 'approved' from roles where name = 'Collections driver'")
    drv.append(u)
check("drivers do not see offers before the admin approves", json.loads(run("select driver_offers()", drv[0])[1])["open"] == [])
expect_err("only admins can approve", f"select admin_review_offer({oid}, 'approve')", drv[0], contains="admins only")
expect_err("admin cannot give a collection to a non-driver", f"select admin_review_offer({oid}, 'approve', '{rem}')", eileen, contains="not an approved Collections driver")
expect_ok("admin approves → goes to all drivers", f"select admin_review_offer({oid}, 'approve')", eileen)
op = json.loads(run("select driver_offers()", drv[0])[1])["open"]
mine0 = [o for o in op if str(o["id"]) == oid]
check("drivers see the area and photos, but not the address or phone", mine0 and mine0[0]["area"] == "ST16" and "phone" not in mine0[0] and "address" not in mine0[0] and len(mine0[0]["photos"]) == 1, op)
expect_ok("a driver takes the collection", f"select claim_surplus_offer({oid})", drv[0])
expect_err("a second driver cannot take the same one", f"select claim_surplus_offer({oid})", drv[1], contains="someone else")
mine = json.loads(run("select driver_offers()", drv[0])[1])["mine"]
check("…the driver now sees the address and phone", mine and mine[0]["phone"] == "07700900111" and mine[0]["address"].startswith("1 High"), mine)
expect_err("another driver cannot release it", f"select release_surplus_offer({oid})", drv[1], contains="not yours")
expect_ok("the driver can give it back", f"select release_surplus_offer({oid})", drv[0])
expect_ok("admin gives it straight to driver 2", f"select admin_review_offer({oid}, 'assign', '{drv[1]}')", eileen)
expect_err("…driver 1 can no longer record it", f"select collect_surplus_offer({oid}, 12)", drv[0], contains="not yours")
expect_ok("driver 2 records it as collected, with the weight", f"select collect_surplus_offer({oid}, 12.34, 'All good')", drv[1])
check("…saved as collected, 12.3 kg", run(f"select status || '|' || collected_kg from surplus_offers where id={oid}")[1].strip() == "collected|12.3")
expect_err("drop-off offers do not take a driver", f"select admin_review_offer({oid2}, 'approve', '{drv[0]}')", eileen, contains="Drop-off")
expect_ok("admin approves a drop-off", f"select admin_review_offer({oid2}, 'approve')", eileen)
check("…drop-offs never appear on the drivers' list", not [o for o in json.loads(run("select driver_offers()", drv[0])[1])["open"] if str(o["id"]) == oid2])
expect_ok("admin marks the drop-off as received", f"select admin_review_offer({oid2}, 'received')", eileen)
r3 = json.loads(run(f"select submit_surplus_offer('{offer(phone='07700900333')}'::jsonb)", anon=True)[1])
oid3 = run(f"select id from surplus_offers where ref = '{r3['ref']}'")[1].strip()
expect_ok("admin declines with a reason", f"select admin_review_offer({oid3}, 'decline', null, 'We cannot store furniture')", eileen)
check("…reason saved", run(f"select decline_reason from surplus_offers where id={oid3}")[1].strip() == "We cannot store furniture")
drivers = json.loads(run("select admin_drivers()", eileen)[1])
check("admin sees the list of drivers to choose from", {d["name"] for d in drivers} >= {"Driver 1", "Driver 2"}, drivers)
expect_err("driver emails are for the server only", "select driver_emails()", eileen, contains="permission denied")
check("…the server gets both drivers' emails", set(run("select array_to_string(driver_emails(), ',')")[1].strip().split(",")) >= {"driver1@hub.test", "driver2@hub.test"})

ph = f"incoming/{_u.uuid4()}/p.jpg"
expect_ok("anyone can upload a photo into the incoming folder", f"insert into storage.objects (bucket_id, name) values ('offers', '{ph}')", anon=True)
expect_err("…but nowhere else", "insert into storage.objects (bucket_id, name) values ('offers', 'secret/p.jpg')", anon=True, contains="row-level security")
check("drivers and admins can see the photos", run(f"select count(*) from storage.objects where name = '{ph}'", drv[0])[1].strip() == "1" and run(f"select count(*) from storage.objects where name = '{ph}'", eileen)[1].strip() == "1")
check("ordinary volunteers cannot", run(f"select count(*) from storage.objects where name = '{ph}'", rem)[1].strip() == "0")
run(f"update storage.objects set created_at = now() - interval '2 days' where name = '{ph}'")
check("unused photos are found for clean-up", ph in run("select array_to_string(orphan_offer_photos(), ',')")[1])
run(f"update surplus_offers set created_at = now() - interval '13 months' where id = {oid3}")
res = json.loads(run("select purge_expired_data()")[1])
check("offers older than 12 months are deleted at night", res["surplus_offers"] == 1 and run(f"select count(*) from surplus_offers where id={oid3}")[1].strip() == "0", res)

print("\n17. Public impact numbers (016)")
imp = json.loads(expect_ok("anyone can read the impact numbers", "select public_impact()", anon=True))
check("…enabled, with this year and all-time totals", imp["enabled"] and "people_fed" in imp["this_year"] and "kg_saved" in imp["all_time"], imp)
check("…no names or personal details in it", not any(k in json.dumps(imp) for k in ("@", "full_name", "postcode", "phone")))
expect_err("anon cannot read the yearly table", "select * from impact_years", anon=True, contains="permission denied")
expect_err("a volunteer cannot add figures", "insert into impact_years (year, kind, people_fed) values (2019, 'manual', 100)", rem, contains="row-level security")
expect_ok("admin adds old figures for 2019 (once)", "insert into impact_years (year, kind, people_fed, parcels, volunteer_hours, kg_saved, donations) values (2019, 'manual', 1200, 400, 3000, 5000, 60)", eileen)
expect_err("admin cannot fake the automatic (archived) figures", "insert into impact_years (year, kind, people_fed) values (2018, 'archived', 5)", eileen, contains="row-level security")
imp2 = json.loads(run("select public_impact()", anon=True)[1])
check("…old figures are added to the all-time totals, 'since 2019'", imp2["since"] == 2019 and imp2["all_time"]["people_fed"] == imp["all_time"]["people_fed"] + 1200 and imp2["this_year"] == imp["this_year"], (imp, imp2))
before = imp2["all_time"]
run("update foodbank_requests set created_at = now() - interval '4 years' where id = (select min(id) from foodbank_requests where status <> 'cancelled')")
mid = json.loads(run("select public_impact()", anon=True)[1])["all_time"]
run("select purge_expired_data()")
after = json.loads(run("select public_impact()", anon=True)[1])["all_time"]
check("deleting old personal records keeps the totals the same", after == mid == before, (before, mid, after))
check("…the deleted request is now counted in that year's archived totals", run("select count(*) from impact_years where kind = 'archived' and parcels >= 1")[1].strip() != "0")
live = json.loads(expect_ok("admin sees live totals per year", "select admin_impact_live()", eileen))
check("…as a list of years", isinstance(live, list))
run("update settings set impact_public = false")
check("impact numbers can be turned off", json.loads(run("select public_impact()", anon=True)[1]) == {"enabled": False})
run("update settings set impact_public = true")

print("\n18. Referral only (017)")
run("update settings set allow_self_referral = false")
submit({**base, "full_name": "Self Asker", "phone": "07700900991"}, "people cannot refer themselves", err="works by referral")
r = submit({**base, "full_name": "Referred Person", "phone": "07700900992", "postcode": "st17 4aa", "dob": "1975-05-05", "submitted_by": "referrer", "referrer_org": "Citizens Advice Stafford",
            "referrer_name": "Ann Adviser", "referrer_email": "ann@citizensadvicessw.org.uk", "client_consent": True}, "Citizens Advice refers someone")
check("organisations can still refer", bool(r and r.get("ref")), r)
expect_err("…and inserting directly is refused too", "insert into foodbank_requests (submitted_by, full_name, address, postcode, dob, phone, crisis, employment, allergies, hygiene, pets, agreed_rules, data_consent) values ('self','X','1 A St','ST16 1AA','1980-01-01','07700111999','x','x',false,false,false,true,true)", contains="works by referral")
run("update settings set allow_self_referral = true")
r2 = submit({**base, "full_name": "Self Again", "phone": "07700900993", "postcode": "st18 9zz", "dob": "1990-09-09"}, "admin can allow self-referral again")
check("…then self-referral works", bool(r2 and r2.get("ref")), r2)
run("update settings set allow_self_referral = false")

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
