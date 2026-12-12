const $ = selector => document.querySelector(selector);
let size = 3, game = null, socket = null, reconnectTimer = null, countdownTimer = null, toastTimer, copyTimer, advancing = false, boardSignature = '';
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

document.querySelectorAll('.sizes button').forEach(button => button.addEventListener('click', () => {
  document.querySelectorAll('.sizes button').forEach(item => item.classList.remove('selected'));
  button.classList.add('selected'); size = Number(button.dataset.size);
}));
async function api(path, data) {
  const response = await fetch('/api/' + path, {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(data)});
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Something went wrong');
  return result;
}
function showError(message) { $('#error').textContent = message || ''; }
function playerName() { return $('#name').value.trim(); }
async function create() {
  showError(''); const name = playerName();
  if (!name) { $('#name').focus(); return showError('Enter your username to create a room.'); }
  $('#create').disabled = true;
  try { game = await api('create', {size, name}); enterGame(); }
  catch (error) { showError(error.message); }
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
  sessionStorage.setItem('xando', JSON.stringify({code:game.code, token:game.token}));
  $('#lobby').classList.add('hidden'); $('#game').classList.remove('hidden'); $('#room').textContent = 'ROOM CODE · ' + game.code + ' ⧉';
  draw(game); connectRoom();
}
function connectRoom() {
  clearTimeout(reconnectTimer); if (!game) return;
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const roomSocket = new WebSocket(scheme + '//' + location.host + '/ws?code=' + encodeURIComponent(game.code) + '&token=' + encodeURIComponent(game.token));
  socket = roomSocket;
  roomSocket.onmessage = event => {
    if (!game) return;
    try { const next = JSON.parse(event.data), player = game.player; game = {...game, ...next, player}; draw(game); }
    catch (error) { console.error('Invalid room update', error); }
  };
  roomSocket.onclose = () => { if (socket === roomSocket && game) reconnectTimer = setTimeout(connectRoom, 1000); };
  roomSocket.onerror = () => roomSocket.close();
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
      button.disabled = Boolean(mark) || g.status !== 'playing' || g.turn !== g.player;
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
    svg.setAttribute('viewBox', '0 0 1000 1000'); svg.classList.add('win-overlay');
    line.setAttribute('x1', String((first.left + first.width/2 - bounds.left) / bounds.width * 1000));
    line.setAttribute('y1', String((first.top + first.height/2 - bounds.top) / bounds.height * 1000));
    line.setAttribute('x2', String((last.left + last.width/2 - bounds.left) / bounds.width * 1000));
    line.setAttribute('y2', String((last.top + last.height/2 - bounds.top) / bounds.height * 1000));
    const animStartedAt = (g.lineAnimEndsAt || Date.now()) - 1400;
    line.style.animationDelay = '-' + Math.max(0, Date.now() - animStartedAt) + 'ms';
    svg.append(line); board.append(svg);
  }
  $('#players').innerHTML = [0,1].map(index => {
    const player = g.players[index], mark = index ? 'O' : 'X', turn = g.status === 'playing' && g.turn === index;
    const sub = !player ? 'SHARE CODE TO JOIN' : turn ? 'YOUR TURN' : g.status === 'finished' ? (g.winner === index ? 'WINNER' : 'READY') : 'CONNECTED';
    return '<div class="player"><div class="mark '+(mark==='O'?'o':'')+'">'+mark+'</div><div class="pinfo"><div class="pname">'+escapeHtml(player?.name || 'Waiting for player…')+(index===g.player?' (you)':'')+'</div><div class="psub">'+sub+'</div></div>'+(turn?'<span class="dot"></span>':'')+'</div>';
  }).join('');
  const scores = g.scores || [0,0], scoreline = $('#scoreline'); scoreline.replaceChildren();
  [0,1].forEach((index) => {
    if (index) { const divider = document.createElement('span'); divider.className = 'score-divider'; divider.textContent = '·'; scoreline.append(divider); }
    const item = document.createElement('span'); item.className = 'score-player';
    const name = document.createElement('span'); name.textContent = g.players[index]?.name || ('Player ' + (index + 1));
    const wins = document.createElement('b'); wins.textContent = String(scores[index]);
    item.append(name, wins); scoreline.append(item);
  });
  const finished = g.status === 'finished';
  const countdownStartsAt = g.lineAnimEndsAt || (g.roundEndsAt - 5000);
  $('#round-overlay').classList.toggle('hidden', !finished || Date.now() < countdownStartsAt);
  if (finished) {
    $('#round-message').textContent = g.winner === 'draw' ? 'It’s a draw · next round in' : (g.winner === g.player ? 'You win · next round in' : 'You lose · next round in');
    startCountdown();
  } else { clearInterval(countdownTimer); countdownTimer = null; advancing = false; }
  const title = g.status === 'waiting' ? 'Waiting for a friend' : g.status === 'finished' ? (g.winner === 'draw' ? 'It’s a draw!' : g.winner === g.player ? 'You win!' : 'You lose.') : g.turn === g.player ? 'Your move.' : (g.players[g.turn]?.name || 'Opponent') + '’s move.';
  $('#title').textContent = title; $('#reset').classList.add('hidden');
}
function escapeHtml(text) { return String(text).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char])); }
async function play(index) { try { game = {...game, ...await api('move', {code:game.code, token:game.token, index})}; draw(game); } catch (error) { toast(error.message); } }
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
      $('#round-message').textContent = game.winner === 'draw' ? 'It’s a draw · next round in' : (game.winner === game.player ? 'You win · next round in' : 'You lose · next round in');
      $('#count-fill').style.width = Math.min(100, Math.max(0, (5000 - remaining) / 50)) + '%';
    }
    if (remaining === 0 && !advancing) {
      advancing = true;
      try { game = {...game, ...await api('reset', {code:game.code, token:game.token})}; draw(game); }
      catch (error) { if (!error.message.includes('countdown')) toast(error.message); }
      finally { advancing = false; }
    }
  }, 100);
}
async function reset() { try { game = {...game, ...await api('reset', {code:game.code, token:game.token})}; draw(game); } catch (error) { toast(error.message); } }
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
async function copyInvite() { const link = location.origin + '/?room=' + encodeURIComponent(game.code); try { await navigator.clipboard.writeText(link); toast('Invite link copied'); } catch { toast(link); } }
function back() { game = null; clearTimeout(reconnectTimer); clearInterval(countdownTimer); countdownTimer = null; advancing = false; socket?.close(); socket = null; sessionStorage.removeItem('xando'); $('#game').classList.add('hidden'); $('#lobby').classList.remove('hidden'); showError(''); }

$('#create').addEventListener('click', create); $('#join').addEventListener('click', join);
$('#code').addEventListener('input', event => { event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
$('#code').addEventListener('keydown', event => { if (event.key === 'Enter') join(); });
$('#reset').addEventListener('click', reset); $('#room').addEventListener('click', copyCode); $('#invite').addEventListener('click', copyInvite); $('#back').addEventListener('click', back);
const roomFromLink = new URLSearchParams(location.search).get('room')?.trim().toUpperCase();
if (roomFromLink && /^[A-Z0-9]{6}$/.test(roomFromLink)) {
  $('#code').value = roomFromLink;
  hasRoomInAnotherTab(roomFromLink).then(active => { if (active) duplicateRoomMessage(roomFromLink); });
}
const saved = sessionStorage.getItem('xando');
if (saved) try {
  const session = JSON.parse(saved);
  hasRoomInAnotherTab(session.code).then(active => {
    if (active) { sessionStorage.removeItem('xando'); duplicateRoomMessage(session.code); return; }
    api('join', {code:session.code, token:session.token}).then(result => { game = result; enterGame(); }).catch(() => sessionStorage.removeItem('xando'));
  });
} catch { sessionStorage.removeItem('xando'); }
