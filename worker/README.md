# Kept services Worker

Fuel prices, MPG lookup, VIN decode, recalls and the AI brief, on Cloudflare Workers. It replaces those
parts of the Apps Script server. Only signed-in Kept drivers can use it: every request carries the driver's
Firebase sign-in token, which the Worker checks against Google's public keys. The "Kept server" API key in
Apps Script is no longer needed for this.

Moving data from the old PIN version still goes through Apps Script (`apiUrl` in config.js) until that is retired.

## Set it up (about 15 minutes, in Weblina's Cloudflare account)

1. **Workers & Pages → Create → Workers → Import a repository** → GitHub → `ozmeric/kept`.
   - Project name: `kept-services`
   - Root directory: `worker` (Cloudflare may show it as `/worker`; both work). If it was set after the
     first build, start a new build so the Worker is built from this folder.
   - Deploy command: leave the default (`npx wrangler deploy`)
   - Production branch: `main` (after this folder is merged), or `worker` to try it first.
2. **Settings → Variables and Secrets → Add**, type **Secret**:
   - `GEMINI_API_KEY` = the AI Studio key made with keptapp2026@gmail.com
   - `EIA_API_KEY` = the same EIA key that is in Apps Script today (Script properties → `EIA_API_KEY`)
3. **Settings → Domains & Routes → Add → Custom domain** → `api.getkeptapp.net`
   (getkeptapp.net must be active in this Cloudflare account first).
4. Open `https://api.getkeptapp.net` in a browser. It should show `{"status":"ok","app":"Kept services","v":1}`.

## Try it before switching everyone

On a computer or phone where you're signed in to Kept, open once:

    https://kept.usebuildflow.io/?svc=https://api.getkeptapp.net

That browser now uses the Worker. Check fuel price, the model list when adding a car, VIN lookup, recalls
and the AI brief. To go back on that browser: `https://kept.usebuildflow.io/?svc=off`.
Only addresses on getkeptapp.net are accepted, so a link can't send a driver's sign-in anywhere else.

## Switch everyone

In `config.js` add `servicesUrl: "https://api.getkeptapp.net"` and merge. Keep `apiUrl` (the PIN version's data move).
Rollback: remove the `servicesUrl` line; the app goes back to Apps Script.

## Run the tests

    cd worker && node test.mjs

The test replaces Google, EIA, CBS, NHTSA, fueleconomy.gov and Gemini with fakes and checks every service,
the sign-in checks (expired, wrong project, forged, unknown key), the allowed websites and the hourly limit.
