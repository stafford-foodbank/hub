# دليل التشغيل خطوة بخطوة – نظام Staffordshire Community Hub

النظام كله مجاني: الصفحات على **GitHub Pages**، وقاعدة البيانات على **Supabase** (الخطة المجانية).
اعمل المراحل بالترتيب، ولا تنتقل لمرحلة قبل أن تنجح التي قبلها.

> **مهم:** النظام القديم (Google Sheets) يبقى يعمل كما هو حتى ننتهي من تجربة الجديد. لا تحذف شيئاً.

---

## المرحلة 1 – إنشاء مشروع Supabase (10 دقائق)
1. افتح **supabase.com** واضغط **Start your project**، وسجّل الدخول بحساب GitHub.
2. اضغط **New project**:
   - **Name:** `staffordshire-hub`
   - **Database Password:** اضغط Generate، **واحفظها في مكان آمن** (مدير كلمات السر).
   - **Region:** اختر **London (eu-west-2)** حتى تبقى البيانات في بريطانيا.
   - **Plan:** Free.
3. انتظر دقيقتين حتى يجهز المشروع.
4. من **Account → Security** فعّل **التحقق بخطوتين (2FA)**.

## المرحلة 2 – بناء قاعدة البيانات (5 دقائق)
1. من القائمة اليسرى افتح **SQL Editor** ← **New query**.
2. افتح ملف `supabase/migrations/001_schema.sql` في VS Code، انسخه كله، الصقه، واضغط **Run**. يجب أن تظهر `Success`.
3. كرّر نفس الشيء بالترتيب مع: `002_security.sql` ← `003_functions.sql` ← `004_seed.sql` ← `005_induction_content.sql` ← `006_tasks_team_news_certificates.sql` ← `007_volunteer_certificates.sql` ← `008_professional_emails.sql` ← `009_signed_copies.sql` ← `010_drawn_signatures.sql` ← `011_welcome_section.sql`.
   (الملف 006 يضيف: مهام اليوم، وشهادات التدريب، وصفحة الفريق، والأخبار، والتوقيعات، ومجلدات الملفات في **Storage**. والملف 007 يضيف شهادات التطوّع التي تصدرها إيلين.)
   (008 يجعل التنبيهات تذهب إلى manager@، و009 يضيف توقيع استمارة بنك الطعام وإيميل بنك الطعام، و010 يضيف التوقيع بالإصبع في الـVolunteer Agreement وفي كل قسم من الـInduction، و011 يجعل قسم "New to Stafford?" في الصفحة الرئيسية يُظهَر أو يُخفى أو يُعدَّل من Admin → Settings.)
   **إذا كانت قاعدة البيانات موجودة من قبل:** لا تعد الملفات القديمة. شغّل فقط ملف `database-update.sql` الذي يضيف ما ينقص ويترك الموجود كما هو، وفي آخره جدول يقول لك إن كان كل شيء OK.

   **قبل تشغيله:** من Supabase ← Integrations ← Cron فعّل Cron، حتى يحذف النظام البيانات القديمة تلقائياً كل ليلة (مطلوب في قانون حماية البيانات البريطاني). إذا نسيت، سيخبرك الجدول في الآخر، فعّله وشغّل الملف مرة ثانية.
4. افتح **Table Editor**: ستجد الجداول (people, roles, bookings, foodbank_requests…). وبجانب كل جدول يجب أن ترى أن **RLS enabled**.

## المرحلة 3 – إعدادات تسجيل الدخول (5 دقائق)
1. **Authentication → Sign In / Providers → Email**: تأكد أن Email مفعّل وأن **Confirm email** مفعّل.
2. **Authentication → URL Configuration**:
   - **Site URL:** `https://stafford-foodbank.github.io/hub/`
   - **Redirect URLs:** أضف `https://stafford-foodbank.github.io/hub/volunteer/`
   (عندما نربط الدومين `staffordshirecommunityhub.org` نغيّر هذه الروابط.)

