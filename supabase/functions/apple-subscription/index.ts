// CubePlanner — records that a login has the iPhone app's subscription,
// which is what opens the website for that login (supabase/access.sql).
//
// Called by the iPhone app with the signed-in user's token and the id of
// the Apple transaction it holds, and by the website with no id to look
// again at a subscription already recorded (after a renewal, say). The
// caller is never taken at its word: this function asks Apple what the
// state of that subscription is, and writes down Apple's answer.
//
// Secrets (Supabase → Edge Functions → Secrets), set by the owner. They
// come from App Store Connect → Users and Access → Integrations →
// In-App Purchase, where a key is made and downloaded once:
//   APPLE_ISSUER_ID     the Issuer ID shown on that page
//   APPLE_KEY_ID        the key's Key ID
//   APPLE_PRIVATE_KEY   the whole text of the downloaded .p8 file
//   APPLE_BUNDLE_ID     the app's bundle id (SCIP-Solutions.PalletApp)
//   APPLE_ALLOW_SANDBOX "true" only while testing with TestFlight or a
//                       sandbox tester, whose subscriptions cost nothing
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are
// provided by Supabase.
import { createClient } from "jsr:@supabase/supabase-js@2";

const ORIGINS = ["https://cubeplanner.app", "https://www.cubeplanner.app", "http://localhost:8173"];
const PRODUCTS = ["smartpallet.monthly", "smartpallet.yearly"];
const HOSTS = {
  Production: "https://api.storekit.itunes.apple.com",
  Sandbox: "https://api.storekit-sandbox.itunes.apple.com",
};

function headers(origin: string | null) {
  return {
    "Access-Control-Allow-Origin": origin && ORIGINS.includes(origin) ? origin : ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
    "Vary": "Origin",
  };
}

function base64url(bytes: Uint8Array | string) {
  const raw = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  let text = "";
  for (const byte of raw) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The middle part of one of Apple's signed answers, as an object. */
function payload(signed: string): Record<string, unknown> {
  const part = signed.split(".")[1] ?? "";
  const padded = part.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (part.length % 4)) % 4);
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(padded), (c) => c.charCodeAt(0))));
}

/** The short-lived token Apple's server asks for, signed with the owner's key. */
async function appleToken() {
  const pem = Deno.env.get("APPLE_PRIVATE_KEY")!.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
  const key = await crypto.subtle.importKey(
    "pkcs8", Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"],
  );
  const now = Math.floor(Date.now() / 1000);
  const head = base64url(JSON.stringify({ alg: "ES256", kid: Deno.env.get("APPLE_KEY_ID"), typ: "JWT" }));
  const body = base64url(JSON.stringify({
    iss: Deno.env.get("APPLE_ISSUER_ID"), iat: now, exp: now + 600,
    aud: "appstoreconnect-v1", bid: Deno.env.get("APPLE_BUNDLE_ID"),
  }));
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(head + "." + body));
  return head + "." + body + "." + base64url(new Uint8Array(signature));
}

type Found = { environment: string; originalId: string; productId: string; active: boolean; revoked: boolean; expires: string | null };

/** What Apple says about the subscription a transaction belongs to, or null if Apple does not know it. */
async function askApple(transactionId: string, environment: "Production" | "Sandbox", token: string): Promise<Found | null> {
  const answer = await fetch(HOSTS[environment] + "/inApps/v1/subscriptions/" + encodeURIComponent(transactionId), {
    headers: { Authorization: "Bearer " + token },
  });
  if (answer.status === 404 || answer.status === 400) return null;
  if (!answer.ok) throw new Error("Apple answered " + answer.status + ".");
  const json = await answer.json();
  if (json.bundleId !== Deno.env.get("APPLE_BUNDLE_ID")) return null;
  let best: Found | null = null;
  for (const group of json.data ?? []) {
    for (const last of group.lastTransactions ?? []) {
      const info = payload(String(last.signedTransactionInfo ?? ""));
      const productId = String(info.productId ?? "");
      if (!PRODUCTS.includes(productId)) continue;
      // Apple's status: 1 active, 2 expired, 3 payment being retried,
      // 4 payment late but still within grace, 5 revoked (refunded).
      const status = Number(last.status);
      const found: Found = {
        environment,
        originalId: String(last.originalTransactionId ?? info.originalTransactionId ?? ""),
        productId,
        active: status === 1 || status === 4,
        revoked: status === 5,
        expires: typeof info.expiresDate === "number" ? new Date(info.expiresDate).toISOString() : null,
      };
      if (!best || (found.active && !best.active)) best = found;
    }
  }
  return best;
}

