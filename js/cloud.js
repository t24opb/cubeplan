/*
 CubePlanner — business accounts: sign-in by emailed link, the business
 a user belongs to, and the products that business shares.

 Everything here talks to Supabase. With no configuration (js/config.js)
 or no connection library on the page, `SPCloud.available` is false and
 the site works on its own, as it did before accounts existed.

 The rules about who may see and change what are enforced by the
 database (supabase/schema.sql), not by this file.
*/
(function (root) {
  'use strict';
  var config = root.CUBEPLANNER_CONFIG, library = root.supabase;
  var client = null;
  try {
    if (config && config.supabaseUrl && config.supabaseKey && library && library.createClient) {
      client = library.createClient(config.supabaseUrl, config.supabaseKey);
    }
  } catch (error) {
    client = null;
  }

  var Cloud = {
    available: !!client,
    /** The signed-in user ({ id, email }), or null. */
    user: null,
    /** Every business the user belongs to: { id, name, role }. */
    businesses: [],
    /** The business being worked in. */
    business: null,
    ready: false,
  };
  var listener = function () {};
  var CHOICE = 'cubeplanner.business';
  // One website session per login (supabase/access.sql). A browser that
  // has just signed in takes over; arriving by an emailed link counts.
  var claim = false, lookedAgain = false;
  try { claim = /access_token=|[?&#]code=|token_hash=/.test(String(root.location.hash) + String(root.location.search)); } catch (ignore) { /* no address */ }
  // The tabs of one browser share the sign-in, and every tab hears of a
  // new one. A tab that only heard must take over too, not ask whether
  // the session is still the login's own: asked before the signing-in
  // tab has claimed it, the server says "no, an older one is", and the
  // tab that asked signs the whole browser out (found 14 Dec 2026, with
  // two tabs open). So a sign-in leaves a note of the time where every
  // tab can read it, and for half a minute after it each tab claims.
  var CLAIMED = 'cubeplanner.signedInAt';
  function noteSignIn() { try { root.localStorage.setItem(CLAIMED, String(Date.now())); } catch (ignore) { /* storage is off */ } }
  function justSignedIn() {
    try { return Date.now() - (+root.localStorage.getItem(CLAIMED) || 0) < 30000; } catch (ignore) { return false; }
  }
  if (claim) noteSignIn();

  /** Forgets the sign-in in this browser only. */
  async function leave() {
    try { await client.auth.signOut({ scope: 'local' }); } catch (ignore) { /* already gone */ }
    Cloud.user = null; Cloud.businesses = []; Cloud.business = null;
    /** Another browser signed in with this login; the page says so once. */
    Cloud.elsewhere = true;
  }

  function unwrap(result) {
    if (result.error) throw new Error(result.error.message || 'The server refused that.');
    return result.data;
  }

  /** Field names here ↔ column names in the database. */
  function fromRow(row) {
    return {
      id: row.id, name: row.name, sku: row.sku || '', l: +row.length_cm, w: +row.width_cm, h: +row.height_cm,
      weight: +row.weight_kg || 0, tippable: !!row.tippable, colour: row.colour || null, qty: 0,
      topLoad: row.top_load_kg === null || row.top_load_kg === undefined ? null : +row.top_load_kg,
      notes: row.notes || '',
      // When it was added to the business, for sorting by date added.
      added: row.created_at || null,
    };
  }
  function toRow(item) {
    var row = {
      name: String(item.name || 'Carton').slice(0, 200), sku: item.sku || null,
      length_cm: Math.round(item.l * 10) / 10, width_cm: Math.round(item.w * 10) / 10, height_cm: Math.round(item.h * 10) / 10,
      weight_kg: item.weight > 0 ? Math.round(item.weight * 100) / 100 : null,
      tippable: !!item.tippable, colour: item.colour || null,
    };
    // Stacking limits are shared once the database has the column for them (supabase/stacking.sql).
    if (Cloud.stacking) row.top_load_kg = item.topLoad === null || item.topLoad === undefined ? null : Math.round(item.topLoad * 100) / 100;
    // So are notes (supabase/notes.sql).
    if (Cloud.hasNotes) row.notes = item.notes ? String(item.notes).slice(0, 2000) : null;
    return row;
  }

  /** Works out who is signed in and which businesses they belong to. */
  async function refresh() {
    var session = unwrap(await client.auth.getSession()).session;
    var before = Cloud.user ? Cloud.user.id : null;
    Cloud.user = session ? { id: session.user.id, email: session.user.email || '' } : null;
    // The same person looked up again (signing in sets this off several
    // times in a row) keeps their business while the answer is fetched:
    // the page may be half way through loading its products.
    if (!Cloud.user || Cloud.user.id !== before) { Cloud.businesses = []; Cloud.business = null; }
    if (Cloud.user) {
      // Before the rules are installed these calls fail, and nothing is enforced.
      try {
        if (claim || justSignedIn()) { claim = false; unwrap(await client.rpc('claim_web_session')); }
        else if (unwrap(await client.rpc('web_session_state')) === 'elsewhere') { await leave(); Cloud.ready = true; return; }
      } catch (ignore) { claim = false; }
      // Join any business that has invited this email address.
      try { unwrap(await client.rpc('accept_invitations')); } catch (ignore) { /* nothing to accept */ }
      // With the paywall installed (supabase/billing.sql) each business
      // carries its plan; before that the columns do not exist yet.
      var answer = await client.from('members').select('role, business:businesses(id, name, plan_status, stripe_customer_id)').eq('user_id', Cloud.user.id);
      if (answer.error) answer = await client.from('members').select('role, business:businesses(id, name)').eq('user_id', Cloud.user.id);
      var rows = unwrap(answer);
      var found = rows.filter(function (r) { return r.business; }).map(function (r) {
        return { id: r.business.id, name: r.business.name, role: r.role, plan: r.business.plan_status, billed: !!r.business.stripe_customer_id };
      }).sort(function (a, b) { return a.name.localeCompare(b.name); });
      await access(found);
      // A subscription from the iPhone app that has run out here may have
      // renewed since: ask the server to look, once per visit.
      if (!lookedAgain && Cloud.plan && Cloud.plan.source === 'apple' && found.some(function (b) { return b.access === false; })) {
        lookedAgain = true;
        try { await client.functions.invoke('apple-subscription', { body: {} }); await access(found); } catch (ignore) { /* stays as it was */ }
      }
      var wanted = null;
      try { wanted = root.localStorage.getItem(CHOICE); } catch (ignore) { /* storage is off */ }
      Cloud.businesses = found;
      Cloud.business = found.filter(function (b) { return b.id === wanted; })[0] || found[0] || null;
    }
    Cloud.ready = true;
  }

  /**
   Whether this login may use each business's products, and the plan the
   login itself carries (from the iPhone app's subscription). Left
   undefined until supabase/access.sql is installed.
  */
  async function access(businesses) {
    var plan = await client.from('user_plans').select('source, status, expires_at').maybeSingle();
    Cloud.plan = plan.error ? null : plan.data || null;
    for (var i = 0; i < businesses.length; i++) {
      var answer = await client.rpc('has_access', { business: businesses[i].id });
      businesses[i].access = answer.error ? undefined : !!answer.data;
    }
  }

  /** Starts watching for sign-in and sign-out; `onChange` is called after each. */
  Cloud.start = function (onChange) {
    if (!client) return;
    listener = onChange || listener;
    var busy = false, again = false;
    function update() {
      if (busy) { again = true; return; }
      busy = true;
      refresh().catch(function (error) { Cloud.error = error.message; }).then(function () {
        busy = false;
        listener();
        if (again) { again = false; update(); }
      });
    }
    client.auth.onAuthStateChange(function (event) {
      // Not inside the callback itself: the library forbids calling it back from here.
      if (event === 'INITIAL_SESSION' || event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') setTimeout(update, 0);
    });
    // Notice within a minute, or on coming back to the page, that another
    // browser has signed in with this login.
    function look() {
      if (!Cloud.user || busy || (root.document && root.document.hidden)) return;
      client.rpc('web_session_state').then(function (answer) {
        if (!answer.error && answer.data === 'elsewhere') update();
      }, function () { /* offline: try again next time */ });
    }
    root.setInterval(look, 60000);
    if (root.document) root.document.addEventListener('visibilitychange', look);
  };

  /** Emails a sign-in link. The link brings the person back to this page, signed in. */
  Cloud.sendLink = async function (email) {
    unwrap(await client.auth.signInWithOtp({
      email: email,
      options: { emailRedirectTo: root.location.origin + root.location.pathname },
    }));
  };

  /** Signs in with a password the user has set. */
  Cloud.signIn = async function (email, password) {
    claim = true;
    noteSignIn();
    try {
      unwrap(await client.auth.signInWithPassword({ email: email, password: password }));
      noteSignIn();
    } catch (error) {
      claim = false;
      throw error;
    }
  };

  /** Sets (or changes) the signed-in user's password. */
  Cloud.setPassword = async function (password) {
    unwrap(await client.auth.updateUser({ password: password }));
  };

  Cloud.signOut = async function () {
    unwrap(await client.auth.signOut());
  };

  Cloud.choose = function (businessId) {
    var found = Cloud.businesses.filter(function (b) { return b.id === businessId; })[0];
    if (!found) return;
    Cloud.business = found;
    try { root.localStorage.setItem(CHOICE, found.id); } catch (ignore) { /* storage is off */ }
    listener();
  };

  /** Creates a business with the signed-in user as its admin. */
  Cloud.createBusiness = async function (name) {
    var id = unwrap(await client.rpc('create_business', { business_name: name }));
    try { root.localStorage.setItem(CHOICE, id); } catch (ignore) { /* storage is off */ }
    await refresh();
    listener();
  };

  Cloud.isAdmin = function () { return !!(Cloud.business && Cloud.business.role === 'admin'); };

  /**
   This login may use the business's products: the login has the iPhone
   app's subscription, or the business has a plan, or there is no
   paywall yet.
  */
  Cloud.paid = function () {
    var business = Cloud.business;
    if (!business) return false;
    if (business.access !== undefined) return business.access;
    return business.plan === undefined || business.plan === 'active' || business.plan === 'past_due' || business.plan === 'comped';
  };

  /** Looks again at who is signed in and what their business's plan is. */
  Cloud.recheck = async function () {
    await refresh();
    listener();
  };

  /**
   Asks the server for a Stripe page: 'checkout' to subscribe (`plan` is
   'monthly' or 'yearly'), 'portal' to manage the subscription. Returns
   the address to send the user to.
  */
  Cloud.billing = async function (action, plan) {
    var result = await client.functions.invoke('billing', {
      body: { action: action, plan: plan || 'monthly', returnTo: root.location.origin + root.location.pathname },
    });
    if (result.error) {
      var message = result.error.message || 'The payment page could not be opened.';
      try {
        var detail = await result.error.context.json();
        if (detail && detail.error) message = detail.error;
      } catch (ignore) { /* no detail given */ }
      throw new Error(message);
    }
    if (!result.data || !result.data.url) throw new Error('The payment page could not be opened.');
    return result.data.url;
  };

  // ---- products ----
  Cloud.products = async function () {
    // Noted before anything is waited for: the business must be the one
    // that was showing when the products were asked for.
    var business = Cloud.business.id;
    if (Cloud.stacking === undefined) {
      var probe = await client.from('products').select('top_load_kg').limit(1);
      Cloud.stacking = !probe.error;
    }
    if (Cloud.hasNotes === undefined) {
      var notes = await client.from('products').select('notes').limit(1);
      Cloud.hasNotes = !notes.error;
    }
    var rows = unwrap(await client.from('products').select('*').eq('business_id', business).order('name'));
    return rows.map(fromRow);
  };

  /**
   The carton photos the iPhone app sent for these products, a few
   products at a time: `each` is called with { id: { top, side, end } }
   (addresses of pictures; a face with no photo is left out). Nothing
   arrives before supabase/photos.sql is installed.
  */
  Cloud.photos = async function (ids, each) {
    function address(base64) {
      if (!base64) return null;
      try {
        var text = root.atob(base64), bytes = new Uint8Array(text.length);
        for (var i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
        return root.URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
      } catch (error) { return null; }
    }
    for (var start = 0; start < ids.length; start += 12) {
      var answer = await client.from('product_photos').select('product_id, top_jpeg, side_jpeg, end_jpeg').in('product_id', ids.slice(start, start + 12));
      if (answer.error) return;
      var batch = {};
      answer.data.forEach(function (row) {
        var faces = { top: address(row.top_jpeg), side: address(row.side_jpeg), end: address(row.end_jpeg) };
        if (faces.top || faces.side || faces.end) batch[row.product_id] = faces;
      });
      if (Object.keys(batch).length) each(batch);
    }
  };

  /** Adds products; returns them as saved (with their ids). */
  Cloud.addProducts = async function (items, source) {
    if (!items.length) return [];
    var rows = items.map(function (item) {
      var row = toRow(item);
      row.business_id = Cloud.business.id;
      row.created_by = Cloud.user.id;
      row.source = source || 'manual';
      if (item.keepId) row.id = item.id;
      return row;
    });
    return unwrap(await client.from('products').insert(rows).select()).map(fromRow);
  };

  Cloud.updateProduct = async function (item) {
    unwrap(await client.from('products').update(toRow(item)).eq('id', item.id).eq('business_id', Cloud.business.id));
  };

  Cloud.deleteProduct = async function (id) {
    unwrap(await client.from('products').delete().eq('id', id).eq('business_id', Cloud.business.id));
  };

  // ---- people ----
  Cloud.team = async function () {
    var members = unwrap(await client.from('members').select('user_id, email, role, joined_at').eq('business_id', Cloud.business.id).order('joined_at'));
    var invitations = [];
    if (Cloud.isAdmin()) {
      invitations = unwrap(await client.from('invitations').select('id, email, role, created_at').eq('business_id', Cloud.business.id).order('created_at'));
    }
    return { members: members, invitations: invitations };
  };

  Cloud.invite = async function (email, role) {
    unwrap(await client.from('invitations').insert({
      business_id: Cloud.business.id, email: String(email).trim().toLowerCase(), role: role === 'admin' ? 'admin' : 'member', invited_by: Cloud.user.id,
    }));
  };

  Cloud.cancelInvitation = async function (id) {
    unwrap(await client.from('invitations').delete().eq('id', id));
  };

  Cloud.removeMember = async function (userId) {
    unwrap(await client.rpc('remove_member', { business: Cloud.business.id, person: userId }));
  };

  root.SPCloud = Cloud;
})(window);
