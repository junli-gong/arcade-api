# Junli’s Arcade API

This Hono service runs on Node.js. MongoDB stores users, revocable sessions and two-player Battleship games. SvelteKit calls this API on the player’s behalf.

Deployed at <https://junli-arcade-api.onrender.com> on Render. Players use it through the [arcade site](https://junli-arcade.onrender.com); `GET /health` reports the database connection.

## Run

Use Node 22.12 or newer. Run `npm ci`, copy `.env.example` to `.env`, and set `MONGODB_URI` to a MongoDB URI that includes the database name. Start the API with `npm start`. It listens on `PORT` (3001 by default). A request to `GET /health` checks the database connection.

The Render Blueprint in this repository configures a Node web service. Set the database connection in Render and allow the service’s outbound addresses in Atlas. Use a database user with read/write access to the project database. The API creates indexes when it starts.

## HTTP contract

POST requests with fields use a JSON object and `Content-Type: application/json`. For operations with no fields, send an empty body or `{}`. Routes accept the fields below. Coordinates are integer column x and row y, both 0–9. For example C7 is `{"x":2,"y":6}`. Game IDs are 24 hexadecimal characters.

Pass the session issued by login as `Authorization: Bearer <token>`. Sessions last 30 days. MongoDB stores a digest of each token and its expiry. Both normalized email and username have unique indexes. Passwords are hashed with bcrypt. A public user object contains only id and username.

| Method and path | Input | Successful response | Other outcomes |
| --- | --- | --- | --- |
| POST /api/auth/signup | email, username, password | 201, {user} | 400 invalid fields, 409 duplicate email or username |
| POST /api/auth/login | email, password | 200, {token, user} | 400 invalid fields, 401 invalid credentials |
| POST /api/auth/logout | session | 200, {loggedOut: true}, session removed | 401 invalid or expired session |
| GET /api/auth/me | session | 200, {user} | 401 unauthenticated |
| GET /api/games | optional session | 200, {waiting, mine, finished}, each a list of summaries | 400 unsupported query |
| POST /api/games | session | 201, {game}, both fleets have been placed | 401 unauthenticated |
| GET /api/games/:id | optional session | 200, {game} filtered for this viewer | 401 guest viewing unfinished game, 403 spectator viewing active game, 404 unknown game |
| POST /api/games/:id/players | session | 201, {game}, creator’s turn | 401 unauthenticated, 404 unknown game, 409 own room or room unavailable |
| POST /api/games/:id/shots | session, x, y | 201, {result, sunk, gameOver, game} | 400 invalid coordinates, 401 unauthenticated, 403 nonparticipant, 404 unknown game, 409 wrong turn, duplicate square or inactive game |

All errors use `{"error":"…"}`. Malformed IDs, JSON, unexpected fields or query parameters return 400. An unknown route returns 404. Unexpected server errors return 500 with a generic message.

## Player views and turns

The creator occupies seat 0 and the second player occupies seat 1. A game summary contains the ID, status, player names, viewer seat (null for spectators), turn, winner, latest shot and update time. Listing games omits boards. Before joining, a signed-in visitor can inspect the waiting room’s summary. Guests can read finished games.

The detail response includes a shots grid for each visible board, the fleet’s public names, lengths and sunk flags. A player sees the coordinates of their own ships. All other viewers see coordinates only for ships that have sunk. The service also applies this rule to finished games and mutation responses. The two boards are created when the room is created, even though the waiting-room response only shows the owner their own board.

Every accepted shot changes the turn unless it ends the game. Joins and shots are conditional on the MongoDB document revision read by the request. Concurrent moves from the same revision can produce one successful write. A conflict returns 409 and the client can refresh. See [game routes](routes/games.js), [player views](lib/game-view.js) and [session handling](routes/auth.js).

## Tests

Run `npm test`. The integration suite starts an isolated MongoDB 8.0.16 process and checks the nine routes, unique indexes, expiry and revocation, conflicting writes, private views and a complete two-player game. The MongoDB test runner can download the database binary on first use. To use an installed or cached binary, set `MONGOMS_SYSTEM_BINARY` to its path.
