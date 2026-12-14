# Business accounts (Supabase)

`schema.sql` sets up business accounts: businesses, their members, email
invitations, and the products each business shares. Not wired into the
website yet; that starts once the project below exists.

## Setting up the project (once)

1. Create a project at supabase.com. Name it CubePlanner and choose the
   specific **Sydney** region (not the general "Asia-Pacific" one). Under
   Data access: keep **Enable Data API** on, switch **Grant API access to
   new tables automatically** off (`schema.sql` grants exactly what is
   needed), and switch **Enable RLS on new tables automatically** on.
2. In **SQL Editor**, paste the whole of `schema.sql` and run it.
3. In **Authentication → URL Configuration**, set the Site URL to
   `https://cubeplanner.app` and add `http://localhost:8173` to the
   redirect URLs (for testing on this Mac).
4. From **Project Settings → API**, note the **Project URL** and the
   **anon / publishable key**. These two go in the website and the app;
   they are meant to be public. Never put the **service_role** key
   anywhere outside the Supabase dashboard.

## What is enforced

Every rule is in the database itself (row-level security), so it holds
for the website, the iPhone app and anything else:

- a signed-in user sees only the businesses they belong to, and only
  those businesses' products;
- any member can add and change products; only an admin can delete
  products, invite people or remove them;
- a business always keeps at least one admin.

## Stacking limits

`stacking.sql` adds one column to products (`top_load_kg`, the most weight a
carton can carry on top). Run it once in **SQL Editor**. The site notices by
itself: before it is run, a product's limit is kept only in the browser it
was typed into; afterwards everyone in the business shares it.

## Paying on the website (Stripe) — functions deployed 14 Dec 2026, NOT switched on yet

State on 14 Dec 2026: steps 1 to 5 are done in Stripe's TEST mode (account
"SCIP Solutions"; product CubePlanner, A$24.99 a month and A$200 a year;
webhook destination "cubeplanner-supabase"; `stripe-webhook` has "Verify
JWT" off). A test-card subscription unlocked a new business and cancelling
it locked it again.

Later on 14 Dec 2026 the LIVE side was set up the same way (same prices, no
free trial) and the four Stripe secrets in Supabase now hold LIVE values.
From a local copy of the site the Subscribe button opens Stripe's live
checkout at A$24.99 a month. Not yet proven: a real payment arriving through
the live webhook (the live signing secret is untested). Not yet published:
`webPayments: true` in `js/config.js`. Stripe's test mode no longer works
with this project (one set of secrets), and a login that paid in test mode
keeps a test customer id that live Stripe refuses: clear
`stripe_customer_id` on its `user_plans` row.

For people without an iPhone. One subscription per person, monthly or
yearly, recorded on that person's login (`user_plans` in `access.sql`),
so it needs `access.sql` and replaces the older per-business `billing.sql`
(do not run that one).

Files: `functions/billing` (opens Stripe's checkout or billing page for the
signed-in person) and `functions/stripe-webhook` (records what Stripe says
about each subscription).

To switch it on, after the section below is live, in this order:

1. **Stripe, in test mode first.** Create a product "CubePlanner" with two
   recurring prices, monthly and yearly, matching the app's. Note both ids
   (`price_…`).
2. **Supabase → Edge Functions → Secrets.** Add `STRIPE_SECRET_KEY`
   (`sk_test_…`), `STRIPE_PRICE_MONTHLY` and `STRIPE_PRICE_YEARLY`. These
   never go in this repository, in chat, or in the website.
3. **Deploy the two functions.** `stripe-webhook` must have "Verify JWT"
   switched off.
4. **Stripe → Developers → Webhooks.** Add an endpoint at
   `https://wjgtxvthkxqhoomxdrkc.supabase.co/functions/v1/stripe-webhook`
   for `checkout.session.completed` and the three
   `customer.subscription.*` events. Put its signing secret (`whsec_…`) in
   the Supabase secret `STRIPE_WEBHOOK_SECRET`.
5. **Test** with Stripe's test card on http://localhost:8173, with
   `webPayments: true` added to `js/config.js` on this Mac only.
6. To go live, repeat 1, 2 and 4 with Stripe's live mode keys, then publish
   `js/config.js` with `webPayments: true` (and, if wanted, `planText`,
   for example `'$29 a month or $290 a year'`).

## The app opened by a website subscription — written, NOT switched on yet

Someone who pays on the website and later gets an iPhone signs in on the
app's subscribe screen ("Already have a CubePlanner login? Sign In") and
uses the app without paying Apple too, on one iPhone at a time. The app
keeps working for a week without a connection, then asks the server again.
A login whose plan comes from an Apple subscription does not open a second
iPhone this way.

The sign-in option stays hidden until `app_login.sql` is run (after
`access.sql`, once Stripe is live). Apple will want a login it can use to
review this: give App Review one with a 'comped' plan (below).

## Website access with the app's subscription — ON since 14 Dec 2026

`access.sql` was run on 14 Dec 2026 (app 1.5 had been in the App Store
since 8 Dec). The one business that existed then is 'comped': everyone in
it has the website free. Every business made after that needs each
person's own subscription. `APPLE_ALLOW_SANDBOX` is still set.

A person who subscribes in the iPhone app and signs in there (Settings →
Business account) gets the website with the same email and password. Each
person needs their own subscription and their own login, and a login works
in one browser at a time: signing in on a second computer signs the first
one out. The phone app's sign-in is separate and is not affected.

Files: `access.sql` (a plan on each login, the one-browser rule, and the
rule that products can only be read with access), `functions/apple-subscription`
(asks Apple about the subscription the app reports and records the answer).
`access.sql` includes what `billing.sql` adds, so run one or the other; a
business with its own plan (Stripe, or 'comped') still covers everyone in it.

To switch it on, in this order:

1. **App Store Connect → Users and Access → Integrations → In-App
   Purchase.** Generate a key and download the `.p8` file (once only).
   Note the Issuer ID and the Key ID.
2. **Supabase → Edge Functions → Secrets.** Add `APPLE_ISSUER_ID`,
   `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` (the whole text of the `.p8` file)
   and `APPLE_BUNDLE_ID` (`SCIP-Solutions.PalletApp`). While testing with
   TestFlight add `APPLE_ALLOW_SANDBOX` = `true`; remove it afterwards.
   These never go in this repository, in chat, or in the website.
3. **Deploy `apple-subscription`** (dashboard editor or `supabase functions
   deploy`), with "Verify JWT" left on.
4. **Publish the website** (the page copes with the rules being there or not).
5. **Test with a TestFlight build of the app** that reports its
   subscription: subscribe, sign in under Business account, and Settings
   shows "Website · Included". The Dev build cannot test this: its
   subscription is not known to Apple's servers.
6. **Run `access.sql`** once that app version is in the App Store. Until
   then nothing is enforced. Businesses that already exist are switched on
   free ('comped'); every new one needs each person's own subscription.

To give one person free access by hand, in the SQL editor:
`insert into public.user_plans (user_id, source, status) select id, 'comped', 'active' from auth.users where email = '…';`

Limits worth knowing: the one-browser rule is kept by the website's own
page asking the server; someone calling the server directly with their own
program could get round it. One Apple subscription opens one login (the
last that reported it).
