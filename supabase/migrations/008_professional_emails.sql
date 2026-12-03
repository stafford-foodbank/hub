-- =====================================================================
-- Use the hub's own email address for admin alerts instead of the old Gmail.
-- manager@ is an alias that arrives in the manager's inbox.
-- Only changes the setting if it still has the old Gmail, so a list that an
-- admin has already edited in Admin → Settings is left alone.
-- =====================================================================

update public.settings
   set admin_emails = '{manager@staffordshirecommunityhub.org}',
       updated_at = now()
 where id = 1
   and admin_emails = '{staffordshirecommunityhub@gmail.com}';
