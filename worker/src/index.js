// Kept services on Cloudflare Workers: fuel prices, MPG lookup, VIN decode, recalls and the AI brief.
// Replaces the services part of the Apps Script server. (Moving data from the old PIN version still uses Apps Script.)
//
// Who may call it: signed-in Kept drivers only. Each request carries the driver's Firebase sign-in token,
// which is checked here against Google's public keys (no API key needed for that).
//
// Settings (Cloudflare dashboard → the Worker → Settings → Variables and Secrets):
//   GEMINI_API_KEY   secret  the AI brief (AI Studio key); without it the brief is off
//   EIA_API_KEY      secret  US fuel prices (free key from eia.gov); without it US prices are off
//   GEMINI_MODEL     text    optional: models to try, comma separated, in order
//   FIREBASE_PROJECT text    defaults to kept-f0749
//   ALLOWED_ORIGINS  text    optional extra web addresses allowed to call, comma separated
// Optional binding: a Rate Limiting binding named RATE (300 requests per hour per driver), see wrangler.toml.

const BUILT_IN_ORIGINS = ["https://kept.usebuildflow.io", "https://app.getkeptapp.net", "https://getkeptapp.net",
  "capacitor://localhost", "https://localhost", "ionic://localhost"];
const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const json = (data, cors, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...cors } });

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const allowedList = BUILT_IN_ORIGINS.concat(String(env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean));
    const allowed = allowedList.includes(origin) || /^https:\/\/[a-z0-9-]+\.kept-app\.pages\.dev$/.test(origin);   // preview builds
    const cors = { "Access-Control-Allow-Origin": allowed ? origin : allowedList[0], "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400", "Vary": "Origin" };
    if (request.method === "OPTIONS") return new Response(null, { status: allowed ? 204 : 403, headers: cors });
    if (request.method === "GET") return json({ status: "ok", app: "Kept services", v: 1 }, cors);
    if (request.method !== "POST") return json({ error: "POST only" }, cors, 405);
    if (origin && !allowed) return json({ error: "Not allowed" }, cors, 403);
    try {
      const raw = await request.text();
      if (raw.length > 64 * 1024) return json({ error: "Too large" }, cors, 413);
      const body = JSON.parse(raw || "{}");
      const uid = await verifyIdToken(body.idToken, env, ctx);
      if (!uid) return json({ error: "Please sign in again" }, cors);
      if (!(await rateOk(uid, env))) return json({ error: "Too many requests — try again in an hour" }, cors);
      const a = body.action;
      if (a === "fuelPrice") return json(await fuelPrice(body.country, body.state, env, ctx), cors);
      if (a === "mpg")       return json(await mpg(body), cors);
      if (a === "vin")       return json(await vin(body), cors);
      if (a === "recalls")   return json(await recalls(body), cors);
      if (a === "brief")     return json(await brief(body.stats || {}, env, ctx), cors);
      return json({ error: "Unknown action" }, cors);
    } catch (err) {
      return json({ error: String(err && err.message || err) }, cors);
    }
  }
};

// ── small cache on Cloudflare's edge (per data centre) ──
const cacheKey = k => new Request("https://kept-cache.internal/" + encodeURIComponent(k));
async function cacheGet(k) {
  if (typeof caches === "undefined") return memo.get(k) || null;
  const r = await caches.default.match(cacheKey(k)); return r ? r.json() : null;
}
async function cachePut(k, v, seconds, ctx) {
  if (typeof caches === "undefined") { memo.set(k, v); return; }
  const p = caches.default.put(cacheKey(k), new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json", "Cache-Control": "max-age=" + seconds } }));
  if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p;
}
const memo = new Map();

// ── sign-in check: a Firebase ID token is a JWT signed by Google (RS256) ──
const b64url = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
let jwks = null, jwksUntil = 0;
async function googleKeys(force) {
  if (!force && jwks && Date.now() < jwksUntil) return jwks;
  const res = await fetch(JWKS_URL);
  if (!res.ok) throw new Error("Sign-in check unavailable (" + res.status + ")");
  const m = /max-age=(\d+)/.exec(res.headers.get("Cache-Control") || "");
  jwks = (await res.json()).keys || []; jwksUntil = Date.now() + (m ? +m[1] : 3600) * 1000;
  return jwks;
}
export async function verifyIdToken(token, env) {
  try {
    const project = env.FIREBASE_PROJECT || "kept-f0749";
    const parts = String(token || "").split(".");
    if (parts.length !== 3) return null;
    const head = JSON.parse(new TextDecoder().decode(b64url(parts[0])));
    const claims = JSON.parse(new TextDecoder().decode(b64url(parts[1])));
    const now = Math.floor(Date.now() / 1000);
    if (head.alg !== "RS256" || !head.kid) return null;
    if (claims.aud !== project || claims.iss !== "https://securetoken.google.com/" + project) return null;
    if (!(claims.exp > now) || !(claims.iat <= now + 300) || !(claims.auth_time <= now + 300)) return null;
    if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 128) return null;
    let jwk = (await googleKeys()).find(k => k.kid === head.kid);
    if (!jwk) jwk = (await googleKeys(true)).find(k => k.kid === head.kid);       // Google rotated its keys
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
    return ok ? claims.sub : null;
  } catch (x) { return null; }
}

