'use strict';
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const SYM = { skip: '⊘', reverse: '⇄', draw2: '+2', wild: '★', wild4: '+4' };
const label = (v) => SYM[v] || v;
const COLOR_ORDER = { red: 0, yellow: 1, green: 2, blue: 3, wild: 4 };
const VALUE_ORDER = (v) => (/^\d$/.test(v) ? Number(v) : 10 + ['skip', 'reverse', 'draw2', 'wild', 'wild4'].indexOf(v));
const AVATAR_COLORS = ['red', 'yellow', 'green', 'blue'];

let ws = null;
let S = null;            // latest game state from the server
let token = null;
let wasMyTurn = false;
let pendingWild = null;  // card id waiting for a colour choice
let audioCtx = null;
let toastTimer = null;
let connected = false;
let joining = false;

try { token = sessionStorage.getItem('uno-token'); } catch (e) {}
const savedName = (() => { try { return sessionStorage.getItem('uno-name') || ''; } catch (e) { return ''; } })();

// ---------- Networking ----------
function send(obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function setStatus(text) {
  const s = $('#status');
  s.textContent = text;
  s.classList.toggle('on', !!text);
}

function updateLoginUi() {
  $('#dot').className = 'dot ' + (connected ? 'ok' : 'bad');
  $('#connText').textContent = connected ? 'Connected to server' : 'Server not reachable - retrying…';
  const btn = $('#joinBtn');
  btn.disabled = !connected || joining;
  btn.textContent = joining ? 'Joining…' : 'Join game';
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(proto + '://' + location.host + '/ws');
  ws.onopen = () => {
    connected = true;
    setStatus('');
    updateLoginUi();
    if (token) send({ type: 'join', name: savedName, token });
  };
  ws.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch (err) { return; }
    if (m.type === 'joined') {
      token = m.token;
      try { sessionStorage.setItem('uno-token', token); } catch (err) {}
    } else if (m.type === 'state') {
      joining = false;
      updateLoginUi();
      S = m;
      render();
    } else if (m.type === 'error') {
      joining = false;
      updateLoginUi();
      if (/in progress|full/i.test(m.message)) {
        token = null;
        try { sessionStorage.removeItem('uno-token'); } catch (err) {}
        S = null;
        render();
      }
      if (!S) $('#joinMsg').textContent = m.message;
      else toast(m.message);
    }
  };
  ws.onclose = () => {
    connected = false;
    joining = false;
    updateLoginUi();
    setStatus('Disconnected - reconnecting…');
    setTimeout(connect, 1500);
  };
}

// ---------- Helpers ----------
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 2600);
}

function initAudio() {
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {}
}

function beep() {
  if (!audioCtx) return;
  try {
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.frequency.value = 880;
    g.gain.value = 0.08;
    o.connect(g); g.connect(audioCtx.destination);
    o.start();
    o.stop(audioCtx.currentTime + 0.15);
  } catch (e) {}
  if (navigator.vibrate) navigator.vibrate(120);
}

function show(name) {
  for (const id of ['join', 'lobby', 'game']) $('#' + id).classList.toggle('on', id === name);
}

function cardEl(c, extra) {
  const d = el('div', 'card ' + c.color + (extra ? ' ' + extra : ''));
  const t = label(c.value);
  d.append(el('span', 'corner', t));
  d.append(el('span', c.value === '6' || c.value === '9' ? 'u' : '', t));
  return d;
}

