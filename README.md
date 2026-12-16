# Junli’s Arcade API

This Hono/Node service manages accounts, Battleship, and live Liar’s Dice. MongoDB stores users, revocable sessions, every Liar’s Dice state change, and completed results. The SvelteKit site calls its HTTP endpoints on a player's behalf. Browsers connect directly to `/ws` for live updates.

Project 4 uses the `project4` branch, a new Render service, and a separate `arcade4` Atlas database. The Project 3 service is independent.

Live API: <https://junli-arcade4-api.onrender.com> · Live site: <https://junli-arcade4.onrender.com/games/liars-dice>

## Run locally

Use Node 22.12 or newer. Run `npm ci`, copy `.env.example` to `.env`, and set `MONGODB_URI`, `TICKET_SECRET`, and `SITE_ORIGIN`. The URI must select the intended database. Run `npm start`; the default port is 3001. `GET /health` checks MongoDB.

For the complete stack, run `node scripts/preview.mjs` from the parent `project4` directory. This starts a disposable local database, API, and built site on ports 5613 and 5174. Run `node scripts/demo-accounts.mjs` once to create three local players. Their credentials stay in gitignored `.local/demo-accounts.json`.

GitHub sign-in also needs `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `GITHUB_REDIRECT_URI`. Use separate OAuth apps for local and production callbacks. The site receives the same client ID and redirect URI, but **never** the client secret.

## Liar’s Dice rules

Three to six players start with five private dice each. The creator plays first. Each new round rerolls all surviving dice. Ones count as wild, but bids name only faces 2–6. A higher bid has a larger quantity, or the same quantity and a larger face; quantity cannot exceed all dice in play. On a challenge, everyone sees that round's dice. If enough dice match, the challenger loses one; otherwise the bidder loses one. The loser starts the next round if still playing. The last surviving player wins. There is no calza or palifico rule.

An offline player gets a 30-second grace period when it is their turn. Rejoining cancels it. If it expires, that player forfeits all remaining dice, the others reroll, and the next surviving seat plays. If only one player still has dice, the game finishes.

All rules run on the server through the published `@junli-gong/arcade-core` package. This service serializes actions by room and writes each accepted change using a MongoDB revision check. On restart, it reloads game state and any saved grace deadline. The in-memory connection and one-use ticket maps assume **one API instance**; horizontal scaling would need shared coordination.

## HTTP endpoints

JSON input uses `Content-Type: application/json`. Mutations without fields accept `{}`. Errors use `{ "error": "…" }`. Pass a login token as `Authorization: Bearer <token>`. Browser code cannot read the token; SvelteKit keeps it in an HttpOnly cookie and forwards it to the API.

| Method and path | Purpose |
| --- | --- |
| `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` | Password accounts and revocable sessions |
| `POST /api/auth/github` | Server-side code exchange and login |
| `POST /api/auth/tickets` | Signed, one-use socket ticket valid for 30 seconds |
| `GET /api/dice-games` | Waiting, personal, and finished room summaries |
| `POST /api/dice-games` | Create a waiting room |
| `GET /api/dice-games/:id` | Public summary without current private dice |
| `POST /api/dice-games/:id/players` | Join while waiting; `409` after start or when full |
| `GET /api/high-scores` | Top 50 players by completed wins |
| `GET /api/games`, `POST /api/games`, `GET /api/games/:id`, `POST /api/games/:id/players`, `POST /api/games/:id/shots` | Existing Battleship game |

The HTTP dice summary contains names, dice counts, the current bid, and the last **revealed** round, never current private faces. Only a room member may join its socket. Starting requires at least three **online** members.

## WebSocket protocol

Open `wss://<api-host>/ws` or `ws://` locally. The handshake checks the site's `Origin`. Every frame is a JSON object shaped `{ "type": "…", "payload": { … } }`, at most 1 KB. Authenticate within five seconds, then join a room. Unknown types, malformed payloads, and extra fields are rejected.

| Client `type` | `payload` | Rule |
| --- | --- | --- |
| `auth` | `{ "ticket": "…" }` | First message; invalid ticket closes with 4001 |
| `join` | `{ "gameId": "24-character hex ID" }` | Existing member only |
| `start` | `{}` | Waiting room and three online members |
| `bid` | `{ "quantity": 2, "face": 5 }` | Current turn and a strictly higher legal bid |
| `challenge` | `{}` | Current turn and a preceding bid |

| Server `type` | `payload` |
| --- | --- |
| `ready` | Authenticated public user |
| `state` | Complete state for **this** member: own dice, everyone else's count, turn, bid, presence, deadline, revision, and previous reveal |
| `event` | `start`, `bid`, `reveal`, `forfeit`, or `gameOver` announcement |
| `error` | `{ "code": "…", "message": "…" }` for this connection only |

On challenge, the `reveal` event exposes that round's dice to all members. The next round's state again exposes only each player's own dice. Closing a tab updates presence immediately. A ping every 25 seconds detects silent connection loss; two missed pongs close the socket. These pings occur only on active connections and are not Render keep-alive requests. Reconnection needs a **new** ticket and receives a fresh private view after `join`.

## GitHub account linking

The site creates and checks a random OAuth `state` before this API receives the one-time code. The API exchanges the code with GitHub on the server, fetches the GitHub user and verified primary email, then discards the access token. It finds an account by GitHub ID first. If a password account has the same verified primary email, it links the GitHub ID and both login methods continue to work. An unverified or non-primary email cannot grant access to an existing account. New GitHub users get their login as a username, with a numeric suffix if needed. GitHub and password login issue the same kind of session and socket ticket.

## Deployment and verification

`render.yaml` describes a **new** free web service on the `project4` branch. Configure `MONGODB_URI` for `arcade4`, `TICKET_SECRET`, `SITE_ORIGIN`, and the three GitHub OAuth values in Render. Use a database account restricted to `readWrite@arcade4`. The frontend is a second service. Do not schedule requests to prevent Render sleep; the site load wakes the API.

Run `npm test`. The suite uses isolated MongoDB and real WebSocket clients. It covers legacy Battleship, private views, three-player turns, invalid messages, ticket replay and expiry, disconnected-turn forfeits, room isolation, reconnects, late-join conflicts, and verified-email OAuth linking.
