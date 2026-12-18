// SafeTrack demo PWA.
// Demo mode keeps everything in localStorage and simulates the tracker.
// Production mode (see README): Supabase for auth/profiles/storage and
// /api/tracker (a Vercel function) as a proxy to the tracker HTTP API.

const CONFIG = {
  // Set to "/api/tracker" after deploying to Vercel with TRACKER_API_URL / TRACKER_API_KEY.
  trackerEndpoint: null,
  pollMs: 5000,
  lowBattery: 20,
};

const STORE_KEY = "safetrack.demo.v1";
const $ = (sel) => document.querySelector(sel);

// ---------- Data layer (demo: localStorage) ----------
const seed = {
  user: null,
  selectedId: "dev-1",
  devices: [
    { id: "dev-1", name: "Amara's watch", imei: "356938035643809", sim: "+234 801 234 5678" },
    { id: "dev-2", name: "Car tracker", imei: "359881030314356", sim: "+234 809 876 5432" },
  ],
};

function load() {
  try { return { ...seed, ...JSON.parse(localStorage.getItem(STORE_KEY)) }; }
  catch { return structuredClone(seed); }
}
function save() { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }

const state = load();
const selected = () => state.devices.find((d) => d.id === state.selectedId) || state.devices[0];

// ---------- Tracker source ----------
// Simulated device: a slow random walk around Ibadan with battery drain.
const sim = new Map();
function simulate(device) {
  let s = sim.get(device.id);
  if (!s) {
    const offset = device.id === "dev-2" ? 0.02 : 0;
    s = { lat: 7.3775 + offset, lng: 3.947 - offset, battery: device.id === "dev-2" ? 18 : 86, heading: Math.random() * 6.28 };
    sim.set(device.id, s);
  }
  s.heading += (Math.random() - 0.5) * 0.8;
  const step = 0.00008 + Math.random() * 0.00006; // ~10 m per poll, walking pace
  s.lat += Math.cos(s.heading) * step;
  s.lng += Math.sin(s.heading) * step;
  s.battery = Math.max(3, s.battery - Math.random() * 0.15);
  return {
    imei: device.imei,
    lat: s.lat,
    lng: s.lng,
    battery: Math.round(s.battery),
    speedKmh: Math.round(step * 111000 * 3.6 / (CONFIG.pollMs / 1000)),
    accuracyM: 5 + Math.round(Math.random() * 10),
    online: true,
    ts: new Date().toISOString(),
  };
}

