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

Board sizes are 3×3, 8×8, and 10×10; winning lines require 3, 4, and 5 marks respectively. A shared five-second countdown starts each next round automatically and scores carry across rounds.

Use **Copy invite link** to share a direct room link. If the same room is already open in another tab on the same browser and site, the new tab alerts the active tab and avoids joining again.
