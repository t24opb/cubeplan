-- CubePlanner: website access that comes with the iPhone app's
-- subscription, and one website session per login.
--
-- Run once in the Supabase SQL editor AFTER schema.sql (safe to run
-- again), and only when:
--   * the `apple-subscription` function is deployed with its secrets, and
--   * the app version that reports its subscription is in the App Store
-- (see README.md). From that moment a business's products can be read
-- on the website only by a person whose own login has access.
--
-- Who has access
--   * a person whose login carries a plan of their own: the app, signed
--     in with that login, reported a current Apple subscription (written
--     here by the `apple-subscription` function after asking Apple), or
--     the person subscribed on the website (written by `stripe-webhook`),
--     or the plan was switched on by hand ('comped');
--   * anyone in a business whose own plan is active or comped (the
--     Stripe route of billing.sql, and every business that existed
--     before this file was run).
--
-- One website session per login
--   Signing in on the website makes that browser the login's website
--   session and shuts out the browser that was signed in before. The
--   iPhone app's sign-in is counted separately, so a person uses one
--   phone app and one browser at a time with one login.
--
-- The app opened by a login (see also app_login.sql)
--   A person who subscribed on the website can sign in on the app's
--   subscribe screen and use the app without paying Apple as well:
--   `app_access()` answers 'unlocked' for a login with a website or
--   hand-made plan, on one iPhone at a time. A login whose plan comes
--   from an Apple subscription does not open a second iPhone this way.

-- ---- the plan on each business (the same columns billing.sql adds) ----
do $$
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'businesses' and column_name = 'plan_status') then
    alter table public.businesses
      add column plan_status text not null default 'none'
        check (plan_status in ('none', 'active', 'past_due', 'canceled', 'comped')),
      add column stripe_customer_id text,
      add column stripe_subscription_id text,
      add column paid_until timestamptz;
    -- Businesses that existed before the paywall keep working.
    update public.businesses set plan_status = 'comped';
  end if;
end $$;

revoke update on public.businesses from authenticated;
grant update (name) on public.businesses to authenticated;

-- ---- a person's own plan ----
create table if not exists public.user_plans (
  user_id            uuid primary key references auth.users (id) on delete cascade,
  source             text not null check (source in ('apple', 'stripe', 'comped')),
  status             text not null check (status in ('active', 'past_due', 'expired', 'revoked')),
  stripe_customer_id      text,
  stripe_subscription_id  text,
  -- Apple's id for the subscription. One subscription opens one login.
  apple_original_id  text unique,
  apple_environment  text,
  product_id         text,
  expires_at         timestamptz,
  checked_at         timestamptz not null default now()
);
alter table public.user_plans enable row level security;
drop policy if exists user_plans_read on public.user_plans;
create policy user_plans_read on public.user_plans for select to authenticated using (user_id = auth.uid());
-- Read only: plans are written by the apple-subscription and
-- stripe-webhook functions (with the service key) or by hand here.
grant select on public.user_plans to authenticated;

