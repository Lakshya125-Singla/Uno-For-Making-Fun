'use strict';
// UNO LAN server - uses only Node.js built-in modules (no npm install needed).
// Serves the web page over HTTP and handles game traffic over WebSocket.
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { Game, MAX_PLAYERS, AVATARS, STICKERS } = require('./game');

const PORT = Number(process.env.PORT) || 3000;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const game = new Game();
const conns = new Set();
const chatHistory = []; // last chat messages and stickers

// ---------- Static files ----------
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/client.js': ['client.js', 'application/javascript; charset=utf-8'],
};

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  const entry = FILES[url];
  if (!entry) { res.writeHead(404); return res.end('Not found'); }
  fs.readFile(path.join(__dirname, entry[0]), (err, data) => {
    if (err) { res.writeHead(500); return res.end('Missing file: ' + entry[0]); }
    res.writeHead(200, { 'Content-Type': entry[1], 'Cache-Control': 'no-store' });
    res.end(data);
  });
});

// ---------- Minimal WebSocket implementation (RFC 6455) ----------
function encodeFrame(payload, opcode = 0x1) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = body.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, body]);
}

class Conn {
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.fragments = [];
    this.playerId = null;
    this.alive = true;
    this.lastChat = 0;
    this.lastSticker = 0;
  }

  send(obj) {
    if (this.socket.writable) this.socket.write(encodeFrame(JSON.stringify(obj)));
  }

  close() {
    try { this.socket.write(encodeFrame(Buffer.alloc(0), 0x8)); } catch {}
    this.socket.end();
  }

  onData(chunk) {
    this.alive = true;
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = !!(b0 & 0x80);
      const opcode = b0 & 0x0f;
      const masked = !!(b1 & 0x80);
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2); offset = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2)); offset = 10;
      }
      if (len > 1000000) { this.socket.destroy(); return; }
      const maskLen = masked ? 4 : 0;
      if (this.buf.length < offset + maskLen + len) return;
      let payload = this.buf.subarray(offset + maskLen, offset + maskLen + len);
      if (masked) {
        const mask = this.buf.subarray(offset, offset + 4);
        const out = Buffer.alloc(len);
        for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i % 4];
        payload = out;
      }
      this.buf = this.buf.subarray(offset + maskLen + len);
      this.onFrame(fin, opcode, payload);
    }
  }

  onFrame(fin, opcode, payload) {
    if (opcode === 0x8) { this.close(); return; }                         // close
    if (opcode === 0x9) { this.socket.write(encodeFrame(payload, 0xA)); return; } // ping -> pong
    if (opcode === 0xA) return;                                           // pong
    if (opcode === 0x1) this.fragments = [payload];                       // text
    else if (opcode === 0x0) this.fragments.push(payload);                // continuation
    else return;
    if (fin) {
      const text = Buffer.concat(this.fragments).toString('utf8');
      this.fragments = [];
      handleMessage(this, text);
    }
  }

  onClose() {
    conns.delete(this);
    if (this.playerId) {
      game.disconnect(this.playerId);
      this.playerId = null;
      commit();
    }
  }
}

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if ((req.url || '').split('?')[0] !== '/ws' || !key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
  );
  socket.setNoDelay(true);
  const conn = new Conn(socket);
  conns.add(conn);
  socket.on('data', (d) => conn.onData(d));
  socket.on('close', () => conn.onClose());
  socket.on('error', () => socket.destroy());
  conn.send({ type: 'config', stickers: STICKERS, avatars: AVATARS, max: MAX_PLAYERS });
});

// Keep connections alive and drop dead ones (phones going to sleep, Wi-Fi drops).
setInterval(() => {
  for (const c of conns) {
    if (!c.alive) { c.socket.destroy(); continue; }
    c.alive = false;
    try { c.socket.write(encodeFrame(Buffer.alloc(0), 0x9)); } catch {}
  }
}, 25000);

// ---------- Broadcasting ----------
function broadcast() {
  for (const c of conns) if (c.playerId) c.send(game.view(c.playerId));
}

function broadcastAll(obj) {
  for (const c of conns) if (c.playerId) c.send(obj);
}

function flushEvents() {
  for (const e of game.takeEvents()) broadcastAll({ type: 'event', ...e });
}

// ---------- Bots and turn timer ----------
let botTimer = null;

