import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname, join, normalize} from 'node:path';
import {randomBytes, randomInt} from 'node:crypto';
import {WebSocketServer, WebSocket} from 'ws';

const rooms = new Map();
const port = Number(process.env.PORT || 3000);
const root = process.cwd();
const TURN_MS = 30000;
const DISCONNECT_MS = 4 * 60 * 1000;
const SERIES_SIZES = [3, 8, 10];
const SERIES_GAMES_PER_SIZE = 5;
const SERIES_TOTAL_GAMES = SERIES_SIZES.length * SERIES_GAMES_PER_SIZE;
const winLength = n => n === 3 ? 3 : Math.ceil(n / 2);
const emptyBoard = n => Array(n * n).fill('');
const token = (bytes = 24) => randomBytes(bytes).toString('hex');
const sendJSON = (res, status, value) => {
  res.writeHead(status, {'content-type':'application/json; charset=utf-8', 'cache-control':'no-store'});
  res.end(JSON.stringify(value));
};
const snapshot = (room, player, sessionToken) => ({
  code:room.code, size:room.size, mode:room.mode, gameNumber:room.gameNumber, totalGames:room.totalGames,
  seriesWinner:room.seriesWinner, winLength:winLength(room.size), board:room.board,
  turn:room.turn, status:room.status, winner:room.winner, winningLine:room.winningLine,
  scores:room.scores, lineAnimEndsAt:room.lineAnimEndsAt, roundEndsAt:room.roundEndsAt,
  turnEndsAt:room.turnEndsAt, lastTimeoutPlayer:room.lastTimeoutPlayer, lastTimeoutAt:room.lastTimeoutAt,
  players:room.players.map((p, seat) => p ? {name:p.name, connected:[...room.clients].some(client => client.player === seat && client.readyState === WebSocket.OPEN)} : null),
  closedBy:room.closedBy || null,
  closedAt:room.closedAt || null,
  ...(player === undefined ? {} : {player}), ...(sessionToken ? {token:sessionToken} : {})
});
const fail = (res, status, error) => sendJSON(res, status, {error});

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 65536) throw Error('Request body too large.'); }
  try { return JSON.parse(raw || '{}'); } catch { return {}; }
}
function cleanName(value) { return String(value || '').trim().slice(0, 20); }
function winningCells(board, size, index, mark) {
  const row = Math.floor(index / size), col = index % size;
  for (const [dy, dx] of [[1,0],[0,1],[1,1],[1,-1]]) {
    let count = 1;
    for (const sign of [-1,1]) {
      let y = row + dy * sign, x = col + dx * sign;
      while (y >= 0 && y < size && x >= 0 && x < size && board[y * size + x] === mark) {
        count++; y += dy * sign; x += dx * sign;
      }
    }
    if (count >= winLength(size)) {
      let y = row, x = col;
      while (y - dy >= 0 && y - dy < size && x - dx >= 0 && x - dx < size && board[(y-dy)*size+x-dx] === mark) { y -= dy; x -= dx; }
      const cells = [];
      while (y >= 0 && y < size && x >= 0 && x < size && board[y*size+x] === mark) { cells.push(y*size+x); y += dy; x += dx; }
      return cells;
    }
  }
  return null;
}
function playerFor(room, sessionToken) { return room.players.findIndex(p => Boolean(sessionToken) && p?.token === sessionToken); }
function stopTurnTimer(room) { clearTimeout(room.turnTimer); room.turnTimer = null; }
function startTurnTimer(room) {
  stopTurnTimer(room);
  if (room.status !== 'playing') { room.turnEndsAt = null; return; }
  room.turnEndsAt = Date.now() + TURN_MS;
  const deadline = room.turnEndsAt;
  room.turnTimer = setTimeout(() => {
    if (room.status !== 'playing' || room.turnEndsAt !== deadline) return;
    passExpiredTurn(room);
  }, TURN_MS);
}
function passExpiredTurn(room) {
  if (room.status !== 'playing' || !room.turnEndsAt || Date.now() < room.turnEndsAt) return false;
  stopTurnTimer(room);
  room.lastTimeoutPlayer = room.turn;
  room.lastTimeoutAt = Date.now();
  room.turn = 1 - room.turn;
  startTurnTimer(room);
  broadcast(room);
  return true;
}
function broadcast(room, except = null) {
  for (const client of room.clients) if (client.readyState === WebSocket.OPEN) {
    if (client === except) continue;
    client.send(JSON.stringify(snapshot(room, client.player)));
  }
}
function closeRoom(room, closedBy = null) {
  if (room.status === 'closed') return;
  stopTurnTimer(room);
  for (const timer of room.disconnectTimers) clearTimeout(timer);
  room.disconnectTimers = [null, null];
  room.status = 'closed'; room.closedBy = closedBy; room.closedAt = Date.now();
  broadcast(room);
}
function startDisconnectTimeout(room, seat) {
  clearTimeout(room.disconnectTimers[seat]);
  broadcast(room);
  room.disconnectTimers[seat] = setTimeout(() => {
    const stillConnected = [...room.clients].some(client => client.player === seat && client.readyState === WebSocket.OPEN);
    if (!stillConnected && room.status !== 'closed') closeRoom(room, null);
  }, DISCONNECT_MS);
}
async function handleAPI(req, res, path) {
  if (req.method !== 'POST') return fail(res, 405, 'Use POST.');
  let data;
  try { data = await readBody(req); } catch (error) { return fail(res, 413, error.message); }
  if (path === '/api/create') {
    const name = cleanName(data.name);
    if (!name) return fail(res, 400, 'Enter your username to create a room.');
    const mode = data.mode === 'series' ? 'series' : 'classic';
    const size = mode === 'series' ? 3 : Number(data.size);
    if (mode === 'classic' && ![3,8,10].includes(size)) return fail(res, 400, 'Choose a board size of 3, 8, or 10.');
    let code; do { code = token(3).toUpperCase(); } while (rooms.has(code));
    const playerToken = token();
    const room = {code,size,mode,gameNumber:1,totalGames:mode==='series'?SERIES_TOTAL_GAMES:1,seriesWinner:null,board:emptyBoard(size),turn:randomInt(0,2),status:'waiting',winner:null,winningLine:null,scores:[0,0],lineAnimEndsAt:null,roundEndsAt:null,turnEndsAt:null,lastTimeoutPlayer:null,lastTimeoutAt:null,turnTimer:null,
      players:[{token:playerToken,name},null],clients:new Set(),disconnectTimers:[null,null],closedBy:null,closedAt:null};
    rooms.set(code, room);
    return sendJSON(res, 200, snapshot(room, 0, playerToken));
  }

  const code = String(data.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) return fail(res, 400, 'Enter the six-character room code.');
  const room = rooms.get(code);
  if (!room) return fail(res, 404, 'Room not found. Check the code and try again.');

  if (path === '/api/join') {
    const seat = playerFor(room, data.token);
    if (seat >= 0) return sendJSON(res, 200, snapshot(room, seat, room.players[seat].token));
    if (room.status === 'closed') return fail(res, 410, 'This room has been closed.');
    const name = cleanName(data.name);
    if (!name) return fail(res, 400, 'Enter your username to join a room.');
    if (room.players[1]) return fail(res, 409, 'This room already has two players.');
    const playerToken = token();
    room.players[1] = {token:playerToken,name}; room.status = 'playing'; startTurnTimer(room);
    broadcast(room);
    return sendJSON(res, 200, snapshot(room, 1, playerToken));
  }

  const player = playerFor(room, data.token);
  if (player < 0) return fail(res, 403, 'You are not a player in this room.');
  if (path === '/api/leave') {
    closeRoom(room, room.players[player].name);
    return sendJSON(res, 200, snapshot(room, player));
  }
  if (path === '/api/replay') {
    if (room.status !== 'series-finished' || room.mode !== 'series') return fail(res, 409, 'The series is not ready to replay.');
    room.gameNumber=1; room.size=SERIES_SIZES[0]; room.board=emptyBoard(room.size); room.turn=randomInt(0,2);
    room.status='playing'; room.winner=null; room.winningLine=null; room.scores=[0,0]; room.seriesWinner=null;
    room.lineAnimEndsAt=null; room.roundEndsAt=null; room.lastTimeoutPlayer=null; room.lastTimeoutAt=null;
    startTurnTimer(room); broadcast(room);
    return sendJSON(res, 200, snapshot(room, player));
  }
  if (path === '/api/move') {
    const index = Number(data.index);
    if (room.status === 'closed') return fail(res, 410, 'This room has been closed.');
    if (room.status !== 'playing') return fail(res, 409, 'Waiting for the other player to join.');
    passExpiredTurn(room);
    if (player !== room.turn) return fail(res, 409, 'Wait for your turn.');
    if (!Number.isInteger(index) || index < 0 || index >= room.board.length || room.board[index]) return fail(res, 409, 'That square is not available.');
    const mark = player === 0 ? 'X' : 'O'; room.board[index] = mark;
    const line = winningCells(room.board, room.size, index, mark);
    if (line) { stopTurnTimer(room); room.turnEndsAt=null; room.status='finished'; room.winner=player; room.winningLine=line; room.scores[player]++; room.lineAnimEndsAt=Date.now()+1400; room.roundEndsAt=room.lineAnimEndsAt+5000; }
    else if (room.board.every(Boolean)) { stopTurnTimer(room); room.turnEndsAt=null; room.status='finished'; room.winner='draw'; room.lineAnimEndsAt=null; room.roundEndsAt=Date.now()+5000; }
    else { room.turn = 1 - player; startTurnTimer(room); }
    broadcast(room);
    return sendJSON(res, 200, snapshot(room, player));
  }
  if (path === '/api/reset') {
    if (room.status === 'closed') return fail(res, 410, 'This room has been closed.');
    if (room.status !== 'finished' || Date.now() < room.roundEndsAt) return fail(res, 409, 'The next round starts when the countdown ends.');
    if (room.mode === 'series' && room.gameNumber >= room.totalGames) {
      room.status='series-finished';
      room.seriesWinner=room.scores[0]===room.scores[1]?'draw':room.scores[0]>room.scores[1]?0:1;
      room.roundEndsAt=null; room.lineAnimEndsAt=null;
      broadcast(room);
      return sendJSON(res, 200, snapshot(room, player));
    }
    if (room.mode === 'series') {
      room.gameNumber++;
      room.size=SERIES_SIZES[Math.floor((room.gameNumber-1)/SERIES_GAMES_PER_SIZE)];
    }
    room.board=emptyBoard(room.size); room.turn=randomInt(0,2); room.status='playing'; room.winner=null; room.winningLine=null; room.lineAnimEndsAt=null; room.roundEndsAt=null; room.lastTimeoutPlayer=null; room.lastTimeoutAt=null; startTurnTimer(room);
    broadcast(room);
    return sendJSON(res, 200, snapshot(room, player));
  }
  return fail(res, 404, 'Unknown endpoint.');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) return handleAPI(req, res, url.pathname);
  if (req.method !== 'GET') { res.writeHead(405); return res.end('Method not allowed'); }
  let file;
  try { file = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname); }
  catch { res.writeHead(400); return res.end('Bad request'); }
  file = normalize(file).replace(/^([/\\]|\.\.[/\\])+/, '');
  try {
    const contents = await readFile(join(root, 'public', file));
    const types = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8'};
    res.writeHead(200, {'content-type':types[extname(file)] || 'application/octet-stream', 'cache-control':'no-store'}); res.end(contents);
  } catch { res.writeHead(404); res.end('Not found'); }
});

const sockets = new WebSocketServer({noServer:true});
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/ws') { socket.destroy(); return; }
  const room = rooms.get(String(url.searchParams.get('code') || '').trim().toUpperCase());
  const sessionToken = url.searchParams.get('token');
  const player = room ? playerFor(room, sessionToken) : -1;
  if (!room || player < 0 || room.status === 'closed') { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
  sockets.handleUpgrade(req, socket, head, client => {
    client.player = player;
    room.clients.add(client);
    clearTimeout(room.disconnectTimers[player]); room.disconnectTimers[player] = null;
    client.send(JSON.stringify(snapshot(room, player)));
    broadcast(room, client);
    const disconnected = () => {
      if (!room.clients.delete(client)) return;
      const stillConnected = [...room.clients].some(other => other.player === player && other.readyState === WebSocket.OPEN);
      if (!stillConnected && room.status !== 'closed') startDisconnectTimeout(room, player);
    };
    client.on('close', disconnected);
    client.on('error', disconnected);
  });
});

server.listen(port, '0.0.0.0', () => console.log('XandO listening on ' + port));
