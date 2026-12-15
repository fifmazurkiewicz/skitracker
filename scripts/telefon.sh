#!/usr/bin/env bash
# Uruchamia całą aplikację (PWA + backend Durable Objects) lokalnie i wystawia ją
# przez tunel HTTPS Cloudflare (bez konta), żeby otworzyć ją na telefonie z GPS.
# Nie wymaga konta Cloudflare — dane grup żyją lokalnie (.wrangler/state). Ctrl+C kończy.
set -euo pipefail
cd "$(dirname "$0")/.."

[ -d node_modules ] || npm install

if ! ls public/resorts/*.geojson >/dev/null 2>&1; then
  echo "→ Pobieram trasy z OpenStreetMap (raz, ~1–2 min)…"
  python3 scripts/build_resorts.py szczyrk snow-space-salzburg || echo "  (Overpass przeciążony — spróbuj później: npm run resorts)"
fi

echo "→ Buduję aplikację…"
npm run build >/dev/null

npx wrangler dev --port 8787 >/tmp/skitracker-worker.log 2>&1 &
WORKER=$!
trap 'kill $WORKER 2>/dev/null' EXIT
for _ in $(seq 1 30); do curl -s -o /dev/null http://localhost:8787/ && break; sleep 1; done

echo "→ Otwieram tunel HTTPS…"
npx -y cloudflared tunnel --no-autoupdate --url http://localhost:8787 2>&1 | while IFS= read -r line; do
  url=$(printf '%s' "$line" | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' || true)
  if [ -n "$url" ]; then
    echo
    echo "════════════════════════════════════════════════"
    echo " Otwórz na telefonie (zeskanuj aparatem):"
    echo "   $url"
    npx -y qrcode-terminal "$url"
    echo " Symulacja jazdy po trasie:  $url/?sim=1"
    echo " Ctrl+C — zatrzymanie"
    echo "════════════════════════════════════════════════"
  fi
done