async function fetchPosition(device) {
  if (!CONFIG.trackerEndpoint) return simulate(device);
  const res = await fetch(`${CONFIG.trackerEndpoint}?imei=${encodeURIComponent(device.imei)}`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Tracker API ${res.status}`);
  return res.json(); // normalized by api/tracker.js to the same shape as simulate()
}

// ---------- Map ----------
let map, marker, trail, lastFix = null, pollTimer = null;

function initMap() {
  map = L.map("map", { zoomControl: false, attributionControl: true }).setView([7.3775, 3.947], 16);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap",
  }).addTo(map);
  const icon = L.divIcon({ className: "", html: '<div class="tracker-dot"></div>', iconSize: [22, 22], iconAnchor: [11, 11] });
  marker = L.marker([7.3775, 3.947], { icon }).addTo(map);
  trail = L.polyline([], { color: "#3b82f6", weight: 4, opacity: 0.6 }).addTo(map);
}

function setPill(el, text, cls) {
  el.textContent = text;
  el.className = `pill ${cls}`;
}

async function refresh() {
  const device = selected();
  if (!device) return;
  try {
    const fix = await fetchPosition(device);
    lastFix = fix;
    const ll = [fix.lat, fix.lng];
    marker.setLatLng(ll);
    trail.addLatLng(ll);
    if (!map.getBounds().pad(-0.2).contains(ll)) map.panTo(ll);

    setPill($("#pill-battery"), `🔋 ${fix.battery}%`, fix.battery <= CONFIG.lowBattery ? "bad" : fix.battery <= 40 ? "warn" : "ok");
    setPill($("#pill-online"), fix.online ? "● Online" : "● Offline", fix.online ? "ok" : "bad");
    $("#stat-time").textContent = new Date(fix.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    $("#stat-speed").textContent = `${fix.speedKmh} km/h`;
    $("#stat-acc").textContent = `±${fix.accuracyM} m`;
  } catch (err) {
    setPill($("#pill-online"), "● No data", "bad");
    console.warn(err);
  }
}

function startPolling() {
  clearInterval(pollTimer);
  trail.setLatLngs([]);
  refresh();
  pollTimer = setInterval(refresh, CONFIG.pollMs);
}

// ---------- Device header + call links ----------
function telHref(sim) { return `tel:${sim.replace(/[^\d+]/g, "")}`; }

function renderHeader() {
  const d = selected();
  $("#device-name").textContent = d ? d.name : "No device";
  $("#device-label").textContent = d ? `IMEI ${d.imei}` : "Add a tracker";
  $("#listen-btn").href = d ? telHref(d.sim) : "#";
  $("#sos-call").href = d ? telHref(d.sim) : "#";
}

// ---------- Devices screen ----------
function renderDevices() {
  const ul = $("#device-list");
  ul.replaceChildren();
  for (const d of state.devices) {
    const li = document.createElement("li");
    if (d.id === state.selectedId) li.classList.add("selected");
    const info = document.createElement("div");
    info.className = "grow";
    const name = document.createElement("strong");
    name.textContent = d.name;
    const meta = document.createElement("span");
    meta.className = "tiny muted";
    meta.textContent = `IMEI ${d.imei} · SIM ${d.sim}`;
    info.append(name, meta);

    const pick = document.createElement("button");
    pick.className = "icon-btn";
    pick.type = "button";
    pick.title = "Track this device";
    pick.setAttribute("aria-label", `Track ${d.name}`);
    pick.textContent = "📍";
    pick.onclick = () => { state.selectedId = d.id; save(); renderAll(); startPolling(); showTab("map"); };

    const del = document.createElement("button");
    del.className = "icon-btn ghost";
    del.type = "button";
    del.title = "Remove";
    del.setAttribute("aria-label", `Remove ${d.name}`);
    del.textContent = "🗑️";
    del.onclick = () => {
      if (!confirm(`Remove ${d.name}?`)) return;
      state.devices = state.devices.filter((x) => x.id !== d.id);
      if (state.selectedId === d.id) state.selectedId = state.devices[0]?.id ?? null;
      save(); renderAll(); startPolling();
    };
    li.append(info, pick, del);
    ul.append(li);
  }
}

$("#device-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const device = {
    id: `dev-${Date.now()}`,
    name: $("#d-name").value.trim(),
    imei: $("#d-imei").value.trim(),
    sim: $("#d-sim").value.trim(),
  };
  state.devices.push(device);
  state.selectedId = device.id;
  save();
  e.target.reset();
  renderAll();
  startPolling();
});

// ---------- Audio clips ----------
// Demo clips are generated in the browser. In production they are short Opus
// files in Supabase Storage, played with signed URLs: <audio src="...opus">.
function makeClip(seconds, freq) {
  const rate = 16000, n = rate * seconds;
  const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const voice = Math.sin(2 * Math.PI * freq * t) * (0.5 + 0.5 * Math.sin(2 * Math.PI * 3 * t));
    const noise = (Math.random() - 0.5) * 0.25;
    v.setInt16(44 + i * 2, (voice * 0.35 + noise) * 0x7fff, true);
  }
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}

const clips = [
  { title: "SOS voice note", when: "Today, 09:42", seconds: 6, freq: 220 },
  { title: "Ambient check-in", when: "Today, 08:15", seconds: 4, freq: 180 },
  { title: "Low battery report", when: "Yesterday, 21:03", seconds: 3, freq: 260 },
];
let player = null;

function renderClips() {
  const ul = $("#clip-list");
  ul.replaceChildren();
  clips.forEach((c) => {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.className = "icon-btn";
    btn.type = "button";
    btn.textContent = "▶";
    btn.setAttribute("aria-label", `Play ${c.title}`);
    btn.onclick = () => {
      if (player && player.dataset.title === c.title && !player.paused) { player.pause(); btn.textContent = "▶"; return; }
      if (player) player.pause();
      ul.querySelectorAll(".icon-btn").forEach((b) => (b.textContent = "▶"));
      c.url ||= makeClip(c.seconds, c.freq);
      player = new Audio(c.url);
      player.dataset.title = c.title;
      player.onended = () => (btn.textContent = "▶");
      player.play();
      btn.textContent = "⏸";
    };
    const info = document.createElement("div");
    info.className = "grow";
    const t = document.createElement("strong");
    t.textContent = c.title;
    const m = document.createElement("span");
    m.className = "tiny muted";
    m.textContent = `${c.when} · ${c.seconds}s · Opus`;
    info.append(t, m);
    li.append(btn, info);
    ul.append(li);
  });
}

// ---------- SOS ----------
let siren = null;

function startSiren() {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "square";
  gain.gain.value = 0.6;
  osc.connect(gain).connect(ctx.destination);
  const now = ctx.currentTime;
  for (let i = 0; i < 120; i++) {           // ~2 minutes of up/down sweep
    osc.frequency.setValueAtTime(700, now + i);
    osc.frequency.linearRampToValueAtTime(1500, now + i + 0.5);
    osc.frequency.linearRampToValueAtTime(700, now + i + 1);
  }
  osc.start();
  siren = { ctx, osc };
  navigator.vibrate?.([600, 200, 600, 200, 600, 200, 600]);
}

function stopSiren() {
  if (!siren) return;
  siren.osc.stop();
  siren.ctx.close();
  siren = null;
  navigator.vibrate?.(0);
}

$("#sos-btn").addEventListener("click", () => {
  const d = selected();
  $("#sos-device").textContent = d ? `${d.name} · SIM ${d.sim}` : "";
  $("#sos-where").textContent = lastFix
    ? `Last location: ${lastFix.lat.toFixed(5)}, ${lastFix.lng.toFixed(5)} · battery ${lastFix.battery}%`
    : "Waiting for location…";
  $("#sos-alert").hidden = false;
  startSiren();
  document.documentElement.requestFullscreen?.().catch(() => {});
});

$("#sos-stop").addEventListener("click", () => {
  stopSiren();
  $("#sos-alert").hidden = true;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
});

// ---------- Tabs ----------
function showTab(name) {
  document.querySelectorAll("#app > .screen").forEach((s) => s.classList.toggle("active", s.id === `screen-${name}`));
  document.querySelectorAll(".tabbar button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  if (name === "map") setTimeout(() => map.invalidateSize(), 50);
}
document.querySelectorAll(".tabbar button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));

// ---------- Auth (demo) ----------
function enterApp(email) {
  state.user = { email };
  save();
  $("#screen-login").classList.remove("active");
  $("#app").hidden = false;
  if (!map) initMap();
  renderAll();
  showTab("map");
  startPolling();
}

$("#login-form").addEventListener("submit", (e) => {
  e.preventDefault();
  // Production: supabase.auth.signInWithOtp({ email }) sends a magic link.
  enterApp($("#email").value.trim());
});
$("#demo-login").addEventListener("click", () => enterApp("demo@safetrack.app"));
$("#logout").addEventListener("click", () => {
  state.user = null;
  save();
  clearInterval(pollTimer);
  $("#app").hidden = true;
  $("#screen-login").classList.add("active");
});

function renderAll() {
  renderHeader();
  renderDevices();
  renderClips();
}

// ---------- PWA: service worker + install prompt ----------
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(console.warn));
}
let deferredPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPrompt = e;
  $("#install-banner").hidden = false;
});
$("#install-btn").addEventListener("click", async () => {
  $("#install-banner").hidden = true;
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
});

if (state.user) enterApp(state.user.email);