Deno.serve(async (request) => {
  const cors = headers(request.headers.get("Origin"));
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: cors });
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (request.method !== "POST") return reply(405, { error: "Use POST." });
  for (const name of ["APPLE_ISSUER_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY", "APPLE_BUNDLE_ID"]) {
    if (!Deno.env.get(name)) return reply(503, { error: "Subscriptions from the app are not switched on yet." });
  }

  try {
    const asUser = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: request.headers.get("Authorization") ?? "" } },
    });
    const { data: who } = await asUser.auth.getUser();
    if (!who?.user) return reply(401, { error: "Sign in first." });
    const service = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    const sent = await request.json().catch(() => ({}));
    let transactionId = String(sent?.transactionId ?? "").trim();
    if (!transactionId) {
      // Looking again at the subscription already recorded for this login.
      const { data: row } = await service.from("user_plans")
        .select("apple_original_id, source, status").eq("user_id", who.user.id).maybeSingle();
      if (!row || row.source !== "apple" || !row.apple_original_id) {
        return reply(200, { active: row?.source === "comped" || (row?.source === "stripe" && (row.status === "active" || row.status === "past_due")) });
      }
      transactionId = row.apple_original_id;
    }
    if (!/^[0-9]{1,40}$/.test(transactionId)) return reply(400, { error: "That is not an Apple transaction id." });

    const token = await appleToken();
    let found = await askApple(transactionId, "Production", token);
    if (!found && Deno.env.get("APPLE_ALLOW_SANDBOX") === "true") found = await askApple(transactionId, "Sandbox", token);
    if (!found || !found.originalId) return reply(200, { active: false });
    // A late payment Apple is still allowing for: good for a few days more, then looked at again.
    if (found.active && (!found.expires || Date.parse(found.expires) < Date.now())) {
      found.expires = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
    }

    // A plan switched on by hand is left alone.
    // So is a website subscription that is running: it is not replaced
    // by an Apple one that has ended.
    const { data: mine } = await service.from("user_plans").select("source, status").eq("user_id", who.user.id).maybeSingle();
    if (mine?.source === "comped") return reply(200, { active: true });
    if (mine?.source === "stripe" && (mine.status === "active" || mine.status === "past_due") && !found.active) return reply(200, { active: true });

    // One subscription opens one login: the login that reported it last.
    if (found.active) {
      await service.from("user_plans").delete().eq("apple_original_id", found.originalId).neq("user_id", who.user.id);
    } else {
      const { data: holder } = await service.from("user_plans")
        .select("user_id").eq("apple_original_id", found.originalId).maybeSingle();
      if (holder && holder.user_id !== who.user.id) return reply(200, { active: false });
    }
    const { error } = await service.from("user_plans").upsert({
      user_id: who.user.id,
      source: "apple",
      status: found.active ? "active" : found.revoked ? "revoked" : "expired",
      stripe_customer_id: null,
      stripe_subscription_id: null,
      apple_original_id: found.originalId,
      apple_environment: found.environment,
      product_id: found.productId,
      expires_at: found.expires,
      checked_at: new Date().toISOString(),
    });
    if (error) throw new Error(error.message);
    return reply(200, { active: found.active, expiresAt: found.expires });
  } catch (problem) {
    return reply(500, { error: problem instanceof Error ? problem.message : "Something went wrong." });
  }
});
