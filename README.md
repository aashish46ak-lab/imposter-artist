# Imposter Artist

A multiplayer drawing-deduction party game for mobile and PC browsers.

## How it works

1. Enter a username.
2. Create a room, or join with a room code / invite link.
3. Chat in the lobby while friends join.
4. Host presses **Start Game** (minimum 3 players; bots can be added for testing).
5. Everyone receives a secret word. The imposter receives a different, related word.
6. One shared canvas: players draw **one stroke per turn** with a pencil color they choose themselves. Lifting the pointer passes the turn. A prominent **130-second timer** counts down (badge + progress bar + top timer), and drawing automatically ends when it reaches zero.
7. Discussion phase: inspect the final canvas, use text/voice chat, then vote for the suspicious artist.
8. Scoring:
   - Imposter caught alone at the top: imposter 0 escape points, correct voters +120.
   - Imposter tied at the top: imposter +60, correct voters +60.
   - Imposter second-highest: imposter +90, correct voters +50.
   - Imposter escapes: imposter +150, correct voters +25.
   - Every participant who drew a stroke gets +10.
9. Host starts the next round or returns to the lobby.

## Run locally

```bash
npm install
npm start
```

Open <http://localhost:3000> in the browser. The server also listens on LAN addresses printed in the terminal, so phones on the same Wi-Fi can open the LAN URL.

> Voice/video chat needs a secure context: `localhost` or HTTPS. Plain HTTP on a LAN IP may block microphone/camera access in some browsers.

## Fast automated test

Start a short-timer server in one terminal:

```bash
WORD_SECONDS=2 DRAW_SECONDS=12 DISCUSSION_SECONDS=10 TURN_SECONDS=4 PORT=3001 npm start
```

In another terminal:

```bash
SERVER_URL=http://localhost:3001 npm test
```

## Publish

Deploy `server.js` as a long-running Node service (Render, Railway, Fly.io, a VPS, etc.) with:

- Start command: `npm start`
- Port: the platform-provided `PORT` environment variable
- Public HTTPS URL

The room invite link is generated from the current origin, for example `https://your-game.example/?room=ABCD`, so no code change is needed after deployment.

Optional TURN server for restrictive NATs can be added later in `public/app.js` (`iceServers`) if some distant players cannot connect by voice.

## Features

- Guide screen, username saved locally
- Create room + 4-character code + copyable invite link
- Lobby and in-game text chat
- WebRTC voice + camera call in the room, camera on/off, mute/unmute, speaking indicators
- Mobile touch + mouse drawing
- Player-chosen pencil colors (preset swatches + custom color picker)
- Shared canvas, one stroke per turn, prominent 130-second timer that auto-ends drawing
- Discussion voting, scoreboard, replay strokes
- Optional test bots in the lobby
