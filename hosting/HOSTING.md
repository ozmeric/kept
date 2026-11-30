# Moving Kept to its own domain on Cloudflare Pages

Today: the app is at `kept.usebuildflow.io` (GitHub Pages). After the move:

| Address | What it serves | Cloudflare Pages project |
|---|---|---|
| `https://<domain>` | The public website (`site/`) | `kept-site` |
| `https://app.<domain>` | The Kept web app (what the phone apps open) | `kept-app` |
| `https://<branch>.kept-app.pages.dev` | A preview of any branch, with test data only | automatic |

Replace `<domain>` with the name you choose. Nothing changes for drivers until step 6.

## Cloudflare now creates these as Workers
If Cloudflare's "Import a repository" makes a Worker (a **Deploy command** box) instead of a Pages project, use:

| | kept-site | kept-app |
|---|---|---|
| Root directory | `/` | `/` |
| Build command | `bash scripts/build-pages.sh site` | `bash scripts/build-pages.sh app` |
| Deploy command | `npx wrangler deploy -c hosting/site.wrangler.jsonc` | `npx wrangler deploy -c hosting/app.wrangler.jsonc` |
| Non-production branch deploy command | `npx wrangler versions upload -c hosting/site.wrangler.jsonc` | `npx wrangler versions upload -c hosting/app.wrangler.jsonc` |
| Build variable | `APP_URL` = `https://app.getkeptapp.net/` | none |

The Worker name in Cloudflare must match `name` in the file (`kept-site`, `kept-app`).

## 1. Domain
Cloudflare dashboard → **Domain Registration → Register Domains** → buy the domain. It is added to your Cloudflare account automatically.

## 2. Website project (`kept-site`)
**Workers & Pages → Create → Pages → Connect to Git** → choose `ozmeric/kept`.
- Project name: `kept-site`
- Production branch: `main`
- Build command: `bash scripts/build-pages.sh site`
- Build output directory: `dist/site`
- Environment variables (Production): `APP_URL` = `https://app.<domain>/`. Later, `PLAY_URL` and `APPSTORE_URL` when the store listings are public.

Then **Custom domains → Set up a custom domain** → `<domain>` (and `www.<domain>`).

## 3. App project (`kept-app`)
Same steps, second project:
- Project name: `kept-app`
- Build command: `bash scripts/build-pages.sh app`
- Build output directory: `dist/app`
- Custom domain: `app.<domain>`

On `main` the build uses the live `config.js`. Every other branch gets a staging config automatically, so previews never touch real accounts.

## 4. Let the new address sign in
- **Firebase console → Authentication → Settings → Authorized domains → Add domain** → `app.<domain>`.
- **Google Cloud console → APIs & Services → Credentials →** the browser key Kept uses → **Website restrictions → Add** `https://app.<domain>/*`.
- In `config.js`, add `liveHosts: ["app.<domain>"]` (protects the live site from a staging config, as on the old address).
- Kept services Worker (`worker/`): `https://app.getkeptapp.net` is already allowed.

## 5. Phone apps
- Android: `android/capacitor.config.json` → `server.url` = `https://app.<domain>`, then a new build and Play release.
- iPhone: the app files are packaged inside the app, so only the services address matters.

## 6. Switch over
1. Open `https://app.<domain>`, sign in, check a few screens.
2. Point the old address at the new one: in the DNS of `usebuildflow.io`, make `kept.usebuildflow.io` redirect to `https://app.<domain>` (Cloudflare **Rules → Redirect Rules**, 301, keep the path).
3. Turn off GitHub Pages for the repo (Settings → Pages) once nothing uses the old address.

## Rollback
Remove the redirect rule. `kept.usebuildflow.io` serves from GitHub Pages again exactly as before; accounts and data are in Firebase either way.
