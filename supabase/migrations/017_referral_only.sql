-- =====================================================================
-- 017 – Stafford Foodbank works by referral
--   People in need first see Citizens Advice (or another support service),
--   who refer them with the online form. The form is for organisations only.
--   • Setting allow_self_referral (off): Admin → Settings. Turn it on only if
--     the manager decides people may ask for themselves again.
--   • A trigger refuses requests that are not from a referrer while it is off,
--     so the rule holds even if someone sends the form some other way.
-- Run once in Supabase → SQL Editor, after 016. Safe to run twice.
-- =====================================================================

alter table public.settings add column if not exists allow_self_referral boolean not null default false;

create or replace function public.foodbank_referral_only()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.submitted_by, 'self') <> 'referrer'
     and not coalesce((select allow_self_referral from settings where id = 1), false) then
    raise exception 'Stafford Foodbank works by referral. Please contact Citizens Advice Stafford on 0808 278 7874 (or the service supporting you) and they will refer you.';
  end if;
  return new;
end $$;

drop trigger if exists foodbank_referral_only on public.foodbank_requests;
create trigger foodbank_referral_only before insert on public.foodbank_requests
  for each row execute function public.foodbank_referral_only();

-- The "New to Stafford?" section on the home page said people could sign up themselves.
-- Change those sentences – only where they still have the original wording, so text the
-- manager has edited in Admin → Settings is kept.
update public.settings set welcome = jsonb_set(welcome, '{lead}', to_jsonb('Whatever your situation, you can come to us, and you don''t need perfect English. For emergency food, Citizens Advice Stafford (free on 0808 278 7874) or the service supporting you will refer you to us.'::text))
 where id = 1 and welcome->>'lead' = 'Whatever your situation, you can come to us. You don''t need perfect English, and you can sign up yourself – you don''t need a referral.';
update public.settings set welcome = jsonb_set(welcome, '{tiles,0,text}', to_jsonb('Free and confidential. A week''s food hamper, plus hygiene products and nappies when you need them. Ask Citizens Advice or your support worker to refer you.'::text))
 where id = 1 and welcome #>> '{tiles,0,text}' = 'Free and confidential. A week''s food hamper, plus hygiene products and nappies when you need them. Sign up online or visit us.';
update public.settings set welcome = jsonb_set(welcome, '{note}', to_jsonb('Citizens Advice Stafford: free on 0808 278 7874, or drop in on Thursdays (10am–12.30pm, 1pm–2.30pm) at 1a St Mary''s Place, ST16 2AR.'::text))
 where id = 1 and welcome->>'note' = 'A support worker or charity can also fill in the form for you.';
update public.settings set welcome = jsonb_set(welcome, '{languages}', (
    select coalesce(jsonb_agg(case l->>'text'
      when 'أهلاً بكم في ستافورد. إذا كنتم بحاجة إلى طعام فنحن نستطيع المساعدة. سلال الطعام الطارئة مجانية وسرّية. يمكنكم تعبئة الاستمارة بأنفسكم، أو زيارتنا.' then jsonb_set(l, '{text}', to_jsonb('أهلاً بكم في ستافورد. إذا كنتم بحاجة إلى طعام فنحن نستطيع المساعدة. سلال الطعام الطارئة مجانية وسرّية. للحصول عليها، تواصلوا أولاً مع Citizens Advice في ستافورد على الرقم المجاني 0808 278 7874، أو مع الجهة التي تساعدكم، وهم يحوّلونكم إلينا.'::text))
      when 'به استافورد خوش آمدید. اگر به غذا نیاز دارید، ما می‌توانیم کمک کنیم. بسته‌های غذای اضطراری رایگان و محرمانه است. می‌توانید خودتان فرم را پر کنید یا نزد ما بیایید.' then jsonb_set(l, '{text}', to_jsonb('به استافورد خوش آمدید. اگر به غذا نیاز دارید، ما می‌توانیم کمک کنیم. بسته‌های غذای اضطراری رایگان و محرمانه است. برای دریافت آن، ابتدا با Citizens Advice استافورد با شماره رایگان 0808 278 7874 یا با سازمانی که به شما کمک می‌کند تماس بگیرید تا شما را به ما معرفی کنند.'::text))
      when 'Ласкаво просимо до Стаффорда. Якщо вам потрібна їжа, ми можемо допомогти. Екстрені продуктові набори безкоштовні та конфіденційні. Ви можете самі заповнити форму або прийти до нас.' then jsonb_set(l, '{text}', to_jsonb('Ласкаво просимо до Стаффорда. Якщо вам потрібна їжа, ми можемо допомогти. Екстрені продуктові набори безкоштовні та конфіденційні. Щоб отримати їх, спершу зверніться до Citizens Advice у Стаффорді за безкоштовним номером 0808 278 7874 або до організації, яка вам допомагає, — вони направлять вас до нас.'::text))
      when 'Bienvenue à Stafford. Si vous avez besoin de nourriture, nous pouvons vous aider. Les colis alimentaires d''urgence sont gratuits et confidentiels. Vous pouvez remplir le formulaire vous-même ou venir nous voir.' then jsonb_set(l, '{text}', to_jsonb('Bienvenue à Stafford. Si vous avez besoin de nourriture, nous pouvons vous aider. Les colis alimentaires d''urgence sont gratuits et confidentiels. Pour en bénéficier, contactez d''abord Citizens Advice à Stafford au 0808 278 7874 (appel gratuit) ou l''organisme qui vous accompagne : ils vous orienteront vers nous.'::text))
      else l end order by n), '[]'::jsonb)
    from jsonb_array_elements(welcome->'languages') with ordinality as x(l, n)))
 where id = 1 and jsonb_typeof(welcome->'languages') = 'array';