## المرحلة 4 – ربط الموقع بقاعدة البيانات (3 دقائق)
1. **Project Settings → API**: انسخ **Project URL** و **anon public key**.
2. في VS Code افتح `docs/assets/js/config.js` وضعهما مكان `YOUR-PROJECT-ID` و `YOUR-ANON-PUBLIC-KEY`.
3. غيّر `SITE_URL` إلى `https://stafford-foodbank.github.io/hub`.
4. ⚠️ **لا تضع أبداً مفتاح `service_role`** في أي ملف على GitHub. المفتاح `anon` آمن لأن RLS يحمي البيانات.

## المرحلة 5 – رفع الكود على GitHub من VS Code (15 دقيقة)
1. ثبّت **Git** من git-scm.com إن لم يكن مثبتاً.
2. على GitHub داخل منظمة **stafford-foodbank** أنشئ مستودعاً جديداً اسمه **`hub`** (Public، بدون README).
3. في VS Code: **File → Open Folder** وافتح مجلد المشروع (المجلد الذي فيه `docs` و `supabase`).
4. افتح **Source Control** (أيقونة الفروع على اليسار) ← **Initialize Repository**.
5. اكتب رسالة مثل `First version` واضغط **Commit** ثم **Publish Branch**، واختر المستودع `stafford-foodbank/hub`.
6. على GitHub: **Settings → Pages** ← Source: **Deploy from a branch** ← Branch: **main** ← Folder: **/docs** ← **Save**.
7. بعد دقيقتين يعمل الموقع على: `https://stafford-foodbank.github.io/hub/`

**بعد كل تعديل لاحقاً:** Source Control ← اكتب ماذا غيّرت ← **Commit** ← **Sync/Push**. كل نسخة محفوظة ويمكنك الرجوع إليها.

## المرحلة 6 – أول أدمن (إيلين) (5 دقائق)
1. إيلين تفتح `…/hub/volunteer/` وتضغط **Join**، وتسجّل بإيميلها، ثم تفتح إيميل التأكيد وتضغط الرابط.
2. في Supabase ← **SQL Editor** شغّل (بعد وضع إيميلها):
   ```sql
   update public.people set status = 'approved', is_admin = true, person_type = 'staff' where email = 'her-email@example.com';
   update public.person_roles set status = 'approved' where person_id = (select id from public.people where email = 'her-email@example.com');
   ```
3. إيلين تفتح `…/hub/admin/` وتسجّل الدخول. من **People** تستطيع أن تجعل أي شخص آخر أدمن (أنت مثلاً).

## المرحلة 7 – الإعدادات الحقيقية (20 دقيقة، داخل لوحة الأدمن)
1. **Settings → Hub settings:** قف داخل الـHub واضغط **Use my current location** ثم **Save**.
2. **Settings → Roles:** راجع أيام وساعات وأعداد كل دور.
3. **Settings → Induction:** استبدل النصوص التجريبية بالـinduction الحقيقي (أرسله لي وأجهّزه لك).
4. **Admin emails:** ضع إيميلات من يجب أن يصلهم التنبيه.

## المرحلة 8 – إيميلات التنبيه (اختياري، 30 دقيقة)
تحتاج حساباً مجانياً في **resend.com**:
1. في Resend أضف الدومين `staffordshirecommunityhub.org` وأضف سجلات DNS التي يعطيك إياها في **Squarespace → Domains → DNS**. انتظر حتى يصبح **Verified**.
2. أنشئ **API Key**.
3. في Supabase ← **Edge Functions → Deploy a new function → Via Editor**، سمّها `notify`، والصق محتوى `supabase/functions/notify/index.ts`، ثم **Deploy**.
4. **Edge Functions → Secrets** أضف:
   - `RESEND_API_KEY` = المفتاح من Resend
   - `FROM_EMAIL` = `Staffordshire Community Hub <info@staffordshirecommunityhub.org>` (عنوان حقيقي، فإذا ردّ أحد على الإيميل تصل رسالته إلى الفريق)
   - `WEBHOOK_SECRET` = نص عشوائي طويل
