const $ = selector => document.querySelector(selector);
let size = 3, game = null, socket = null, reconnectTimer = null, countdownTimer = null, turnClockTimer = null, closedTimer = null, harderTimer = null, toastTimer, copyTimer, advancing = false, boardSignature = '', lastTimeoutAt = 0;
const tabId = globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random();
const roomTabs = 'BroadcastChannel' in window ? new BroadcastChannel('xando-room-tabs') : null;
const probeReplies = new Map();

if (roomTabs) roomTabs.addEventListener('message', event => {
  const message = event.data || {};
  if (message.type === 'probe' && game?.code === message.code && message.from !== tabId) {
    roomTabs.postMessage({type:'active', code:message.code, to:message.from, probe:message.probe});
    window.focus();
  } else if (message.type === 'active' && message.to === tabId) {
    const resolve = probeReplies.get(message.probe);
    if (resolve) { probeReplies.delete(message.probe); resolve(true); }
  }
});

function hasRoomInAnotherTab(code) {
  if (!roomTabs) return Promise.resolve(false);
  const probe = tabId + ':' + Math.random().toString(36).slice(2);
  return new Promise(resolve => {
    const timeout = setTimeout(() => { probeReplies.delete(probe); resolve(false); }, 300);
    probeReplies.set(probe, found => { clearTimeout(timeout); resolve(found); });
    roomTabs.postMessage({type:'probe', code, from:tabId, probe});
  });
}

function duplicateRoomMessage(code) {
  $('#code').value = code;
  showError('This room is already open in another tab. Switch to that game to continue.');
}