function avatarColor(name) {
  let h = 0;
  for (const ch of name) h += ch.charCodeAt(0);
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

// Suggestions YES/NO button. Only the admin (host) can press it.
function renderSug(btn) {
  const on = !!S.suggestions;
  const admin = S.hostId === S.you;
  btn.textContent = (btn.dataset.prefix || '') + (on ? 'YES' : 'NO');
  btn.className = 'toggle ' + (on ? 'yes' : 'no');
  btn.disabled = !admin;
  btn.title = admin ? 'Turn suggestions on/off for everyone' : 'Only the admin can change this';
}

// ---------- Rendering ----------
function render() {
  if (!S) {
    show('join');
    $('#colorPick').classList.remove('on');
    $('#over').classList.remove('on');
    updateLoginUi();
    return;
  }
  if (S.state === 'lobby') { show('lobby'); renderLobby(); $('#over').classList.remove('on'); return; }
  show('game');
  renderGame();
}

function renderLobby() {
  const list = $('#lobbyList');
  list.replaceChildren();
  for (const p of S.players) {
    const li = el('li');
    li.append(el('div', 'av ' + avatarColor(p.name), (p.name[0] || '?').toUpperCase()));
    li.append(el('div', 'who', p.name));
    if (p.id === S.hostId) li.append(el('span', 'badge', 'ADMIN'));
    if (p.id === S.you) li.append(el('span', 'badge you', 'YOU'));
    list.append(li);
  }
  const isAdmin = S.hostId === S.you;
  const btn = $('#startBtn');
  btn.style.display = isAdmin ? '' : 'none';
  btn.disabled = S.players.filter((p) => p.connected).length < 2;
  $('#lobbyWait').style.display = isAdmin ? 'none' : '';
  $('#addr').textContent = location.host;
  renderSug($('#sugBtn'));
}

function renderGame() {
  const me = S.players.find((p) => p.id === S.you);
  const playing = S.state === 'playing';
  const myTurn = playing && S.turnId === S.you;
  const cur = S.players.find((p) => p.id === S.turnId);
  const isAdmin = S.hostId === S.you;
  const sug = !!S.suggestions;

  // Opponents, in seating order starting after me
  const opps = $('#opps');
  opps.replaceChildren();
  const mi = S.players.findIndex((p) => p.id === S.you);
  const order = [...S.players.slice(mi + 1), ...S.players.slice(0, mi)];
  for (const p of order) {
    const d = el('div', 'opp' + (p.id === S.turnId ? ' turn' : '') + (p.connected ? '' : ' away'));
    d.append(el('div', 'n', p.name + (p.id === S.hostId ? ' 👑' : '') + (p.connected ? '' : ' (away)')));
    d.append(el('div', 'c', p.count + (p.count === 1 ? ' card - UNO!' : ' cards')));
    d.append(el('div', 's', 'score ' + p.score));
    opps.append(d);
  }

  // Table: draw pile, top card, current colour + direction
  const tbl = $('#table');
  tbl.replaceChildren();
  const canDraw = myTurn && !S.drewCard;
  const noPlayable = !S.hand.some((c) => c.playable);
  const glow = canDraw && (!sug || noPlayable);
  const pile = el('div', 'card back big' + (glow ? ' playable' : (canDraw ? ' tap' : '')));
  pile.onclick = () => { if (canDraw) send({ type: 'draw' }); };
  const c1 = el('div', 'col');
  c1.append(pile, el('div', 'cap', 'Draw (' + S.pile + ')'));
  const c2 = el('div', 'col');
  if (S.top) c2.append(cardEl(S.top, 'big'));
  c2.append(el('div', 'cap', 'Discard'));
  const c3 = el('div', 'col');
  c3.append(el('div', 'colorDot ' + (S.color || '')), el('div', 'cap', 'Colour'), el('div', 'dir', S.dir === 1 ? '↻' : '↺'));
  tbl.append(c1, c2, c3);

  // Status line + log
  let msg;
  if (!playing) msg = 'Round over';
  else if (myTurn) msg = S.drewCard ? 'You drew a card - play a card or pass' : 'Your turn';
  else msg = (cur ? cur.name : '…') + "'s turn";
  const st = $('#status2');
  st.textContent = msg;
  st.className = myTurn ? 'mine' : '';
  $('#log').textContent = S.log.slice(-2).join('  •  ');

  // My hand. With suggestions ON: playable cards glow, others dim.
  // With suggestions OFF: no hints, every card can be tried (server checks the rules).
  const hand = $('#hand');
  hand.replaceChildren();
  const sorted = [...S.hand].sort((a, b) =>
    COLOR_ORDER[a.color] - COLOR_ORDER[b.color] || VALUE_ORDER(a.value) - VALUE_ORDER(b.value));
  for (const c of sorted) {
    const canTry = myTurn && (sug ? c.playable : true);
    let cls = '';
    if (sug) cls = c.playable ? 'playable' : (myTurn ? 'dim' : '');
    else cls = myTurn ? 'tap' : '';
    const d = cardEl(c, cls);
    d.onclick = () => {
      if (!canTry) return;
      if (c.color === 'wild') { pendingWild = c.id; $('#colorPick').classList.add('on'); }
      else send({ type: 'play', cardId: c.id });
    };
    hand.append(d);
  }

  // Action buttons
  $('#unoBtn').disabled = !(playing && me && me.count <= 2 && !me.saidUno);
  $('#unoBtn').style.display = playing ? '' : 'none';
  $('#passBtn').style.display = myTurn && S.drewCard ? '' : 'none';
  const target = S.unoTarget && S.unoTarget !== S.you ? S.players.find((p) => p.id === S.unoTarget) : null;
  $('#catchBtn').style.display = target ? '' : 'none';
  if (target) $('#catchBtn').textContent = 'Catch ' + target.name + '!';
  $('#skipBtn').style.display = playing && cur && !cur.connected && cur.id !== S.you ? '' : 'none';
  $('#sugBtn2').style.display = isAdmin ? '' : 'none';
  renderSug($('#sugBtn2'));

  // Round-over overlay
  const over = $('#over');
  over.classList.toggle('on', S.state === 'ended');
  if (S.state === 'ended') {
    const w = S.players.find((p) => p.id === S.winnerId);
    $('#winner').textContent = S.winnerId === S.you ? '🎉 You won!' : (w ? w.name : 'Someone') + ' won!';
    const board = $('#board');
    board.replaceChildren();
    for (const p of [...S.players].sort((a, b) => b.score - a.score)) {
      const li = el('li');
      li.append(el('span', '', p.name + (p.id === S.you ? ' (you)' : '')), el('b', '', String(p.score)));
      board.append(li);
    }
    $('#againBtn').style.display = isAdmin ? '' : 'none';
    $('#againWait').style.display = isAdmin ? 'none' : '';
    $('#overSetting').style.display = isAdmin ? '' : 'none';
    renderSug($('#sugBtn3'));
  }

  if (myTurn && !wasMyTurn) beep();
  wasMyTurn = myTurn;
}

// ---------- Events ----------
function join(e) {
  if (e) e.preventDefault();
  const name = $('#name').value.trim();
  const msg = $('#joinMsg');
  if (name.length < 2) { msg.textContent = 'Please enter your name (at least 2 letters).'; $('#name').focus(); return; }
  if (!connected) { msg.textContent = 'Not connected to the server yet. Please wait a moment.'; return; }
  msg.textContent = '';
  try { sessionStorage.setItem('uno-name', name); } catch (err) {}
  initAudio();
  joining = true;
  updateLoginUi();
  send({ type: 'join', name, token });
}

$('#name').value = savedName;
$('#name').addEventListener('input', () => { $('#joinMsg').textContent = ''; });
$('#loginForm').addEventListener('submit', join);
$('#startBtn').onclick = () => { initAudio(); send({ type: 'start' }); };
$('#againBtn').onclick = () => send({ type: 'again' });
$('#unoBtn').onclick = () => send({ type: 'uno' });
$('#passBtn').onclick = () => send({ type: 'pass' });
$('#catchBtn').onclick = () => send({ type: 'catch' });
$('#skipBtn').onclick = () => send({ type: 'skipAway' });
$('#sugBtn2').dataset.prefix = 'Suggestions: ';
for (const id of ['#sugBtn', '#sugBtn2', '#sugBtn3']) {
  $(id).onclick = () => { if (S) send({ type: 'setSuggestions', on: !S.suggestions }); };
}
for (const b of document.querySelectorAll('.pick')) {
  b.onclick = () => {
    $('#colorPick').classList.remove('on');
    if (pendingWild !== null) send({ type: 'play', cardId: pendingWild, color: b.dataset.color });
    pendingWild = null;
  };
}

render();
connect();