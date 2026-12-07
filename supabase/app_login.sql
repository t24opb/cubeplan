-- CubePlanner: the switch for "Already have a CubePlanner login? Sign
-- In" on the iPhone app's subscribe screen.
--
-- Run once in the Supabase SQL editor AFTER access.sql, when the Stripe
-- route is live and tested. The app asks this before showing the
-- sign-in option; until this file is run the option does not appear and
-- the app opens with an Apple subscription only.
--
-- To switch it off again: drop function public.login_unlock_enabled();

create or replace function public.login_unlock_enabled()
returns boolean language sql stable as $$ select true; $$;
grant execute on function public.login_unlock_enabled() to anon, authenticated;
