// Local test of the Worker with Google, EIA, CBS, NHTSA, fueleconomy.gov and Gemini replaced by fakes.
import worker, { ungrounded } from "./src/index.js";
const { subtle } = globalThis.crypto;
const kp = await subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const pub = await subtle.exportKey("jwk", kp.publicKey);
const b64 = b => Buffer.from(b).toString("base64url");
async function token(claims, kid = "k1", key = kp.privateKey) {
  const h = b64(JSON.stringify({ alg: "RS256", kid, typ: "JWT" })), p = b64(JSON.stringify(claims));
  const sig = await subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(h + "." + p));
  return h + "." + p + "." + b64(new Uint8Array(sig));
}
const now = Math.floor(Date.now() / 1000), P = "kept-f0749";
const good = { iss: "https://securetoken.google.com/" + P, aud: P, sub: "uid123", iat: now - 10, exp: now + 3000, auth_time: now - 100 };
const calls = [];
globalThis.fetch = async (url, opt = {}) => {
  url = String(url); calls.push(url);
  const J = (o, h = {}) => new Response(JSON.stringify(o), { status: 200, headers: { "Content-Type": "application/json", ...h } });
  if (url.includes("securetoken@system")) return J({ keys: [{ ...pub, kid: "k1", alg: "RS256", use: "sig" }] }, { "Cache-Control": "public, max-age=20000" });
  if (url.includes("api.eia.gov")) return J({ response: { data: url.includes("EPMR") && url.includes("R1Z") ? [{ value: "3.012", period: "2026-11-23", "area-name": "Lower Atlantic" }] : [] } });
  if (url.includes("opendata.cbs.nl")) return J({ value: [{ Perioden: "20261120", BenzineEuro95_1: 1.95, Diesel_2: 1.71 }, { Perioden: "20261125", BenzineEuro95_1: 1.97, Diesel_2: 1.73 }] });
  if (url.includes("fueleconomy.gov/ws/rest/vehicle/menu/model") && url.includes("make=Ford")) return new Response("handshake", { status: 525 });
  if (url.includes("GetModelsForMakeYear/make/Ford/modelyear/2023")) return J({ Results: url.includes("passenger%20car") ? [{ Model_Name: "Mustang" }] : url.includes("truck") ? [{ Model_Name: "F-150" }, { Model_Name: "Ranger" }] : url.includes("mpv") ? [{ Model_Name: "Explorer" }, { Model_Name: "Mustang" }] : [] });
  if (url.includes("fueleconomy.gov/ws/rest/vehicle/menu/model")) return J({ menuItem: [{ text: "Civic 4Dr", value: "Civic 4Dr" }, { text: "Accord", value: "Accord" }] });
  if (url.includes("fueleconomy.gov/ws/rest/vehicle/42")) return J({ atvType: "Hybrid", comb08: "48", fuelType1: "Regular Gasoline", VClass: "Midsize Cars", year: "2022", make: "Toyota", model: "Prius" });
  if (url.includes("vpic.nhtsa.dot.gov")) return J({ Results: [{ ModelYear: "2019", Make: "TOYOTA", Model: "Camry", ErrorCode: "0" }] });
  if (url.includes("api.nhtsa.gov/recalls")) return new Response("down", { status: 503 });
  if (url.includes("/v1beta/models?")) return J({ models: [{ name: "models/gemini-9.9-flash-lite", supportedGenerationMethods: ["generateContent"] }] });
  if (url.includes(":generateContent")) {
    const k = opt.headers && opt.headers["x-goog-api-key"]; if (k !== "gk") return J({ error: { message: "bad key" } });
    return J({ candidates: [{ content: { parts: [{ text: "You made 120 today over 6 hours. Friday is your best day, so plan a longer shift then." }] } }] });
  }
  return new Response("unexpected " + url, { status: 500 });
};
const env = { GEMINI_API_KEY: "gk", EIA_API_KEY: "ek" }, ctx = { waitUntil() {} };
const call = async (body, origin = "https://kept.usebuildflow.io", method = "POST") =>
  worker.fetch(new Request("https://w.example/", { method, headers: { Origin: origin }, body: method === "POST" ? JSON.stringify(body) : undefined }), env, ctx);