function scheduleBot() {
  if (botTimer || game.state !== 'playing') return;
  const p = game.players[game.turn];
  if (!p || !p.bot || !game.hasHuman()) return;
  botTimer = setTimeout(() => {
    botTimer = null;
    if (game.botStep()) commit();
    else scheduleBot();
  }, 1000 + Math.random() * 1200);
}

// Send state + events to everyone, then let a bot move if it is its turn.
function commit() {
  broadcast();
  flushEvents();
  scheduleBot();
}

setInterval(() => { if (game.tick()) commit(); }, 500);

// ---------- Game messages ----------
function doJoin(conn, msg) {
  let p = null;
  if (typeof msg.token === 'string') p = game.players.find((x) => x.token === msg.token && !x.bot) || null;
  if (p) {
    // Reconnecting player: replace any old connection for the same seat.
    for (const c of conns) {
      if (c !== conn && c.playerId === p.id) { c.playerId = null; c.close(); }
    }
    p.connected = true;
    game.say(p.name + ' reconnected');
  } else {
    if (game.state === 'playing') {
      return conn.send({ type: 'error', message: 'A round is in progress. Please wait until it finishes.' });
    }
    if (game.players.length >= MAX_PLAYERS) {
      return conn.send({ type: 'error', message: 'The room is full.' });
    }
    p = game.addPlayer(String(msg.name || '').trim().slice(0, 16), msg.avatar);
  }
  conn.playerId = p.id;
  conn.send({ type: 'joined', token: p.token, id: p.id });
  conn.send({ type: 'chatHistory', msgs: chatHistory });
  commit();
}

function handleChat(conn, msg) {
  const p = game.players.find((x) => x.id === conn.playerId);
  if (!p) return;
  if (!game.settings.chat) return conn.send({ type: 'error', message: 'Chat is turned off by the admin' });
  const now = Date.now();
  let entry;
  if (msg.type === 'chat') {
    if (now - conn.lastChat < 400) return;
    const text = String(msg.text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!text) return;
    conn.lastChat = now;
    entry = { kind: 'chat', pid: p.id, name: p.name, avatar: p.avatar, text, t: now };
  } else {
    if (now - conn.lastSticker < 800) return;
    if (!STICKERS.includes(msg.sticker)) return;
    conn.lastSticker = now;
    entry = { kind: 'sticker', pid: p.id, name: p.name, avatar: p.avatar, sticker: msg.sticker, t: now };
  }
  chatHistory.push(entry);
  if (chatHistory.length > 60) chatHistory.shift();
  broadcastAll({ type: 'chat', msg: entry });
}

function handleMessage(conn, text) {
  let msg;
  try { msg = JSON.parse(text); } catch { return; }
  if (!msg || typeof msg.type !== 'string') return;
  if (msg.type === 'join') return doJoin(conn, msg);

  const pid = conn.playerId;
  if (!pid) return;
  if (msg.type === 'chat' || msg.type === 'sticker') return handleChat(conn, msg);

  const isAdmin = pid === game.hostId();
  const adminOnly = (fn) => (isAdmin ? fn() : { error: 'Only the admin can do that' });
  let res;
  switch (msg.type) {
    case 'start':
    case 'again': res = adminOnly(() => game.start()); break;
    case 'setSetting': res = adminOnly(() => game.setSetting(msg.key, msg.value)); break;
    case 'addBot': res = adminOnly(() => game.addBot()); break;
    case 'removeBot': res = adminOnly(() => game.removeBot(String(msg.id))); break;
    case 'play': res = game.playCard(pid, Number(msg.cardId), msg.color); break;
    case 'draw': res = game.drawCard(pid); break;
    case 'pass': res = game.pass(pid); break;
    case 'uno': res = game.callUno(pid); break;
    case 'catch': res = game.catchUno(pid); break;
    case 'skipAway': res = game.skipAway(pid); break;
    case 'leave':
      game.leave(pid);
      conn.playerId = null;
      conn.send({ type: 'left' });
      commit();
      return;
    default: return;
  }
  if (res && res.error) conn.send({ type: 'error', message: res.error });
  commit();
}

// ---------- Start ----------
function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if ((i.family === 'IPv4' || i.family === 4) && !i.internal) out.push(i.address);
    }
  }
  return out;
}

server.listen(PORT, '0.0.0.0', () => {
  console.log('\nUNO server is running.\n');
  console.log('  On this computer:  http://localhost:' + PORT);
  for (const ip of lanAddresses()) console.log('  Other devices:     http://' + ip + ':' + PORT);
  console.log('\nAll devices must be on the same Wi-Fi / network. Press Ctrl+C to stop.\n');
});