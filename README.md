# SafeTrack: personal safety tracker PWA

**Live demo:** https://farxod-muxiddinov.github.io/safety-tracker-pwa/ (open it on your phone and tap "Add to Home Screen")

An installable Progressive Web App for GPS safety trackers (kids' watches, elderly trackers, car trackers). One codebase runs on Android and iPhone, and everything fits in free tiers.

| Feature | How it works |
|---|---|
| Live map | Leaflet + OpenStreetMap (free, no key). Position, trail, speed and accuracy refresh every 5 s |
| Battery and status | Battery pill turns amber under 40 % and red under 20 %; online/offline indicator |
| SOS alert | Loud siren (Web Audio), vibration, full-screen flashing alert with the last known location and a call button |
| Audio clips | Short Opus clips from the tracker, played in the app (Supabase Storage with signed URLs) |
| Listen In Live | One tap opens the phone dialer with the tracker's SIM number (`tel:` link) |
| Devices | Add, select and remove trackers by name, IMEI (15-digit check) and SIM number |
| Installable / offline shell | Web app manifest + service worker; the UI opens even without network |

The demo runs in **demo mode**: data stays in the browser's localStorage and the tracker is simulated (a walk around Ibadan with battery drain), so anyone can try it without an account.

## Production setup (free tiers)

```
Phone (PWA on Vercel) â”€â”€â–º /api/tracker (Vercel function) â”€â”€â–º Tracker vendor HTTP API
        â”‚                       â”‚  keeps TRACKER_API_KEY server-side,
        â”‚                       â”‚  checks the user owns the IMEI
        â””â”€â”€â–º Supabase: Auth (magic link), profiles, devices, audio_clips, Storage (Opus)
```

1. **Supabase:** create a project, run [`supabase/schema.sql`](supabase/schema.sql). Every table has row-level security, so a user only sees their own devices and clips. An IMEI can belong to one account only, and a new device stays `verified = false` until the user proves possession (the vendor's binding code, or a pairing code sent by SMS to the SIM the vendor has on record). The location proxy serves verified devices only, so nobody can track a stranger by typing their IMEI.
2. **Vercel:** import this repo, set `TRACKER_API_URL`, `TRACKER_API_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`.
3. In `app.js` set `CONFIG.trackerEndpoint = "/api/tracker"`. [`api/tracker.js`](api/tracker.js) normalizes the vendor response to one shape: `{ imei, lat, lng, battery, speedKmh, accuracyM, online, ts }`. Only `normalize()` changes per vendor.

## Files

```
index.html            app shell (login, map, SOS, audio, devices)
styles.css            mobile-first dark UI, phone frame on desktop
app.js                data layer, tracker polling, map, SOS siren, audio, install prompt
sw.js                 service worker (network first, offline fallback)
manifest.webmanifest  install metadata and icons
api/tracker.js        Vercel function: secure proxy to the tracker API
supabase/schema.sql   tables, row-level security, private storage bucket
```

No build step and no framework lock-in: plain HTML, CSS and JavaScript, so the code is easy to read and to hand over.

---
Built by [Farxod Muxiddinov](https://github.com/farxod-muxiddinov) Â· AI automation, Telegram bots and web apps.