let fails = 0; const ok = (n, c, x = "") => { console.log((c ? "PASS " : "FAIL ") + n, x); if (!c) fails++; };
const t = await token(good);
let r = await call({ idToken: t, action: "fuelPrice", country: "US", state: "VA" }); let j = await r.json();
ok("US fuel via sub-region chain", j.petrol === 3.012 && j.area === "Lower Atlantic", JSON.stringify(j));
ok("CORS echoes allowed origin", r.headers.get("Access-Control-Allow-Origin") === "https://kept.usebuildflow.io");
j = await (await call({ idToken: t, action: "fuelPrice", country: "NL" })).json(); ok("NL fuel newest row", j.petrol === 1.97 && j.date === "2026-11-25", JSON.stringify(j));
j = await (await call({ idToken: t, action: "mpg", step: "model", year: "2022", make: "Honda" })).json(); ok("MPG model list", j.items.length === 2 && j.items[0].value === "Civic 4Dr");
j = await (await call({ idToken: t, action: "mpg", step: "model", year: "2023", make: "Ford" })).json(); ok("model list falls back to NHTSA when fueleconomy.gov fails (525)", j.source === "NHTSA" && j.items.map(x => x.value).join() === "Explorer,F-150,Mustang,Ranger", JSON.stringify(j).slice(0, 120));
j = await (await call({ idToken: t, action: "mpg", step: "vehicle", id: "42" })).json(); ok("MPG vehicle", j.mpg === 48 && j.hybrid === true);
j = await (await call({ idToken: t, action: "vin", vin: "4T1B11HK4KU236014" })).json(); ok("VIN decode", j.Make === "TOYOTA");
j = await (await call({ idToken: t, action: "vin", vin: "BAD" })).json(); ok("VIN rejected", /17 letters/.test(j.error));
j = await (await call({ idToken: t, action: "recalls", year: 2019, make: "Toyota", model: "Camry" })).json(); ok("recall outage is an error, not 'no recalls'", /unavailable/.test(j.error || "") && !j.results);
j = await (await call({ idToken: t, action: "brief", stats: { lang: "en", currency: "USD", unit: "mi", today: { net: 120, hours: 6 }, bestWeekday: "Friday", weekday: "Tuesday" } })).json();
ok("AI brief grounded", j.model === "gemini-9.9-flash-lite" && /120/.test(j.text), JSON.stringify(j).slice(0, 120));
ok("AI brief: invented number caught", ungrounded("You made 999 today.", { today: { net: 120 } }) === "the number 999");
// sign-in checks
const bad = async (claims, n, kid, key) => { const jj = await (await call({ idToken: await token(claims, kid, key), action: "vin", vin: "4T1B11HK4KU236014" })).json(); ok(n, jj.error === "Please sign in again", JSON.stringify(jj)); };
await bad({ ...good, exp: now - 5 }, "expired token refused");
await bad({ ...good, aud: "other-project" }, "token for another project refused");
await bad({ ...good, iss: "https://evil" }, "wrong issuer refused");
const kp2 = await subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
await bad(good, "forged signature refused", "k1", kp2.privateKey);
await bad(good, "unknown key id refused", "nope");
j = await (await call({ action: "vin", vin: "4T1B11HK4KU236014" })).json(); ok("no token refused", j.error === "Please sign in again");
r = await call({ idToken: t, action: "vin", vin: "4T1B11HK4KU236014" }, "https://evil.example"); ok("other website refused", r.status === 403);
r = await call(null, "https://kept.usebuildflow.io", "GET"); ok("health check", (await r.json()).status === "ok");
r = await call({ idToken: t, action: "brief", stats: {} }); j = await r.json();
const env2 = { }; r = await worker.fetch(new Request("https://w/", { method: "POST", headers: { Origin: "capacitor://localhost" }, body: JSON.stringify({ idToken: t, action: "brief", stats: {} }) }), env2, ctx);
j = await r.json(); ok("iPhone app origin allowed; no AI key -> NO_AI_KEY", r.headers.get("Access-Control-Allow-Origin") === "capacitor://localhost" && j.error === "NO_AI_KEY");
let lim = 0; for (let i = 0; i < 305; i++) { const jj = await (await call({ idToken: t, action: "mpg", step: "model", year: "2022", make: "Honda" })).json(); if (/Too many/.test(jj.error || "")) lim++; }
ok("rate limit after ~300 an hour", lim > 0 && lim < 30, "limited " + lim);
console.log(fails ? fails + " FAILED" : "ALL PASSED");