5. **Database → Webhooks → Create a new hook** (ثلاث مرات):
   - جدول `people` – أحداث **Insert** و **Update** (تنبيه متطوع جديد، وإيميل الموافقة ومعه **ملف الترحيب PDF** للمتطوع، و**سجل الـInduction الموقّع PDF** للأدمن عندما ينهيه المتطوع)
   - جدول `foodbank_requests` – حدث **Insert** (**نسخة موقّعة PDF** من استمارة بنك الطعام، بشكل الورقة، إلى إيميل بنك الطعام)
   - جدول `volunteer_certificates` – حدث **Insert** (**الشهادة PDF** تُرسل للمتطوع مع رابط التحقق)
   - Type: **Supabase Edge Functions** ← `notify` ← أضف Header: `x-webhook-secret` = نفس النص العشوائي.
   - إيميل بنك الطعام يُضبط من لوحة الأدمن: **Settings → Foodbank inbox** (افتراضياً staffordfoodbank@staffordshirecommunityhub.org).
   - للحماية: الاستمارات وسجلات الـInduction فيها بيانات شخصية وصحية، فلا تُرسل كـPDF إلا لعناوين على دومين الهب (`@staffordshirecommunityhub.org`). أي عنوان آخر (مثل Gmail) يصله تنبيه قصير فقط.
   - جدول `surplus_offers` – أحداث **Insert** و **Update** (عروض «Give your surplus»: تنبيه للأدمن، وإيميلات للمتبرّع في كل خطوة، وتنبيه للسائقين – بدون العنوان أو الهاتف).
6. **إيميل الصباح للمسؤولين:** انشر دالة ثانية بنفس الطريقة اسمها `daily-digest` من `supabase/functions/daily-digest/index.ts`.
   نفس الدالة ترسل أيضاً للمتطوعين: **تذكيراً صباح يوم الشفت** (بدون كود الباب)، و**قبل بداية كل شهر** (يوم 25 افتراضياً، ويُغيَّر من Settings) إيميلاً «احجز أيامك للشهر القادم» مع الأيام التي تحتاج مساعدة. يمكن إيقاف أيٍّ منهما من **Admin → Settings**.
   ثم **Integrations → Cron → Create job**: الاسم `morning-email`، الجدول `0 7 * * *` (كل يوم 7 صباحاً)، النوع **Supabase Edge Function** ← `daily-digest`، Method **POST**، وأضف Header: `x-webhook-secret` = نفس النص العشوائي.
7. (مُستحسن) **Authentication → SMTP Settings**: فعّل Custom SMTP بنفس حساب Resend، حتى تصل إيميلات التأكيد بدون تأخير.

## المرحلة 9 – التجربة قبل التشغيل (Checklist)
- [ ] استمارة بنك الطعام: أرسل استمارة لنفسك، وأخرى كجهة محيلة – ظهرتا في **Foodbank requests**؟
- [ ] أرسل نفس الشخص مرتين بتهجئة مختلفة – ظهر **Visit 2**؟
- [ ] متطوع تجريبي: Join ← موافقة الأدمن ← My details ← Induction ← حجز.
- [ ] الحجز يتوقف عند الحد الأقصى؟
- [ ] Check in من داخل الـHub بالكود ينجح، ومن البيت يُرفض؟
- [ ] جرّب من الموبايل ومن الكمبيوتر.

## المرحلة 10 – التشغيل الفعلي
1. غيّر روابط الـQR والفيسبوك إلى الروابط الجديدة.
2. اربط الدومين: في GitHub ← Settings → Pages ← **Custom domain**، وأضف سجلات DNS في Squarespace.
3. اترك النظام القديم يومين ثم أوقفه، واحتفظ بالشيتات القديمة كأرشيف.

---

## المرحلة 11 – اقتراح المهام بالذكاء الاصطناعي (اختياري، تكلفته قروش في الشهر)
1. أنشئ حساباً في **console.anthropic.com**، وأضف رصيداً صغيراً (مثلاً 5 دولارات تكفي شهوراً)، ثم **API Keys → Create key**.
2. في Supabase ← **Edge Functions → Deploy a new function → Via Editor**، سمّها `suggest-tasks`، والصق `supabase/functions/suggest-tasks/index.ts`، ثم **Deploy**.
3. **Edge Functions → Secrets** أضف `ANTHROPIC_API_KEY` = المفتاح.
4. في لوحة الأدمن ← **Tasks** ← **✨ Suggest tasks with AI**. الاقتراحات تظهر "Suggested" ولا يراها أحد حتى توافقوا عليها.
   (لا يُرسل للـAI أي اسم أو بيانات شخصية – فقط أعداد وأسماء الأدوار والمهام.)

