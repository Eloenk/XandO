# XandO

A responsive online X and O game with code-based rooms and live multiplayer. The Node server uses persistent WebSocket connections to push game updates; it does not poll for room state.

## Run locally

Requires Node.js 20 or newer.

```sh
npm install
npm start
```

Open `http://localhost:3000` in two browser windows. Set `PORT` to use a different port.

## Deploy on Railway

Deploy this repository as a Node service or use the included Dockerfile. Railway provides the `PORT` environment variable. Active rooms are held in memory, so keep one running instance.

Classic mode offers 3×3, 8×8, and 10×10 boards; winning lines require 3, 4, and 5 marks. Series mode plays 15 games: five 3×3, five 8×8, then five 10×10, with wins scored across the series. Each turn has a server-enforced 30-second timer; a timeout passes the turn to the opponent. If a player disconnects, they have four minutes to reconnect before the room closes for both players. Explicitly leaving closes the room immediately. Refreshing the page resumes the same seat from the saved room token, retrying automatically through brief connection failures. A shared five-second countdown starts each next game automatically.

If the same room is opened in another tab on the same browser and site, the new tab alerts the active tab and avoids joining again.
