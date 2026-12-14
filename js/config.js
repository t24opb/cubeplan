/*
 CubePlanner — where the business accounts live (Supabase).

 Both values are meant to be public: the key only lets a browser talk to
 the project, and the database's own rules decide what each signed-in
 user may see. The secret (service_role) key must never appear here.
*/
window.CUBEPLANNER_CONFIG = {
  // Paying on the website (Stripe): on since 14 Dec 2026. The prices live in Stripe;
  // planText is only the wording shown beside the Subscribe buttons.
  webPayments: true,
  planText: 'A$24.99 a month or A$200 a year',
  supabaseUrl: 'https://wjgtxvthkxqhoomxdrkc.supabase.co',
  supabaseKey: 'sb_publishable_W_4RPuTLyfFF0gdzYe30NQ_nDdNrVrt',
};