// ── 300 requests per hour per driver (Cloudflare Rate Limiting binding when present, else a per-server count) ──
const counts = new Map();
async function rateOk(uid, env) {
  if (env.RATE && env.RATE.limit) { try { return (await env.RATE.limit({ key: uid })).success; } catch (x) { return true; } }
  const hour = Math.floor(Date.now() / 3600000), k = uid + ":" + hour, n = (counts.get(k) || 0) + 1;
  counts.set(k, n); if (counts.size > 5000) counts.clear();
  return n <= 300;
}

// ── live fuel prices (cached 6 h) ──
const PADD = { "1": "R10", "2": "R20", "3": "R30", "4": "R40", "5": "R50" };
const EIA_STATES = { CA: "SCA", CO: "SCO", FL: "SFL", MA: "SMA", MN: "SMN", NY: "SNY", OH: "SOH", TX: "STX", WA: "SWA" };
const EIA_NAMES = { R1X: "New England", R1Y: "Central Atlantic", R1Z: "Lower Atlantic", R10: "East Coast", R20: "Midwest", R30: "Gulf Coast", R40: "Rocky Mountain",
  R50: "West Coast", R5XCA: "West Coast without California", NUS: "U.S. average", SCA: "California", SCO: "Colorado", SFL: "Florida", SMA: "Massachusetts",
  SMN: "Minnesota", SNY: "New York", SOH: "Ohio", STX: "Texas", SWA: "Washington" };
const EIA_SUB = { CT:"R1X", ME:"R1X", MA:"R1X", NH:"R1X", RI:"R1X", VT:"R1X", DE:"R1Y", DC:"R1Y", MD:"R1Y", NJ:"R1Y", NY:"R1Y", PA:"R1Y",
  FL:"R1Z", GA:"R1Z", NC:"R1Z", SC:"R1Z", VA:"R1Z", WV:"R1Z", AK:"R5XCA", AZ:"R5XCA", HI:"R5XCA", NV:"R5XCA", OR:"R5XCA", WA:"R5XCA" };