create or replace function public.has_access(business uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_member(business) and (
    exists (select 1 from public.user_plans p
            where p.user_id = auth.uid()
              and (p.source = 'comped'
                   or (p.status in ('active', 'past_due') and (p.expires_at is null or p.expires_at > now()))))
    or exists (select 1 from public.businesses b
               where b.id = business and b.plan_status in ('active', 'past_due', 'comped')));
$$;

-- ---- one website session per login ----
create table if not exists public.web_sessions (
  session_id  uuid primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  -- 'web' for a browser, 'app' for an iPhone that signed in to be opened by the login.
  kind        text not null default 'web' check (kind in ('web', 'app')),
  -- False once a later sign-in of the same kind with the same login took over.
  current     boolean not null default true,
  claimed_at  timestamptz not null default now()
);
create index if not exists web_sessions_user on public.web_sessions (user_id);
-- No policies and no grants: reached only through the functions below.
alter table public.web_sessions enable row level security;

/** The sign-in session the caller's token belongs to. */
create or replace function public.my_session()
returns uuid language sql stable set search_path = public as $$
  select nullif(auth.jwt() ->> 'session_id', '')::uuid;
$$;

create or replace function public.claim_session(which text)
returns void language plpgsql security definer set search_path = public as $$
declare mine uuid := public.my_session();
begin
  if auth.uid() is null or mine is null then return; end if;
  update public.web_sessions set current = false where user_id = auth.uid() and kind = which and session_id <> mine;
  insert into public.web_sessions (session_id, user_id, kind, current) values (mine, auth.uid(), which, true)
    on conflict (session_id) do update set current = true, kind = which, claimed_at = now();
end $$;

create or replace function public.session_state(which text)
returns text language plpgsql security definer set search_path = public as $$
declare mine uuid := public.my_session(); known boolean;
begin
  if auth.uid() is null or mine is null then return 'current'; end if;
  select current into known from public.web_sessions where session_id = mine;
  if known is not null then return case when known then 'current' else 'elsewhere' end; end if;
  -- A sign-in from before this file was run: it keeps going unless
  -- another of its kind has properly signed in since.
  if exists (select 1 from public.web_sessions where user_id = auth.uid() and kind = which and current) then
    insert into public.web_sessions (session_id, user_id, kind, current) values (mine, auth.uid(), which, false);
    return 'elsewhere';
  end if;
  insert into public.web_sessions (session_id, user_id, kind, current) values (mine, auth.uid(), which, true);
  return 'current';
end $$;

/** Called by the website straight after signing in: this browser takes over. */
create or replace function public.claim_web_session()
returns void language sql security definer set search_path = public as $$ select public.claim_session('web'); $$;

/**
 Called by the website when a page opens and now and then after:
 'current' while this browser is the login's website session,
 'elsewhere' once another browser has signed in with the same login.
*/
create or replace function public.web_session_state()
returns text language sql security definer set search_path = public as $$ select public.session_state('web'); $$;

/** Called by the iPhone app straight after signing in: this iPhone takes over. */
create or replace function public.claim_app_session()
returns void language sql security definer set search_path = public as $$ select public.claim_session('app'); $$;

/**
 Whether this login opens the iPhone app without an Apple subscription:
 'unlocked', 'no_plan' (nothing paid on the website for this login) or
 'elsewhere' (another iPhone has signed in with it since).
*/
create or replace function public.app_access()
returns text language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return 'no_plan'; end if;
  if not exists (select 1 from public.user_plans p
                 where p.user_id = auth.uid()
                   and (p.source = 'comped'
                        or (p.source = 'stripe' and p.status in ('active', 'past_due')
                            and (p.expires_at is null or p.expires_at > now())))) then
    return 'no_plan';
  end if;
  if public.session_state('app') = 'elsewhere' then return 'elsewhere'; end if;
  return 'unlocked';
end $$;

/** False for a website session that another sign-in has taken over. */
create or replace function public.session_ok()
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.web_sessions s
                     where s.session_id = public.my_session() and not s.current);
$$;

revoke all on function public.claim_session(text), public.session_state(text) from public, anon, authenticated;
revoke all on function public.has_access(uuid), public.my_session(), public.claim_web_session(),
  public.web_session_state(), public.claim_app_session(), public.app_access(), public.session_ok() from public, anon;
grant execute on function public.has_access(uuid), public.my_session(), public.claim_web_session(),
  public.web_session_state(), public.claim_app_session(), public.app_access(), public.session_ok() to authenticated;

-- ---- products ----
-- Reading, changing and deleting need access and a session that has not
-- been taken over. Adding does not, so the iPhone app can go on sending
-- measured cartons whatever happens; they are there when access is.
drop policy if exists products_read   on public.products;
drop policy if exists products_change on public.products;
drop policy if exists products_delete on public.products;
create policy products_read   on public.products for select to authenticated
  using (public.has_access(business_id) and public.session_ok());
create policy products_change on public.products for update to authenticated
  using (public.has_access(business_id) and public.session_ok())
  with check (public.has_access(business_id) and public.session_ok());
create policy products_delete on public.products for delete to authenticated
  using (public.is_admin(business_id) and public.has_access(business_id) and public.session_ok());
