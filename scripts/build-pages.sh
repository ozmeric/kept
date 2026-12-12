#!/usr/bin/env bash
# Builds what Cloudflare Pages serves. No secrets here: values come from the Pages project's environment variables.
#
#   bash scripts/build-pages.sh site   ->  dist/site  (the public website: kept's landing page, privacy, install guide)
#   bash scripts/build-pages.sh app    ->  dist/app   (the Kept web app the phone apps open)
#
# Environment variables (set in Cloudflare Pages → Settings → Variables):
#   APP_URL         site: where "Open Kept" points (e.g. https://app.example.com/)
#   PLAY_URL        site: Google Play listing, once it is public (empty = "Coming soon")
#   APPSTORE_URL    site: App Store listing, once approved (empty = "Coming soon")
#   CF_PAGES_BRANCH / WORKERS_CI_BRANCH set by Cloudflare (Pages / Workers Builds). On "main" the app gets the live config.js; on any other
#                   branch it gets a staging config (data stays in that browser, purple banner).
set -euo pipefail
cd "$(dirname "$0")/.."
what="${1:-}"
branch="${CF_PAGES_BRANCH:-${WORKERS_CI_BRANCH:-local}}"   # Pages or Workers Builds
rm -rf "dist/$what"
case "$what" in
  site)
    out=dist/site; mkdir -p "$out"
    cp site/index.html "$out/index.html"
    cp privacy.html terms.html delete-account.html android.html android-install.pdf icon-192.png icon-512.png apple-touch-icon.png logo-mark.svg "$out/"
    sed -i 's#\.\./#./#g' "$out/index.html"                      # site/ moves to the root of its own domain
    app="${APP_URL:-https://kept.usebuildflow.io/}"
    sed -i "s#https://kept.usebuildflow.io/#${app}#g" "$out/index.html"
    sed -i "s#playUrl: \"\"#playUrl: \"${PLAY_URL:-}\"#; s#appStoreUrl: \"\"#appStoreUrl: \"${APPSTORE_URL:-}\"#" "$out/index.html"
    cp hosting/_headers "$out/_headers"
    ;;
  app)
    out=dist/app; mkdir -p "$out"
    cp index.html sw.js manifest.json icon-192.png icon-512.png apple-touch-icon.png buildflow-logo.png kept-logo.png logo-mark.svg logo-full.svg privacy.html terms.html delete-account.html "$out/"
    if [ -d data/epa ]; then mkdir -p "$out/data" && cp -r data/epa "$out/data/"; fi      # EPA model + trim/engine MPG lists
    if [ "$branch" = "main" ]; then cp config.js "$out/config.js"
    else echo 'window.KEPT_CONFIG = { apiUrl: "", staging: true };   // preview branch: test data stays in this browser' > "$out/config.js"; fi
    cp hosting/_headers "$out/_headers"
    ;;
  *) echo "usage: build-pages.sh site|app" >&2; exit 1 ;;
esac
echo "built $out (branch: $branch)"
