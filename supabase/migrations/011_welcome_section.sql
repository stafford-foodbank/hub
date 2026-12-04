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
