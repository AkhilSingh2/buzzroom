#!/usr/bin/env bash
# Puts the show on a public https:// origin without touching the venue firewall.
# cloudflared dials OUT over 443, so nothing has to be opened or whitelisted.
#
# Phones do NOT need the laptop's wifi. Guest wifi, corp wifi, or mobile data all
# work — they open the trycloudflare.com URL (or scan the QR that points at it).
set -euo pipefail

cd "$(dirname "$0")/.."

PORT="${PORT:-4000}"
LOG="$(mktemp -t buzzroom-tunnel)"

if ! command -v cloudflared >/dev/null 2>&1; then
  echo "cloudflared is not installed. Run:  brew install cloudflared" >&2
  exit 1
fi

# Free the port if a previous local server is still holding it.
if command -v lsof >/dev/null 2>&1; then
  for pid in $(lsof -tiTCP:"${PORT}" -sTCP:LISTEN 2>/dev/null || true); do
    kill "$pid" 2>/dev/null || true
  done
  sleep 1
fi

cleanup() {
  [[ -n "${TUNNEL_PID:-}" ]] && kill "$TUNNEL_PID" 2>/dev/null || true
  [[ -n "${SERVER_PID:-}" ]] && kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "Opening tunnel…"
cloudflared tunnel --url "http://localhost:${PORT}" --no-autoupdate > "$LOG" 2>&1 &
TUNNEL_PID=$!

PUBLIC_URL=""
for _ in $(seq 1 60); do
  PUBLIC_URL="$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG" | head -1 || true)"
  [[ -n "$PUBLIC_URL" ]] && break
  sleep 1
done

if [[ -z "$PUBLIC_URL" ]]; then
  echo "Tunnel did not come up. Log:" >&2
  cat "$LOG" >&2
  exit 1
fi

echo ""
echo "  ┌──────────────────────────────────────────────────────────┐"
echo "  │  PUBLIC URL (use this on phones — any wifi / mobile data)│"
echo "  │  ${PUBLIC_URL}"
echo "  │                                                          │"
echo "  │  Players:  ${PUBLIC_URL}/player.html"
echo "  │  Audience: ${PUBLIC_URL}/audience.html"
echo "  │  Display:  ${PUBLIC_URL}/display.html"
echo "  │  Admin:    http://localhost:${PORT}/admin.html  (this laptop only)"
echo "  │                                                          │"
echo "  │  Laptop wifi and phone wifi can be different. That is OK.│"
echo "  └──────────────────────────────────────────────────────────┘"
echo ""

# Handing the server its public origin up front means the very first QR code on
# the big screen is already the tunnel URL.
PUBLIC_BASE_URL="$PUBLIC_URL" node server.js "$@" &
SERVER_PID=$!

wait "$SERVER_PID"
