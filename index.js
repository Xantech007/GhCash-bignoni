// Cloud Function: lets the Ghana Cash admin panel broadcast a push
// notification to every app install (all devices subscribed to topic "all").
//
// The service-account key is NOT needed here: Cloud Functions already runs
// with your project's credentials, so no secret ever sits in your code.

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");

admin.initializeApp();

// 1) Only these Firebase Auth accounts may send notifications.
const ADMIN_EMAILS = [
  "admin@ghanacash-miner.netlify.app", // <-- change to the email you log in to the admin panel with
];

// 2) Notification taps may only open pages on your own site.
const SITE_HOST = "https://ghanacash-miner.netlify.app"; // <-- change (no https://, no www.)

const CHANNEL_ID = "ghanacash_default"; // must match the channel created in the Android app

exports.sendBroadcast = onCall({ region: "us-central1", maxInstances: 5 }, async (request) => {
  // --- Who is calling? ---
  const email = (request.auth?.token?.email || "").toLowerCase();
  if (!request.auth || !ADMIN_EMAILS.map((e) => e.toLowerCase()).includes(email)) {
    throw new HttpsError("permission-denied", "Admins only.");
  }

  // --- Validate input ---
  const title = String(request.data?.title || "").trim();
  const body = String(request.data?.body || "").trim();
  const url = String(request.data?.url || "").trim();

  if (!title || title.length > 65) {
    throw new HttpsError("invalid-argument", "Title is required (max 65 characters).");
  }
  if (!body || body.length > 240) {
    throw new HttpsError("invalid-argument", "Message is required (max 240 characters).");
  }
  if (url) {
    let u;
    try { u = new URL(url); } catch { throw new HttpsError("invalid-argument", "Link is not a valid URL."); }
    const ownHost = u.hostname === SITE_HOST || u.hostname.endsWith("." + SITE_HOST);
    if (u.protocol !== "https:" || !ownHost) {
      throw new HttpsError("invalid-argument", `Link must be an https:// page on ${SITE_HOST}.`);
    }
  }

  // --- Send to everyone subscribed to the "all" topic ---
  const messageId = await admin.messaging().send({
    topic: "all",
    notification: { title, body },
    data: { url }, // data values must be strings
    android: {
      priority: "high",
      notification: { channelId: CHANNEL_ID },
    },
  });

  return { ok: true, messageId };
});
