// Run with: node website/tests/cloud.test.js
//
// Signing in with two CubePlanner tabs open in the same browser. The tabs
// share one sign-in, and each asks the server about it. Found on
// 14 Dec 2026: the tab that was only watching could ask "is this
// session still the login's own?" before the tab that signed in had
// said "it is now", was told "no, another one is", and signed the
// whole browser out again.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../js/cloud.js'), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** A browser (shared storage) talking to a server that keeps the one-session rule of supabase/access.sql. */
function world() {
  const store = new Map();            // the browser's localStorage, shared by its tabs
  const tabs = [];
  const server = { sessions: new Map(), web: new Map(), next: 1 };   // web: session id → { user, current }
  const state = () => { const raw = store.get('session'); return raw ? JSON.parse(raw) : null; };
  const rpc = {
    claim_web_session(session) {
      for (const [id, row] of server.web) if (row.user === session.user.id && id !== session.id) row.current = false;
      server.web.set(session.id, { user: session.user.id, current: true });
      return null;
    },
    web_session_state(session) {
      const known = server.web.get(session.id);
      if (known) return known.current ? 'current' : 'elsewhere';
      const other = [...server.web.values()].some(row => row.user === session.user.id && row.current);
      server.web.set(session.id, { user: session.user.id, current: !other });
      return other ? 'elsewhere' : 'current';
    },
    accept_invitations() { return null; },
    has_access() { return true; },
  };

  function tab(delay, search) {
    const listeners = [];
    const emit = event => listeners.forEach(cb => cb(event));
    const answer = async value => { await sleep(delay); return { data: value, error: null }; };
    const query = value => { const q = { select: () => q, eq: () => q, order: () => q, maybeSingle: () => answer(null), then: (a, b) => answer(value).then(a, b) }; return q; };
    const client = {
      auth: {
        getSession: async () => ({ data: { session: state() }, error: null }),
        onAuthStateChange: cb => { listeners.push(cb); },
        async signInWithPassword({ email }) {
          await sleep(delay);
          const session = { id: 's' + server.next++, user: { id: 'u-' + email, email } };
          store.set('session', JSON.stringify(session));
          // The other tabs hear of it at once; this one too.
          tabs.forEach(t => t.emit('SIGNED_IN'));
          return { data: { session }, error: null };
        },
        async signOut() {
          store.delete('session');
          tabs.forEach(t => t.emit('SIGNED_OUT'));
          return { error: null };
        },
      },
      rpc: async name => { const session = state(); await sleep(delay); return session ? { data: rpc[name](session), error: null } : { data: null, error: { message: 'not signed in' } }; },
      from: () => query([]),
      functions: { invoke: async () => ({ data: null, error: null }) },
    };
    const window = {
      CUBEPLANNER_CONFIG: { supabaseUrl: 'x', supabaseKey: 'y' },
      supabase: { createClient: () => client },
      location: { hash: '', search: search || '', origin: 'https://cubeplanner.app', pathname: '/' },
      localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: k => { store.delete(k); } },
      setInterval: () => 0, setTimeout, document: { hidden: false, addEventListener() {} },
    };
    vm.runInNewContext(source, { window, setTimeout, Date, JSON, String, Promise });
    const t = { cloud: window.SPCloud, emit };
    tabs.push(t);
    t.cloud.start(() => {});
    return t;
  }
  /** A sign-in the library completes by itself (an emailed link): stored, and announced to every tab. */
  const inject = session => { store.set('session', JSON.stringify(session)); tabs.forEach(t => t.emit('SIGNED_IN')); };
  return { tab, server, state, rpc, inject };
}

let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures++; console.log('FAIL ' + name + '\n     ' + e.message); }
}

(async () => {
  await test('signing in with a second tab open keeps the browser signed in', async () => {
    const w = world();
    // The login was used in another browser before: that session is the login's own until this one takes over.
    w.server.web.set('old', { user: 'u-pat@example.com', current: true });
    const signingIn = w.tab(20);      // the tab where the person types the password (the slower one to reach the server)
    const watching = w.tab(1);        // another CubePlanner tab left open
    await signingIn.cloud.signIn('pat@example.com', 'secret');
    await sleep(300);
    assert(w.state(), 'the browser was signed out again straight after signing in');
    assert(signingIn.cloud.user && watching.cloud.user, 'a tab does not know who is signed in');
    assert.strictEqual(w.server.web.get(w.state().id).current, true, 'the new session is not the login\'s own');
    assert.strictEqual(w.server.web.get('old').current, false, 'the old browser was not taken over from');
  });

  await test('arriving by an emailed link with a second tab open keeps the browser signed in', async () => {
    const w = world();
    w.server.web.set('old', { user: 'u-pat@example.com', current: true });
    const watching = w.tab(1);
    // The link opens a new tab; the library finishes the link's sign-in
    // there and every tab hears of it.
    const arriving = w.tab(20, '?code=abc');
    w.inject({ id: 's-link', user: { id: 'u-pat@example.com', email: 'pat@example.com' } });
    await sleep(300);
    assert(w.state(), 'the browser was signed out again straight after arriving by the link');
    assert(arriving.cloud.user && watching.cloud.user, 'a tab does not know who is signed in');
    assert.strictEqual(w.server.web.get('s-link').current, true, 'the new session is not the login\'s own');
  });

  await test('a browser taken over from elsewhere is still signed out', async () => {
    const w = world();
    const here = w.tab(1);
    await here.cloud.signIn('pat@example.com', 'secret');
    await sleep(100);
    assert(w.state(), 'not signed in');
    // Much later, the same login signs in on another computer.
    const realNow = Date.now;
    Date.now = () => realNow() + 10 * 60 * 1000;
    try {
      w.rpc.claim_web_session({ id: 'other-computer', user: { id: 'u-pat@example.com' } });
      here.emit('USER_UPDATED');      // anything that makes the page look again
      await sleep(100);
    } finally { Date.now = realNow; }
    assert.strictEqual(w.state(), null, 'the browser stayed signed in after the login was used elsewhere');
    assert.strictEqual(here.cloud.elsewhere, true, 'the page was not told why');
  });

  console.log(failures ? failures + ' failed' : 'all passed');
  process.exit(failures ? 1 : 0);
})();