## الحماية والنسخ الاحتياطي
- فعّل **2FA** على Supabase و GitHub و Google.
- الخطة المجانية في Supabase **لا تعمل نسخاً احتياطية تلقائية**: نزّل CSV من لوحة الأدمن (People / Foodbank / Attendance) **كل أسبوع** واحفظه في Drive الخاص بالمنظمة، أو انتقلوا للخطة المدفوعة عندما يكبر النظام.
- المشروع المجاني قد يتوقف مؤقتاً إذا لم يُستخدم فترة؛ تفاصيل الخطة المجانية في صفحة **supabase.com/pricing**.
- بما أن المنظمة تحفظ بيانات شخصية (ومنها صحية ولجوء)، تأكدوا من **سياسة الخصوصية** ومن تسجيل المنظمة لدى **ICO** إن كان مطلوباً.

## المرحلة 12 – «Give your surplus»: الطعام والأغراض الفائضة (migration 015)
صفحة عامة: **staffordshirecommunityhub.org/give/** – المحلات والأفراد يعرضون طعاماً أو أغراضاً (ملابس، بطانيات، أدوات نظافة، أغراض منزلية…) مع صور.
1. شغّل `database-update.sql` (يضيف الجدول والصور والدور الجديد **Collections driver**).
2. **Database → Webhooks → Create a new hook**: الاسم `surplus_offers_changes`، الجدول `surplus_offers`، الأحداث **Insert** و **Update**، النوع **Supabase Edge Functions** ← `notify`، وأضف Header: `x-webhook-secret` = نفس النص العشوائي.
3. أعد نشر الدالتين `notify` و `daily-digest` بالكود الجديد.
4. السائقون: المتطوع يطلب دور **Collections driver** عند التسجيل (أو يضيفه الأدمن)، ويوافق الأدمن عليه. يجب أن يكون قد أنهى الـinduction (فيه سلامة الغذاء). عندها يظهر له تبويب **Collections** في صفحة المتطوع.
5. الأدمن: تبويب **Surplus offers** – يرى الصور والعنوان، ثم: **Approve – send to all drivers**، أو **Approve and give to this driver**، أو **Decline** مع سبب. كل خطوة ترسل إيميلاً تلقائياً.
6. القانون: لا يُقبل طعام بعد تاريخ **use-by**، والطعام المبرّد يجب أن يكون بقي بارداً، ومن الأفراد فقط طعام مغلّف وعليه ملصق (لا طعام منزلي). السائق يخبر شركة تأمين سيارته أنه يتطوع كسائق.

## المرحلة 13 – أرقام الأثر على الصفحة الرئيسية (migration 016)
- شغّل `database-update.sql`. يظهر قسم **«What we've done together»** على الصفحة الرئيسية تلقائياً: عدد من أُطعموا، والطرود، والكيلوغرامات المُنقذة، وساعات التطوع، والتبرعات. أرقام فقط، بدون أي بيانات شخصية، والأرقام الأقل من 5 لا تظهر.
- **البيانات القديمة (مرة واحدة):** Admin → Settings → **Impact numbers on the website** ← اكتب السنة (مثلاً 2019) ← **Add a year** ← املأ الأرقام من الشيتات أو الأوراق القديمة ← **Save**. وللسنة الحالية: اكتب فقط ما حدث **قبل** بدء النظام، وما بعده يُحسب تلقائياً.
- بعدها كل شيء تلقائي. وعندما يحذف النظام السجلات القديمة (حماية البيانات)، يحفظ مجاميعها أولاً، فلا تنقص الأرقام أبداً.
- لإخفاء القسم: أزل علامة **Show our impact numbers on the home page**.