document.querySelectorAll('.sizes button[data-size]').forEach(button => button.addEventListener('click', () => {
  document.querySelectorAll('.sizes button[data-size]').forEach(item => item.classList.remove('selected'));
  button.classList.add('selected'); size = Number(button.dataset.size);
}));
async function api(path, data) {
  const response = await fetch('/api/' + path, {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(data)});
  const result = await response.json();
  if (!response.ok) { const error = Error(result.error || 'Something went wrong'); error.status = response.status; throw error; }
  return result;
}
function showError(message) { $('#error').textContent = message || ''; }
function playerName() { return $('#name').value.trim(); }
function openModeDialog() {
  showError(''); const name = playerName();
  if (!name) { $('#name').focus(); return showError('Enter your username to create a room.'); }
  $('#mode-error').textContent = '';
  $('#create-board-step').classList.add('hidden');
  $('#create-mode-step').classList.remove('hidden');
  $('#mode-dialog').classList.remove('hidden');
}
async function create(mode) {
  const name = playerName();
  if (!name) { $('#mode-dialog').classList.add('hidden'); $('#name').focus(); return showError('Enter your username to create a room.'); }
  $('#mode-dialog').classList.add('hidden');
  $('#create').disabled = true;
  try { game = await api('create', {size, mode, name}); enterGame(); }
  catch (error) { $('#mode-error').textContent = error.message; $('#mode-dialog').classList.remove('hidden'); }
  finally { $('#create').disabled = false; }
}
async function join() {
  showError(''); const code = $('#code').value.trim().toUpperCase(), name = playerName();
  if (!name) { $('#name').focus(); return showError('Enter your username to join a room.'); }
  if (!/^[A-Z0-9]{6}$/.test(code)) return showError('Enter the six-character room code.');
  if (await hasRoomInAnotherTab(code)) return duplicateRoomMessage(code);
  try { game = await api('join', {code, name}); enterGame(); }
  catch (error) { showError(error.message); }
}
function enterGame() {
  lastTimeoutAt = game.lastTimeoutAt || 0;
  sessionStorage.setItem('xando', JSON.stringify({code:game.code, token:game.token}));
  $('#lobby').classList.add('hidden'); $('#game').classList.remove('hidden'); $('#room').textContent = 'ROOM CODE · ' + game.code + ' ⧉';
  draw(game); connectRoom();
}
function connectRoom() {
  clearTimeout(reconnectTimer); if (!game || game.status === 'closed') return;
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const roomSocket = new WebSocket(scheme + '//' + location.host + '/ws?code=' + encodeURIComponent(game.code) + '&token=' + encodeURIComponent(game.token));
  socket = roomSocket;
  roomSocket.onmessage = event => {
    if (!game) return;
    try {
      const next = JSON.parse(event.data), player = Number.isInteger(next.player) ? next.player : game.player;
      if (next.lastTimeoutAt && next.lastTimeoutAt > lastTimeoutAt) {
        lastTimeoutAt = next.lastTimeoutAt;
        const timedOut = next.players[next.lastTimeoutPlayer]?.name || 'A player';
        toast(timedOut + ' ran out of time. Turn passed.');
      }
      acceptUpdate({...next, player});
      if (game.status === 'closed') roomSocket.close();
    }
    catch (error) { console.error('Invalid room update', error); }
  };
  roomSocket.onclose = () => { if (socket === roomSocket && game && game.status !== 'closed') reconnectTimer = setTimeout(connectRoom, 1000); };
  roomSocket.onerror = () => roomSocket.close();
}
function acceptUpdate(next) {
  const previous = game;
  const player = Number.isInteger(next.player) ? next.player : previous.player;
  if (previous.mode === 'series' && next.mode === 'series' && next.status === 'playing' && next.gameNumber > previous.gameNumber && Math.floor((next.gameNumber - 1) / 5) > Math.floor((previous.gameNumber - 1) / 5)) showHarder(next.gameNumber);
  game = {...previous, ...next, player}; draw(game);
}
function showHarder(gameNumber) {
  const marks = gameNumber > 10 ? '!!!' : '!!';
  $('#harder-message').textContent = 'HARDER' + marks;
  $('#harder-overlay').classList.remove('hidden');
  clearTimeout(harderTimer);
  harderTimer = setTimeout(() => $('#harder-overlay').classList.add('hidden'), 2600);
}
function draw(g) {
  const n = g.size, board = $('#board');
  $('#board-size').textContent = n + ' × ' + n;
  $('#caption').textContent = 'First to ' + g.winLength + ' in a row wins';
  $('#how').textContent = 'Line up ' + g.winLength + ' marks in any direction to win.';
  const signature = g.code + ':' + g.board.join('') + ':' + (g.winningLine || []).join(',') + ':' + g.status + ':' + g.turn + ':' + g.player;
  if (signature !== boardSignature) {
    boardSignature = signature; board.dataset.size = n; board.style.setProperty('--size', n); board.replaceChildren();
    for (let index = 0; index < n * n; index++) {
      const button = document.createElement('button'), mark = g.board[index];
      button.className = 'cell' + (mark === 'O' ? ' o' : ''); button.textContent = mark || '';
      button.disabled = Boolean(mark) || g.status !== 'playing';
      button.setAttribute('aria-label', 'Row ' + (Math.floor(index/n)+1) + ', column ' + (index%n+1) + (mark ? ', ' + mark : ''));
      button.addEventListener('click', () => play(index)); board.append(button);
    }
  }
  if (g.winningLine?.length && !board.querySelector('.win-overlay')) {
    const bounds = board.getBoundingClientRect();
    const first = board.children[g.winningLine[0]].getBoundingClientRect();
    const last = board.children[g.winningLine.at(-1)].getBoundingClientRect();
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    svg.setAttribute('viewBox', '0 0 1000 1000'); svg.classList.add('win-overlay', g.winner === 1 ? 'line-o' : 'line-x');
    let x1 = first.left + first.width/2 - bounds.left, y1 = first.top + first.height/2 - bounds.top;
    let x2 = last.left + last.width/2 - bounds.left, y2 = last.top + last.height/2 - bounds.top;
    const length = Math.hypot(x2 - x1, y2 - y1), extension = Math.min(first.width, last.width) * .44;
    if (length) { const dx = (x2 - x1) / length * extension, dy = (y2 - y1) / length * extension; x1 -= dx; y1 -= dy; x2 += dx; y2 += dy; }
    line.setAttribute('x1', String(x1 / bounds.width * 1000));
    line.setAttribute('y1', String(y1 / bounds.height * 1000));
    line.setAttribute('x2', String(x2 / bounds.width * 1000));
    line.setAttribute('y2', String(y2 / bounds.height * 1000));
    const animStartedAt = (g.lineAnimEndsAt || Date.now()) - 1400;
    line.style.animationDelay = '-' + Math.max(0, Date.now() - animStartedAt) + 'ms';
    svg.append(line); board.append(svg);
  }
  $('#players').innerHTML = [0,1].map(index => {
    const player = g.players[index], mark = index ? 'O' : 'X', turn = g.status === 'playing' && g.turn === index;
    const sub = !player ? 'SHARE CODE TO JOIN' : player.connected === false ? 'RECONNECTING…' : turn ? 'YOUR TURN' : g.status === 'finished' ? (g.winner === index ? 'WINNER' : 'READY') : 'CONNECTED';
    return '<div class="player"><div class="mark '+(mark==='O'?'o':'')+'">'+mark+'</div><div class="pinfo"><div class="pname">'+escapeHtml(player?.name || 'Waiting for player…')+(index===g.player?' (you)':'')+'</div><div class="psub">'+sub+'</div></div>'+(turn?'<span class="dot"></span>':'')+'</div>';
  }).join('');
  if (g.status === 'playing' && g.turnEndsAt) {
    $('#turn-timer-wrap').classList.remove('hidden');
    $('#clock-label').textContent = g.turn === g.player ? 'YOUR TURN' : 'OPPONENT TURN';
    updateTurnClock();
    if (!turnClockTimer) turnClockTimer = setInterval(updateTurnClock, 100);
  } else {
    $('#turn-timer-wrap').classList.add('hidden');
    clearInterval(turnClockTimer); turnClockTimer = null;
  }
  const scores = g.scores || [0,0], scoreline = $('#scoreline'); scoreline.replaceChildren();
  [0,1].forEach((index) => {
    if (index) { const divider = document.createElement('span'); divider.className = 'score-divider'; divider.textContent = '·'; scoreline.append(divider); }
    const item = document.createElement('span'); item.className = 'score-player';
    const name = document.createElement('span'); name.textContent = g.players[index]?.name || ('Player ' + (index + 1));
    const wins = document.createElement('b'); wins.textContent = String(scores[index]);
    item.append(name, wins); scoreline.append(item);
  });
  const isSeries = g.mode === 'series';
  const seriesFinished = g.status === 'series-finished';
  $('#series-progress').classList.toggle('hidden', !isSeries || seriesFinished);
  if (isSeries && !seriesFinished) $('#series-progress').textContent = 'GAME ' + g.gameNumber + ' OF ' + g.totalGames + ' · ' + g.size + '×' + g.size;
  $('#series-overlay').classList.toggle('hidden', !seriesFinished);
  if (seriesFinished) {
    $('#series-result').textContent = g.seriesWinner === 'draw' ? 'The series is tied.' : g.seriesWinner === g.player ? 'You won the series!' : 'You lost the series.';
    const first = g.players[0]?.name || 'Player 1', second = g.players[1]?.name || 'Player 2';
    $('#series-score').textContent = first + ' ' + scores[0] + '  ·  ' + scores[1] + ' ' + second;
  }
  const finished = g.status === 'finished';
  const closed = g.status === 'closed';
  $('#room-closed').classList.toggle('hidden', !closed);
  $('#closed-message').textContent = g.closedBy ? g.closedBy + ' left the game. The room is closed for both players.' : 'A player was disconnected too long. The room is closed for both players.';
  if (closed) startClosedCountdown(g.closedAt || Date.now() + 5000);
  else { clearInterval(closedTimer); closedTimer = null; }
  const countdownStartsAt = g.lineAnimEndsAt || (g.roundEndsAt - 5000);
  $('#round-overlay').classList.toggle('hidden', !finished || Date.now() < countdownStartsAt);
  if (finished) {
    const finalGame = g.mode === 'series' && g.gameNumber === g.totalGames;
    $('#round-message').textContent = finalGame ? 'Series complete in' : g.winner === 'draw' ? 'It’s a draw · next round in' : (g.winner === g.player ? 'You win · next round in' : 'You lose · next round in');
    startCountdown();
  } else { clearInterval(countdownTimer); countdownTimer = null; advancing = false; }
  const title = g.status === 'closed' ? 'Game closed.' : seriesFinished ? 'Series complete.' : g.status === 'waiting' ? 'Waiting for a friend' : g.status === 'finished' ? (g.winner === 'draw' ? 'It’s a draw!' : g.winner === g.player ? 'You win!' : 'You lose.') : g.turn === g.player ? 'Your move.' : (g.players[g.turn]?.name || 'Opponent') + '’s move.';
  $('#title').textContent = title; $('#reset').classList.add('hidden');
}
function escapeHtml(text) { return String(text).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char])); }
function updateTurnClock() {
  if (!game || game.status !== 'playing' || !game.turnEndsAt) return;
  const remaining = Math.max(0, game.turnEndsAt - Date.now()), fraction = Math.min(1, remaining / 30000);
  $('#clock-seconds').textContent = String(Math.ceil(remaining / 1000));
  $('#clock-progress').style.strokeDashoffset = String(119.38 * (1 - fraction));
  $('#turn-clock').classList.toggle('urgent', remaining <= 5000);
}
async function play(index) {
  if (game.status === 'closed') return toast('This room has been closed.');
  if (game.status !== 'playing') return toast('Waiting for the other player to join.');
  if (game.turn !== game.player) return toast('Wait for your turn.');
  try { game = {...game, ...await api('move', {code:game.code, token:game.token, index})}; draw(game); }
  catch (error) { toast(error.message); }
}
function startCountdown() {
  if (countdownTimer) return;
  countdownTimer = setInterval(async () => {
    if (!game || game.status !== 'finished') { clearInterval(countdownTimer); countdownTimer = null; return; }
    const remaining = Math.max(0, game.roundEndsAt - Date.now());
    const countdownStartsAt = game.lineAnimEndsAt || (game.roundEndsAt - 5000);
    const started = Date.now() >= countdownStartsAt;
    $('#round-overlay').classList.toggle('hidden', !started);
    if (started) {
      $('#countdown').textContent = String(Math.ceil(remaining / 1000));
      const finalGame = game.mode === 'series' && game.gameNumber === game.totalGames;
      $('#round-message').textContent = finalGame ? 'Series complete in' : game.winner === 'draw' ? 'It’s a draw · next round in' : (game.winner === game.player ? 'You win · next round in' : 'You lose · next round in');
      $('#count-fill').style.width = Math.min(100, Math.max(0, (5000 - remaining) / 50)) + '%';
    }
    if (remaining === 0 && !advancing) {
      advancing = true;
      try { acceptUpdate(await api('reset', {code:game.code, token:game.token})); }
      catch (error) { if (!error.message.includes('countdown')) toast(error.message); }
      finally { advancing = false; }
    }
  }, 100);
}
function startClosedCountdown(closedAt) {
  if (closedTimer) return;
  const update = () => {
    const remaining = Math.max(0, closedAt + 5000 - Date.now());
    $('#closed-countdown').textContent = String(Math.ceil(remaining / 1000));
    $('#closed-count-fill').style.width = Math.min(100, Math.max(0, (5000 - remaining) / 50)) + '%';
    if (remaining === 0) { clearInterval(closedTimer); closedTimer = null; back(); }
  };
  update();
  if (game) closedTimer = setInterval(update, 100);
}
async function reset() { try { acceptUpdate(await api('reset', {code:game.code, token:game.token})); } catch (error) { toast(error.message); } }
async function replaySeries() { try { acceptUpdate(await api('replay', {code:game.code, token:game.token})); } catch (error) { toast(error.message); } }
async function leaveGame() {
  if (!game) return back();
  const leaveRequest = api('leave', {code:game.code, token:game.token});
  back();
  leaveRequest.catch(() => showError('Could not reach the room server. The other player may not receive the leave notice.'));
}
function toast(message) { const el = $('#toast'); el.textContent = message; el.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2200); }
async function copyCode() {
  try {
    await navigator.clipboard.writeText(game.code);
    const button = $('#room'); button.textContent = 'CODE COPIED ✓'; button.classList.add('copied'); button.blur();
    clearTimeout(copyTimer); copyTimer = setTimeout(() => {
      if (game) { button.textContent = 'ROOM CODE · ' + game.code + ' ⧉'; button.classList.remove('copied'); }
    }, 1400);
    toast('Room code copied');
  } catch { toast('Room code: ' + game.code); }
}
function back() { game = null; clearTimeout(reconnectTimer); clearTimeout(harderTimer); clearInterval(countdownTimer); clearInterval(turnClockTimer); clearInterval(closedTimer); countdownTimer = null; turnClockTimer = null; closedTimer = null; harderTimer = null; advancing = false; socket?.close(); socket = null; sessionStorage.removeItem('xando'); $('#game').classList.add('hidden'); $('#lobby').classList.remove('hidden'); ['room-closed','series-overlay','round-overlay','harder-overlay','mode-dialog'].forEach(id => $('#'+id).classList.add('hidden')); showError(''); }

