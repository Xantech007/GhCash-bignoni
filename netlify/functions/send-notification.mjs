// Netlify Function: sends a push notification to every app install
// (all devices subscribed to the FCM topic "all").
// URL once deployed: /.netlify/functions/send-notification
//
// Environment variables (Netlify > Site configuration > Environment variables):
//   SERVICE_ACCOUNT_JSON  (mark as secret) full contents of your NEW Firebase service-account JSON
//   FIREBASE_API_KEY      the apiKey from your admin panel's firebaseConfig
//   ADMIN_EMAILS          comma-separated admin emails, e.g. me@gmail.com
//   SITE_HOST             your website domain, e.g. ghanacash.com (no https://, no www.)

const CHANNEL_ID = "ghanacash_default"; // must match the channel in the Android app

const reply = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });

export default async (request) => {
  if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
  const env = process.env;

  try {
    // 1) Who is calling? Verify their Firebase login token with Google.
    const idToken = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (!idToken) return reply({ error: "Not logged in" }, 401);

    const lookup = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${env.FIREBASE_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!lookup.ok) return reply({ error: "Login expired. Sign in again." }, 401);
    const email = ((await lookup.json()).users?.[0]?.email || "").toLowerCase();
    const admins = (env.ADMIN_EMAILS || "").split(",").map((e) => e.trim().toLowerCase());
    if (!email || !admins.includes(email)) {
      return reply({ error: "This account is not allowed to send notifications" }, 403);
    }

    // 2) Validate input
    const { title = "", body = "", url = "" } = await request.json();
    const t = String(title).trim(), b = String(body).trim(), u = String(url).trim();
    if (!t || t.length > 65) return reply({ error: "Title is required (max 65 characters)" }, 400);
    if (!b || b.length > 240) return reply({ error: "Message is required (max 240 characters)" }, 400);
    if (u) {
      let parsed;
      try { parsed = new URL(u); } catch { return reply({ error: "Link is not a valid URL" }, 400); }
      const own = parsed.hostname === env.SITE_HOST || parsed.hostname.endsWith("." + env.SITE_HOST);
      if (parsed.protocol !== "https:" || !own) {
        return reply({ error: `Link must be an https:// page on ${env.SITE_HOST}` }, 400);
      }
    }

    // 3) Get a Google access token from the service account, then send via FCM
    const sa = JSON.parse(env.SERVICE_ACCOUNT_JSON);
    const accessToken = await getAccessToken(sa);

    const fcm = await fetch(
      `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: {
            topic: "all",
            notification: { title: t, body: b },
            data: { url: u },
            android: { priority: "HIGH", notification: { channel_id: CHANNEL_ID } },
          },
        }),
      }
    );
    const result = await fcm.json();
    if (!fcm.ok) return reply({ error: result.error?.message || "FCM rejected the message" }, 502);
    return reply({ ok: true, messageId: result.name });
  } catch (e) {
    return reply({ error: "Server error: " + e.message }, 500);
  }
};

// ---- Service-account OAuth (signs a JWT with the private key) ----
const b64url = (input) =>
  Buffer.from(typeof input === "string" ? input : new Uint8Array(input))
    .toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function getAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const pem = sa.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const key = await crypto.subtle.importKey(
    "pkcs8", Buffer.from(pem, "base64"),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${header}.${claims}`));

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${header}.${claims}.${b64url(sig)}`,
    }),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error("Could not get Google access token");
  return data.access_token;
}
