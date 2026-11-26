# Running the show

## The firewall problem

On venue wifi a laptop-hosted `http://10.x.x.x:4000` usually fails for one of two
reasons: client isolation (phones on the guest SSID cannot see the laptop at all)
or an egress proxy that blocks plain-HTTP traffic to a private IP. Both go away
if the phones reach the game over a normal `https://` origin on port 443.

Two supported ways to get one.

## Option A — Cloudflare Tunnel (laptop stays the server)

Best when you want the game running on the show laptop and set up in a minute.

```bash
brew install cloudflared     # once
npm run tunnel
```

The script opens the tunnel first, reads the assigned `https://<name>.trycloudflare.com`
address, then boots the server with it as `PUBLIC_BASE_URL`, so the very first QR
code on the big screen already points at the public origin. Nothing is opened on
the venue firewall — `cloudflared` dials outbound over 443.

**Laptop wifi and phone wifi can be different.** That is the whole point. Phones
on guest wifi, staff wifi, or mobile data all open the same `https://…trycloudflare.com`
URL. They never need to reach the laptop's private `10.x` / `192.168.x` address.

Caveats: the free `trycloudflare.com` hostname is random and changes on every
restart, and the tunnel dies with the laptop. For a stable hostname, create a
named tunnel on a domain you control and run `cloudflared tunnel run <name>`.

Stop any other `npm start` / local server first — the tunnel script needs port 4000.

## Option B — Fly.io (always-on, nothing depends on the laptop)

```bash
fly launch --no-deploy          # once, accepts the bundled fly.toml
fly volumes create buzzroom_data --size 1
fly secrets set BUZZROOM_HOST_PIN=<pick-one> PUBLIC_BASE_URL=https://<app>.fly.dev
fly deploy
```

`fly.toml` pins the app to a single always-on machine. That is deliberate: the
game state lives in memory, so a second instance would serve a different show to
half the phones. `/healthz` is the health check. The volume at `/data` holds the
state snapshot, so a redeploy or a crash mid-show restores scores instead of
resetting them.

Render, Railway, or any Docker host works the same way — one instance, a disk for
`BUZZROOM_STATE_FILE`, and websockets enabled.

## Environment variables

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `4000` | `8080` inside the container. |
| `BUZZROOM_HOST_PIN` | `buzzroom` | Admin panel PIN. **Change this before going public** — the server warns on boot if you don't. |
| `BUZZROOM_PLAYER_PIN` | random 4 digits | Leave unset to get a fresh PIN per boot; the host can rotate it live from the admin panel. |
| `PUBLIC_BASE_URL` | auto-detected | The origin QR codes point at. If unset, the server learns it from the first non-local client that connects, so a tunnel works without configuration. |
| `BUZZROOM_PRESENCE_GRACE_MS` | `75000` | How long a team keeps its seat after its phone drops. |
| `BUZZROOM_STATE_FILE` | `./.game-state.json` | Snapshot path. Put this on a volume when deployed. |

Start with `npm run fresh` (or `node server.js --fresh`) to ignore an existing
snapshot and begin a clean show.

## Show-day checklist

1. Set `BUZZROOM_HOST_PIN` to something the audience won't guess.
2. Open `/admin.html` on the host laptop and enter the host PIN.
3. Open `/display.html` on the big screen and click once to unlock audio.
4. In the admin panel, hit **Show Player QR** — that panel carries the player PIN
   and join link. Only the audience QR is on the big screen, so nobody can jump
   into a team seat from a photo of the stage.
5. Configure team count and categories, then start the game.
6. Once every team has joined, hit **Lock Joins**.

## Verifying a build

```bash
npm test             # server flow + PIN gate + reconnect/grace behaviour
npm run test:stage   # headless Chrome pass over the 3D stage, writes screenshots
```