$('#create').addEventListener('click', openModeDialog); $('#join').addEventListener('click', join);
document.querySelector('[data-create-mode="classic"]').addEventListener('click', () => { $('#create-mode-step').classList.add('hidden'); $('#create-board-step').classList.remove('hidden'); });
document.querySelector('[data-create-mode="series"]').addEventListener('click', () => create('series'));
$('#board-continue').addEventListener('click', () => create('classic'));
$('#mode-back').addEventListener('click', () => { $('#create-board-step').classList.add('hidden'); $('#create-mode-step').classList.remove('hidden'); });
$('#cancel-create').addEventListener('click', () => $('#mode-dialog').classList.add('hidden'));
document.addEventListener('keydown', event => { if (event.key === 'Escape') $('#mode-dialog').classList.add('hidden'); });
$('#brand').addEventListener('click', event => { if (game) { event.preventDefault(); leaveGame(); } });
$('#code').addEventListener('input', event => { event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
$('#code').addEventListener('keydown', event => { if (event.key === 'Enter') join(); });
$('#reset').addEventListener('click', reset); $('#replay-series').addEventListener('click', replaySeries); $('#room').addEventListener('click', copyCode); $('#back').addEventListener('click', leaveGame); $('#closed-back').addEventListener('click', back); $('#series-back').addEventListener('click', leaveGame);
const roomFromLink = new URLSearchParams(location.search).get('room')?.trim().toUpperCase();
if (roomFromLink && /^[A-Z0-9]{6}$/.test(roomFromLink)) {
  $('#code').value = roomFromLink;
  hasRoomInAnotherTab(roomFromLink).then(active => { if (active) duplicateRoomMessage(roomFromLink); });
}
const saved = sessionStorage.getItem('xando');
if (saved) try {
  const session = JSON.parse(saved);
  resumeSession(session);
} catch { sessionStorage.removeItem('xando'); }

async function resumeSession(session, attempt = 0) {
  if (await hasRoomInAnotherTab(session.code)) { duplicateRoomMessage(session.code); return; }
  try { game = await api('join', {code:session.code, token:session.token}); enterGame(); }
  catch (error) {
    if (error.status === 403 || error.status === 404) {
      sessionStorage.removeItem('xando'); showError('This room is no longer available. Join again with its code.'); return;
    }
    if (attempt >= 8) { showError('Connection is unavailable. Your game is saved; refresh to retry.'); return; }
    showError('Connection lost. Reconnecting to your game…');
    setTimeout(() => resumeSession(session, attempt + 1), Math.min(1000 * (attempt + 1), 5000));
  }
}