const STATE_PADD = { AL:3,AK:5,AZ:5,AR:3,CA:5,CO:4,CT:1,DE:1,DC:1,FL:1,GA:1,HI:5,ID:4,IL:2,IN:2,IA:2,KS:2,KY:2,LA:3,ME:1,MD:1,MA:1,MI:2,MN:2,MS:3,MO:2,MT:4,NE:2,NV:5,NH:1,NJ:1,NM:3,NY:1,NC:1,ND:2,OH:2,OK:2,OR:5,PA:1,RI:1,SC:1,SD:2,TN:2,TX:3,UT:4,VT:1,VA:1,WA:5,WV:1,WI:2,WY:4 };
export async function fuelPrice(country, state, env, ctx) {
  const ck = "fuel_" + country + "_" + (state || "");
  const hit = await cacheGet(ck); if (hit) return hit;
  const r = country === "NL" ? await fuelNL() : country === "US" ? await fuelUS(state, env) : null;
  if (!r) throw new Error("No live fuel source for this country");
  await cachePut(ck, r, 6 * 3600, ctx);
  return r;
}
// public data services (fueleconomy.gov, NHTSA, EIA, CBS) may refuse anonymous requests from cloud servers,
// so every call says who is asking, as Apps Script did automatically
const UA = "Kept/1.0 (+https://getkeptapp.net; support@getkeptapp.net)";
async function getJson(url, what) {
  const res = await fetch(url, { headers: { Accept: "application/json", "User-Agent": UA } });
  if (!res.ok) throw new Error(what + " unavailable (" + res.status + ")");
  return res.json();
}
async function fuelNL() {
  // CBS StatLine open data 80416NED, daily pump prices (no key). CBS ignores $orderby: ask for 30 days, take the newest
  const d = new Date(Date.now() - 30 * 864e5), since = d.toISOString().slice(0, 10).replace(/-/g, "");
  const j = await getJson("https://opendata.cbs.nl/ODataApi/odata/80416NED/TypedDataSet?$filter=" + encodeURIComponent("Perioden ge '" + since + "'"), "CBS");
  const rows = (j.value || []).filter(r => /^\d{8}$/.test(String(r.Perioden))).sort((a, b) => String(a.Perioden) < String(b.Perioden) ? -1 : 1);
  const row = rows[rows.length - 1]; if (!row) throw new Error("CBS: no prices in the last 30 days");
  const pick = re => { for (const k in row) if (re.test(k) && typeof row[k] === "number") return row[k]; return null; };
  const p = String(row.Perioden);
  return { petrol: pick(/euro95|benzine/i), diesel: pick(/diesel/i), unit: "L", currency: "EUR", date: p.slice(0, 4) + "-" + p.slice(4, 6) + "-" + p.slice(6, 8), area: "NL", source: "CBS 80416NED" };
}
async function fuelUS(state, env) {
  const key = env.EIA_API_KEY; if (!key) throw new Error("US fuel prices are not set up yet");
  const chain = [EIA_STATES[state], EIA_SUB[state], STATE_PADD[state] ? PADD[String(STATE_PADD[state])] : null, "NUS"].filter(Boolean);
  const get = async (area, product) => {
    const url = "https://api.eia.gov/v2/petroleum/pri/gnd/data/?api_key=" + encodeURIComponent(key) +
      "&frequency=weekly&data%5B0%5D=value&facets%5Bduoarea%5D%5B%5D=" + area + "&facets%5Bproduct%5D%5B%5D=" + product +
      "&sort%5B0%5D%5Bcolumn%5D=period&sort%5B0%5D%5Bdirection%5D=desc&length=1";
    const res = await fetch(url, { headers: { Accept: "application/json", "User-Agent": UA } }); if (!res.ok) return null;
    const j = await res.json(), d = j.response && j.response.data && j.response.data[0];
    return d ? { v: parseFloat(d.value), period: d.period, name: d["area-name"] } : null;
  };
  for (const area of chain) {
    const [g, d] = await Promise.all([get(area, "EPMR"), get(area, "EPD2D")]);
    if (g || d) return { petrol: g ? g.v : null, diesel: d ? d.v : null, unit: "gal", currency: "USD", date: (g || d).period, area: EIA_NAMES[area] || (g || d).name || area, source: "EIA weekly retail" };
  }
  throw new Error("EIA: no data for " + state);
}

// ── vehicle MPG lookup (fueleconomy.gov, no key) ──
const feg = path => getJson("https://www.fueleconomy.gov/ws/rest/" + path, "fueleconomy.gov");
function menuItems(j) {
  let m = j && j.menuItem; if (!m) return [];
  if (!Array.isArray(m)) m = [m];
  return m.map(x => ({ text: String(x.text), value: String(x.value) }));
}
export async function mpg(b) {
  const q = encodeURIComponent;
  if (b.step === "make")    return { items: menuItems(await feg("vehicle/menu/make?year=" + q(b.year))) };
  if (b.step === "model") {
    try { return { items: menuItems(await feg("vehicle/menu/model?year=" + q(b.year) + "&make=" + q(b.make))) }; }
    catch (err) { const items = await vpicModels(b.year, b.make); if (items.length) return { items, source: "NHTSA" }; throw err; }
  }
  if (b.step === "options") return { items: menuItems(await feg("vehicle/menu/options?year=" + q(b.year) + "&make=" + q(b.make) + "&model=" + q(b.model))) };
  if (b.step === "vehicle") {
    const v = await feg("vehicle/" + q(b.id)), ev = v.atvType === "EV";
    return { mpg: ev ? null : parseFloat(v.comb08), ev, hybrid: /hybrid/i.test(String(v.atvType || "")), kwhPer100mi: ev ? parseFloat(v.combE) : null,
             fuelType: v.fuelType1 || v.fuelType, vclass: v.VClass || "", year: v.year, make: v.make, model: v.model };
  }
  throw new Error("Unknown mpg step");
}

