# Buzzroom

A party trivia game show for one big screen and a room full of phones. Teams scan a QR code, join from their phones, and play on a 3D game-show stage on the TV while the host runs the show from an admin console.

**[▶ Live demo](https://akhilsingh2.github.io/buzzroom/)**: the real game engine running in your browser with four simulated teams. Press **Play along** to take the fifth seat from a phone-sized controller.

![Reveal screen: who picked what](docs/screenshots/reveal.jpg)

## Features

- **Five views, one server.** Big screen (`/display.html`), team controller (`/player.html`), audience (`/audience.html`), admin console (`/admin.html`) and a lightweight host TV (`/host.html`).
- **3D stage.** A three.js set with a host podium, team desks, animated characters and a Chance Bowl wheel. It falls back to a flat 2D layout when WebGL isn't available (or with `?flat=1`).
- **Two game modes.** In simultaneous rounds every team answers at once and fast correct answers earn a speed bonus. Solo rounds add a hot seat and a buzzer battle with wrong-answer penalties.
- **Chance Bowl and power-ups.** Teams opt in and spin for bonuses, steals, shields, multipliers and freezes. Some power-ups can be banked and fired later from the phone. You edit the cards in the admin console or in `chance-options.json`.
- **Streaks, undo and live score control.** Configurable streak bonuses, one-click undo of the last score change, manual adjustments, renaming and kicking teams, and custom mascots.
- **QR join with PIN gating.** The audience QR code is shown on the big screen, but the team join link and player PIN are only on the admin console, so nobody can take a seat from a photo of the stage. Hosts can lock joins and rotate the PIN mid-show.
- **Audience reactions.** Spectators send hype bursts that float across the big screen.
- **Synthesised audio.** All sound effects are generated with the Web Audio API, so the app ships no sample files.
- **Question bank.** 180 general-knowledge questions across 12 categories, including a pixelated-flag round that sharpens on reveal. Every category has 3 easy, 5 medium and 7 hard questions, and each question carries host-only emcee hints.
- **Offline extras.** `npm run deck` builds a keyboard-driven TV slide deck and a host answer sheet from the same bank, for venues with no reliable Wi-Fi. `finals/lifeline-chits.html` is a printable sheet of lifeline cards.

| Lobby | Answering | Chance Bowl |
| --- | --- | --- |
| ![Lobby](docs/screenshots/lobby.jpg) | ![Answering](docs/screenshots/answering.jpg) | ![Chance Bowl](docs/screenshots/chance-draw.jpg) |
| **Leaderboard** | **Demo: play along** | |
| ![Leaderboard](docs/screenshots/leaderboard.jpg) | ![Demo with phone controller](docs/screenshots/demo-play-along.jpg) | |

## Architecture

```
┌──────────────┐   ┌───────────────┐   ┌──────────────┐   ┌──────────────┐
│ display.html │   │  player.html  │   │ audience.html│   │  admin.html  │
│ three.js set │   │ team phone    │   │ spectators   │   │ host console │
└──────┬───────┘   └───────┬───────┘   └──────┬───────┘   └──────┬───────┘
       │      Socket.IO (websocket, auto-reconnect, state recovery)│
       └───────────────┬───────┴──────────────────┴──────────────┘
                ┌──────▼───────────────────────────────┐
                │ server.js — Express 5 + Socket.IO    │
                │  • authoritative game state machine  │
                │  • rooms: hosts / team:<id> / audience│
                │  • timers, scoring, chance, powerups │
                │  • presence + grace window           │
                │  • debounced JSON snapshot to disk   │
                └──────────────────────────────────────┘
```

- **Server:** `server.js` (Node 20+, Express 5, Socket.IO 4). One process owns the whole show.
- **Clients:** plain HTML, CSS and JavaScript with no framework or build step. `public/js/stage3d.js` is the only ES module. It loads a vendored three.js through an import map.
- **Data:** `questions.json` (the question bank) and `chance-options.json` (Chance Bowl cards).

## Backend and engineering notes

**Authoritative realtime server.** All game logic lives on the server. Clients send intents (`join_team`, `submit_answer`, `press_buzzer`, `chance_vote`, `use_powerup`) and the host sends `host_control` actions. The server validates each one against the current state (`LOBBY → CATEGORY_SELECT → QUESTION_ACTIVE → REVEAL → CHANCE_OPT_IN/CHANCE_DRAW → LEADERBOARD → GAME_OVER`) and broadcasts a fresh `state_update`. Timers run server-side and tick out to every screen, so a slow phone can't buy extra time. A round auto-reveals when every connected team has answered or the clock runs out.

**No answer leakage.** The public state strips `correct` and `hint` from every question. The answer key and emcee copy go only to authenticated hosts, through a private `hosts` room (`host_extras`). The player PIN and join URL are also host-only. The smoke test asserts all of this.

**Reconnect handling for sleeping phones.** Phones lock their screens mid-round. Three layers keep that from costing a team its seat:
1. Socket.IO `connectionStateRecovery` restores rooms, `socket.data` and missed packets after a short drop.
2. Each player has a stable `playerId` in `localStorage`, sent in the handshake `auth`. A reconnecting socket is re-seated on its team automatically, and the server emits `session_restored`.
3. A presence sweep gives a dropped team a grace window (default 75 seconds, `BUZZROOM_PRESENCE_GRACE_MS`) before its seat is released. During that window the team shows as reconnecting, its pending answer still counts, and nobody else can claim the seat.

**Crash-safe state.** Every broadcast schedules a debounced snapshot, written to a temp file and atomically renamed. The snapshot never stores the answer key, only the IDs of used questions. On boot the server restores the scores, teams and position in the show, so a crash or redeploy mid-show doesn't reset the game. `npm run fresh` ignores the snapshot.

**Single-instance by design.** The state is in memory, so the deployment pins to one always-on machine (see `fly.toml`). Horizontal scaling would split the show.

**Demo build.** `npm run build:demo` bundles the unmodified `server.js` for the browser with esbuild and aliases `socket.io`, `express`, `http`, `fs`, `os` and `path` to small in-memory shims in `demo/shims/`. A director script (`demo/director.js`) plays the host and four teams against the real game logic, and the display and phone iframes connect through an in-memory socket bus. The demo is flag-gated by build: none of it is served by `npm start`.

## Run locally

```bash
npm install
npm start                 # http://localhost:4000
```

Then open:

| Screen | URL |
| --- | --- |
| Big screen (TV) | http://localhost:4000/display.html (click once to enable sound) |
| Admin console | http://localhost:4000/admin.html (host PIN: `BUZZROOM_HOST_PIN`, default `buzzroom`) |
| Team phones | Scan **Show Player QR** in the admin console |
| Audience | Scan the QR code on the big screen |

The server prints the player PIN and the LAN URLs on boot. If phones can't reach your laptop because of venue Wi-Fi isolation, see [DEPLOY.md](DEPLOY.md) for a Cloudflare Tunnel or a single-machine Fly.io deploy.

### Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `4000` | |
| `BUZZROOM_HOST_PIN` | `buzzroom` | Admin PIN. Change it before going public. The server warns at boot if you don't. |
| `BUZZROOM_PLAYER_PIN` | random | A new 4-digit PIN each boot, and the host can rotate it live. |
| `PUBLIC_BASE_URL` | auto | The origin that QR codes point at. If it isn't set, the server uses the first public origin a client connects from. |
| `BUZZROOM_PRESENCE_GRACE_MS` | `75000` | How long a dropped team keeps its seat. |
| `BUZZROOM_STATE_FILE` | `./.game-state.json` | Snapshot path. Put it on a volume when deployed. |

### Your own questions

Edit `questions.json`. Each category needs 3 easy, 5 medium and 7 hard questions with four options, a `correct` index and a host `hint`. Visual questions take an `image` (and `pixelate` / `pixelBlocks`), and audio questions take an `audioUrl` pointing at your own clip in `public/`. `npm test` validates the bank.

## Tests

```bash
npm test             # bank validation + socket smoke test + reconnect/grace test
npm run test:stage   # drives headless Chrome through a show, checks the 3D stage, saves screenshots
```

`npm test` boots a throwaway server on a free port with its own snapshot file, then:
- **validate-bank:** checks the category shape, unique IDs, answer indices, hints and that every referenced image exists.
- **smoke-test:** covers PIN gating, name-first joins, one controller per team, exit and rejoin, admin rename, add and kick, mascots, category intro before question, timer pause, adjust and resume, per-team reveal, Chance steal targeting, and banked power-ups.
- **reconnect-test:** confirms that the PIN and join URL stay out of the public state, and that a dropped socket keeps its seat, is flagged as reconnecting, is restored without rejoining, and still has its answer counted. Set `TEST_GRACE_EXPIRY=1` to also wait out the grace window.

`npm run test:stage` needs Chrome. Set `CHROME_PATH` if it isn't in the default macOS location.

## Credits and licences

- Code: MIT, see [LICENSE](LICENSE).
- 3D characters: [Kenney](https://kenney.nl) Mini Characters and Blocky Characters, CC0 1.0. Sources are in [`public/models/LICENSE.txt`](public/models/LICENSE.txt).
- three.js: MIT, vendored in `public/vendor/` with its licence header.
- The flag artwork in `public/media/flags/` is drawn for this project as simple SVGs. National flag designs are public domain.
- All sound effects and background music are synthesised at runtime.
