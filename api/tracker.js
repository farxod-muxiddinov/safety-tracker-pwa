// Vercel serverless function: GET /api/tracker?imei=356938035643809
//
// Proxies the tracker vendor's HTTP API so the API key stays on the server,
// checks that the signed-in user owns the IMEI, and normalizes the response
// to one shape for the app:
//   { imei, lat, lng, battery, speedKmh, accuracyM, online, ts }
//
// Env vars (Vercel → Settings → Environment Variables):
//   TRACKER_API_URL   e.g. https://api.vendor.com/v1/devices/{imei}/location
//   TRACKER_API_KEY   vendor key, never sent to the browser
//   SUPABASE_URL, SUPABASE_ANON_KEY   to verify the user's session

const IMEI_RE = /^\d{15}$/;

async function userOwnsImei(req, imei) {
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) return false;
  // RLS on "devices" means this query only returns the caller's own rows, and
  // verified=true means ownership was proven (pairing code to the tracker SIM),
  // not just claimed by typing an IMEI. See supabase/schema.sql.
  const url = `${process.env.SUPABASE_URL}/rest/v1/devices?select=id&imei=eq.${imei}&verified=eq.true`;
  const res = await fetch(url, {
    headers: { apikey: process.env.SUPABASE_ANON_KEY, Authorization: auth },
  });
  if (!res.ok) return false;
  const rows = await res.json();
  return rows.length > 0;
}

// Map the vendor's field names to ours. Adjust once the vendor docs are known.
function normalize(imei, raw) {
  const d = raw.data ?? raw;
  return {
    imei,
    lat: Number(d.lat ?? d.latitude),
    lng: Number(d.lng ?? d.lon ?? d.longitude),
    battery: Number(d.battery ?? d.batteryLevel ?? d.power ?? 0),
    speedKmh: Number(d.speed ?? 0),
    accuracyM: Number(d.accuracy ?? d.radius ?? 0),
    online: Boolean(d.online ?? d.status === "online"),
    ts: new Date(d.timestamp ?? d.gpsTime ?? Date.now()).toISOString(),
  };
}

export default async function handler(req, res) {
  const imei = String(req.query.imei || "");
  if (!IMEI_RE.test(imei)) return res.status(400).json({ error: "invalid imei" });
  if (!(await userOwnsImei(req, imei))) return res.status(403).json({ error: "forbidden" });

  const upstream = await fetch(process.env.TRACKER_API_URL.replace("{imei}", imei), {
    headers: { Authorization: `Bearer ${process.env.TRACKER_API_KEY}`, Accept: "application/json" },
  });
  if (!upstream.ok) return res.status(502).json({ error: `tracker api ${upstream.status}` });

  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json(normalize(imei, await upstream.json()));
}