// backup model list: NHTSA vPIC (no key). fueleconomy.gov can refuse Cloudflare's secure connection (HTTP 525),
// so the model dropdown falls back to the same government vehicle database the VIN lookup uses
async function vpicModels(year, make) {
  const y = String(year || ""), m = String(make || "").trim();
  if (!/^(19|20)\d\d$/.test(y) || !m) return [];
  const url = t => "https://vpic.nhtsa.dot.gov/api/vehicles/GetModelsForMakeYear/make/" + encodeURIComponent(m) + "/modelyear/" + y + (t ? "/vehicletype/" + encodeURIComponent(t) : "") + "?format=json";
  const names = j => ((j && j.Results) || []).map(r => String(r.Model_Name || "").trim()).filter(Boolean);
  const types = ["passenger car", "multipurpose passenger vehicle (mpv)", "truck"];
  let list = (await Promise.all(types.map(t => getJson(url(t), "Vehicle database").then(names).catch(() => [])))).flat();
  if (!list.length) list = names(await getJson(url(""), "Vehicle database").catch(() => null));
  return Array.from(new Set(list)).sort((a, b) => a.localeCompare(b)).map(n => ({ text: n, value: n }));
}

// ── VIN decode: NHTSA vPIC (no key); fields returned unchanged, the driver confirms before saving ──
export async function vin(b) {
  const v = String(b.vin || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(v)) throw new Error("VIN must be 17 letters/numbers (no I, O or Q)");
  const r = ((await getJson("https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/" + v + "?format=json", "Vehicle database")).Results || [])[0] || {};
  return { ModelYear: r.ModelYear, Make: r.Make, Model: r.Model, Trim: r.Trim, BodyClass: r.BodyClass, DisplacementL: r.DisplacementL,
           EngineCylinders: r.EngineCylinders, FuelTypePrimary: r.FuelTypePrimary, ElectrificationLevel: r.ElectrificationLevel, ErrorCode: r.ErrorCode, ErrorText: r.ErrorText };
}

// ── safety recalls (NHTSA, no key). Any failure is an error, never "no recalls" ──
export async function recalls(b) {
  const make = String(b.make || "").trim(), model = String(b.model || "").trim(), year = parseInt(b.year, 10);
  if (!make || !model || !(year > 1980)) throw new Error("Year, make and model are needed");
  const j = await getJson("https://api.nhtsa.gov/recalls/recallsByVehicle?make=" + encodeURIComponent(make) + "&model=" + encodeURIComponent(model) + "&modelYear=" + year, "Recall database");
  return { results: (j.results || []).map(r => ({ NHTSACampaignNumber: r.NHTSACampaignNumber, Component: r.Component, Summary: r.Summary, ReportReceivedDate: r.ReportReceivedDate })) };
}

// ── AI brief (Gemini): several models tried in order; an answer with made-up numbers or days is thrown away ──
export async function brief(stats, env, ctx) {
  const key = env.GEMINI_API_KEY; if (!key) throw new Error("NO_AI_KEY");
  const langName = { en: "English", nl: "Dutch", tr: "Turkish" }[stats.lang] || "English";
  const prompt =
    "You are Kept, a coach for gig drivers and couriers. Write today's brief in " + langName + ".\n" +
    "Rules: 2 to 4 short sentences, plain text, no headings, no bullet points, no emojis. " +
    "Only state facts that appear in the data below. Copy numbers exactly as given; do not calculate, round differently or estimate new numbers. " +
    "If a field is missing or null, do not mention that topic. Do not name a weekday unless it is bestWeekday or today's weekday. " +
    "Money is in " + stats.currency + ", distance in " + stats.unit + ". End with one practical suggestion that follows from the data. No tax or legal advice.\n" +
    "Data (JSON): " + JSON.stringify(stats);
  const list = await geminiCandidates(key, env, ctx), t0 = Date.now(), tried = [];
  for (const model of list) {
    if (Date.now() - t0 > 60000) { tried.push("stopped: 60 s used"); break; }
    const t1 = Date.now(); let why = "";
    try {
      const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
        method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.6, maxOutputTokens: 1024 } }) });
      const j = await res.json();
      if (j.error) why = j.error.message || "error";
      const c = j.candidates && j.candidates[0];
      const text = !why && c && c.content && c.content.parts ? c.content.parts.map(p => p.text || "").join("").trim() : "";
      if (!why && (!text || /[`{}]/.test(text) || text.length < 60 || !/[.!?…]["”')]?$/.test(text))) why = "unclear answer";
      if (!why) { const bad = ungrounded(text, stats); if (bad) why = "made up " + bad; }
      const secs = Math.round((Date.now() - t1) / 1000);
      if (!why) {
        await cachePut(secs > 30 ? "gemini_slow_" + model : "gemini_ok", secs > 30 ? 1 : model, 86400, ctx);
        return { text, model, seconds: secs, tried };
      }
      tried.push(model + ": " + String(why).slice(0, 80));
      if (secs > 30) await cachePut("gemini_slow_" + model, 1, 86400, ctx);
    } catch (x) { tried.push(model + ": " + String(x).slice(0, 80)); }
  }
  throw new Error("Gemini: no model gave a usable brief (" + tried.join("; ") + ")");
}
export function ungrounded(text, stats) {
  const vals = [];
  (function walk(v) { if (v == null) return; if (typeof v === "number") vals.push(v); else if (typeof v === "string") { if (/^-?\d+(\.\d+)?$/.test(v)) vals.push(parseFloat(v)); }
    else if (typeof v === "object") Object.keys(v).forEach(k => walk(v[k])); })(stats);
  const nums = String(text).replace(/(\d),(\d{3})/g, "$1$2").match(/\d+(?:\.\d+)?/g) || [];
  for (const s of nums) {
    const n = parseFloat(s);
    if (!vals.some(v => Math.abs(v - n) < 0.005 || Math.round(v) === n || Math.abs(Math.round(v * 10) / 10 - n) < 0.001 || Math.abs(Math.round(v * 100) / 100 - n) < 0.001)) return "the number " + s;
  }
  const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag", "zondag",
    "Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi", "Pazar"];
  const map = { Monday: 0, Tuesday: 1, Wednesday: 2, Thursday: 3, Friday: 4, Saturday: 5, Sunday: 6 }, best = map[stats.bestWeekday], now = map[stats.weekday];
  for (let d = 0; d < days.length; d++) {
    if (new RegExp("(^|[^\\wçğıöşü])" + days[d] + "(lar|s)?([^\\wçğıöşü]|$)", "i").test(text) && d % 7 !== best && d % 7 !== now) return "the day " + days[d];
  }
  return "";
}
async function geminiCandidates(key, env, ctx) {
  let list = String(env.GEMINI_MODEL || "").split(",").map(x => x.trim().replace(/^models\//, "")).filter(Boolean);
  if (!list.length) {
    list = (await cacheGet("gemini_models")) || [];
    if (!list.length) {
      try {
        const j = await (await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", { headers: { "x-goog-api-key": key } })).json();
        list = (j.models || []).map(m => {
          const name = String(m.name || "").replace(/^models\//, ""), mm = name.match(/^gemini-(\d+(?:\.\d+)?)-flash(-lite)?$/);
          return mm && (m.supportedGenerationMethods || []).includes("generateContent") ? { name, score: (mm[2] ? 1000 : 0) + parseFloat(mm[1]) } : null;
        }).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 6).map(x => x.name);
      } catch (x) {}
      for (const a of ["gemini-flash-lite-latest", "gemini-flash-latest"]) if (!list.includes(a)) list.push(a);
      await cachePut("gemini_models", list, 86400, ctx);
    }
  }
  const ok = await cacheGet("gemini_ok");
  if (ok && list.indexOf(ok) > 0) { list.splice(list.indexOf(ok), 1); list.unshift(ok); }
  const slow = await Promise.all(list.map(m => cacheGet("gemini_slow_" + m)));
  return list.filter((m, i) => !slow[i]).concat(list.filter((m, i) => slow[i]));
}
