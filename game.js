'use strict';
// UNO game rules, room settings, bots and events. Pure logic: no networking in this file.
const crypto = require('crypto');

const COLORS = ['red', 'yellow', 'green', 'blue'];
const MAX_PLAYERS = 10;
const AVATARS = ['😀', '😎', '🤠', '🥳', '🦊', '🐼', '🐯', '🦄', '🐙', '👽', '🦁', '🐵'];
const STICKERS = [
  '😂', '🔥', '😎', '😭', '👏', '🤯', '😡', '🥳', '💀', '🫡', '😏', '🙏', '🎉', '👀', '💪', '🤝',
  'GG!', 'Nice one!', 'Oops!', 'Your turn!', 'UNO?', 'Hurry up!', 'Revenge!', 'Wow!',
];
const BOT_NAMES = ['Ravi', 'Simran', 'Arjun', 'Priya', 'Kabir', 'Meera', 'Rohan', 'Ananya', 'Dev', 'Isha'];
const TIMER_OPTIONS = [0, 15, 30, 60];

function buildDeck() {
  const deck = [];
  let id = 0;
  const add = (color, value) => deck.push({ id: id++, color, value });
  for (const c of COLORS) {
    add(c, '0');
    for (let n = 1; n <= 9; n++) { add(c, String(n)); add(c, String(n)); }
    for (const v of ['skip', 'reverse', 'draw2']) { add(c, v); add(c, v); }
  }
  for (let i = 0; i < 4; i++) { add('wild', 'wild'); add('wild', 'wild4'); }
  return deck; // 108 cards
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const isNumber = (card) => /^\d$/.test(card.value);

function points(card) {
  if (card.color === 'wild') return 50;
  if (isNumber(card)) return Number(card.value);
  return 20;
}

const ok = () => ({ ok: true });
const fail = (message) => ({ error: message });
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

class Game {
  constructor() {
    this.players = [];
    this.state = 'lobby'; // lobby | playing | ended
    this.log = [];
    this.events = [];
    this.nextId = 1;
    this.round = 0;
    // Room settings, controlled by the admin only.
    this.settings = { suggestions: true, chat: true, stacking: false, timer: 0 };
    this.resetRound();
  }

  resetRound() {
    this.drawPile = [];
    this.discard = [];
    this.currentColor = null;
    this.turn = 0;
    this.dir = 1;
    this.drawnCardId = null; // card drawn this turn that may still be played
    this.unoTarget = null;   // player who forgot to call UNO and can be caught
    this.winnerId = null;
    this.pending = 0;        // stacked +2/+4 cards waiting to be drawn
    this.pendingType = null; // 'draw2' | 'wild4'
    this.deadline = 0;       // turn timer deadline (ms timestamp), 0 = no timer
  }

  say(msg) {
    this.log.push(msg);
    if (this.log.length > 30) this.log.shift();
  }

  emit(kind, data) { this.events.push({ kind, ...data }); }

  takeEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }

  // The admin is the first connected human player.
  hostId() {
    const h = this.players.find((p) => p.connected && !p.bot);
    return h ? h.id : null;
  }

  hasHuman() { return this.players.some((p) => p.connected && !p.bot); }

  setSetting(key, value) {
    if (!has(this.settings, key)) return fail('Unknown setting');
    if (key === 'timer') {
      const n = Number(value);
      if (!TIMER_OPTIONS.includes(n)) return fail('Invalid timer value');
      this.settings.timer = n;
      this.armTimer();
    } else {
      this.settings[key] = !!value;
    }
    const names = { suggestions: 'Suggestions', chat: 'Chat & stickers', stacking: 'Stack +2/+4', timer: 'Turn timer' };
    const shown = key === 'timer' ? (this.settings.timer ? this.settings.timer + 's' : 'OFF') : (this.settings[key] ? 'ON' : 'OFF');
    this.say('Admin set ' + names[key] + ': ' + shown);
    return ok();
  }

  armTimer() {
    this.deadline = (this.state === 'playing' && this.settings.timer > 0) ? Date.now() + this.settings.timer * 1000 : 0;
  }

  setTurn(i) {
    this.turn = i;
    this.armTimer();
  }

  addPlayer(name, avatar, bot = false) {
    const base = name || 'Player ' + (this.players.length + 1);
    let finalName = base;
    let n = 2;
    while (this.players.some((p) => p.name === finalName)) finalName = base + ' ' + n++;
    const p = {
      id: 'p' + this.nextId++,
      token: crypto.randomBytes(12).toString('hex'),
      name: finalName,
      avatar: bot ? '🤖' : (AVATARS.includes(avatar) ? avatar : AVATARS[Math.floor(Math.random() * AVATARS.length)]),
      bot,
      hand: [],
      connected: true,
      saidUno: false,
      score: 0,
    };
    this.players.push(p);
    this.say(p.name + ' joined');
    return p;
  }

  addBot() {
    if (this.state === 'playing') return fail('Bots can only be added between rounds');
    if (this.players.length >= MAX_PLAYERS) return fail('The room is full');
    const used = new Set(this.players.map((p) => p.name));
    const free = BOT_NAMES.filter((n) => !used.has(n + ' (bot)'));
    const name = (free.length ? free[Math.floor(Math.random() * free.length)] : 'Bot' + this.nextId) + ' (bot)';
    this.addPlayer(name, null, true);
    return ok();
  }

  removeBot(id) {
    if (this.state === 'playing') return fail('Bots can only be removed between rounds');
    const i = this.players.findIndex((p) => p.id === id && p.bot);
    if (i < 0) return fail('No such bot');
    this.say(this.players[i].name + ' left');
    this.players.splice(i, 1);
    return ok();
  }

  disconnect(id) {
    const i = this.players.findIndex((p) => p.id === id);
    if (i < 0) return;
    const p = this.players[i];
    p.connected = false;
    if (this.state === 'lobby') {
      this.players.splice(i, 1);
      this.say(p.name + ' left');
    } else {
      this.say(p.name + ' lost connection');
    }
  }

  // Player pressed "Leave room" on purpose.
  leave(id) {
    const i = this.players.findIndex((p) => p.id === id);
    if (i < 0) return;
    const p = this.players[i];
    if (this.state === 'playing') {
      p.connected = false;
      this.say(p.name + ' left the game');
    } else {
      this.players.splice(i, 1);
      this.say(p.name + ' left');
    }
  }

  start() {
    if (this.state === 'playing') return fail('A round is already running');
    this.players = this.players.filter((p) => p.connected);
    if (this.players.length < 2) return fail('Need at least 2 players (you can add bots)');
    if (!this.hasHuman()) return fail('Need at least one human player');
    this.resetRound();
    this.round++;
    this.drawPile = shuffle(buildDeck());
    for (const p of this.players) { p.hand = []; p.saidUno = false; }
    for (let i = 0; i < 7; i++) for (const p of this.players) p.hand.push(this.drawPile.pop());
    // First discard must be a plain number card.
    let first = null;
    while (!first) {
      const c = this.drawPile.pop();
      if (isNumber(c)) first = c; else this.drawPile.unshift(c);
    }
    this.discard.push(first);
    this.currentColor = first.color;
    this.state = 'playing';
    this.setTurn(Math.floor(Math.random() * this.players.length));
    this.say('Round ' + this.round + '! ' + this.players[this.turn].name + ' goes first');
    this.emit('start', {});
    return ok();
  }

  top() { return this.discard[this.discard.length - 1]; }

  next(from, steps = 1) {
    const n = this.players.length;
    return (((from + this.dir * steps) % n) + n) % n;
  }

  reshuffle() {
    if (this.discard.length <= 1) return;
    const top = this.discard.pop();
    this.drawPile = shuffle(this.discard);
    this.discard = [top];
  }

  draw(n) {
    const out = [];
    for (let i = 0; i < n; i++) {
      if (this.drawPile.length === 0) this.reshuffle();
      if (this.drawPile.length === 0) break;
      out.push(this.drawPile.pop());
    }
    return out;
  }

  isPlayable(player, card) {
    if (this.drawnCardId !== null && card.id !== this.drawnCardId) return false;
    // While +2/+4 cards are stacked, only the same kind of card may be played.
    if (this.pending > 0) return card.value === this.pendingType;
    if (card.value === 'wild4') return !player.hand.some((c) => c.color === this.currentColor);
    if (card.color === 'wild') return true;
    return card.color === this.currentColor || card.value === this.top().value;
  }

  playCard(pid, cardId, color) {
    if (this.state !== 'playing') return fail('No round is running');
    const idx = this.players.findIndex((p) => p.id === pid);
    if (idx !== this.turn) return fail('It is not your turn');
    const p = this.players[idx];
    const ci = p.hand.findIndex((c) => c.id === cardId);
    if (ci < 0) return fail('You do not have that card');
    const card = p.hand[ci];
    if (!this.isPlayable(p, card)) {
      let m = 'You cannot play that card';
      if (this.pending > 0) m = 'Play a ' + (this.pendingType === 'draw2' ? '+2' : '+4') + ' to stack it, or draw ' + this.pending + ' cards';
      else if (card.value === 'wild4') m = 'Wild +4 only works when you have no card of the current colour';
      return fail(m);
    }
    if (card.color === 'wild' && !COLORS.includes(color)) return fail('Choose a colour');

    p.hand.splice(ci, 1);
    this.discard.push(card);
    this.currentColor = card.color === 'wild' ? color : card.color;
    this.drawnCardId = null;
    this.unoTarget = (p.hand.length === 1 && !p.saidUno) ? p.id : null;
    this.emit('play', { by: p.id, card: { color: card.color, value: card.value }, color: this.currentColor });

    let steps = 1;
    const victim = this.players[this.next(idx)];
    switch (card.value) {
      case 'skip':
        steps = 2;
        this.say(p.name + ' skipped ' + victim.name);
        break;
      case 'reverse':
        if (this.players.length === 2) { steps = 2; } else { this.dir *= -1; }
        this.say(p.name + ' reversed direction');
        break;
      case 'draw2':
        if (this.settings.stacking) {
          this.pending += 2; this.pendingType = 'draw2';
          this.say(p.name + ' played +2 (' + this.pending + ' to draw)');
        } else {
          victim.hand.push(...this.draw(2));
          victim.saidUno = false;
          steps = 2;
          this.say(p.name + ' made ' + victim.name + ' draw 2');
        }
        break;
      case 'wild4':
        if (this.settings.stacking) {
          this.pending += 4; this.pendingType = 'wild4';
          this.say(p.name + ' played +4 (' + this.currentColor + ', ' + this.pending + ' to draw)');
        } else {
          victim.hand.push(...this.draw(4));
          victim.saidUno = false;
          steps = 2;
          this.say(p.name + ' played +4 (' + this.currentColor + ') - ' + victim.name + ' draws 4');
        }
        break;
      case 'wild':
        this.say(p.name + ' chose ' + this.currentColor);
        break;
      default:
        this.say(p.name + ' played ' + card.color + ' ' + card.value);
    }

    if (p.hand.length === 0) {
      if (this.pending > 0) { // winning card was a stacked +2/+4: next player still draws
        victim.hand.push(...this.draw(this.pending));
        this.pending = 0; this.pendingType = null;
      }
      this.endRound(p);
      return ok();
    }
    this.setTurn(this.next(idx, steps));
    return ok();
  }

  drawCard(pid) {
    if (this.state !== 'playing') return fail('No round is running');
    const idx = this.players.findIndex((p) => p.id === pid);
    if (idx !== this.turn) return fail('It is not your turn');
    if (this.drawnCardId !== null) return fail('You already drew - play that card or pass');
    const p = this.players[idx];
    this.unoTarget = null;

    if (this.pending > 0) { // take all stacked cards, turn ends
      const cards = this.draw(this.pending);
      p.hand.push(...cards);
      p.saidUno = false;
      this.pending = 0; this.pendingType = null;
      this.say(p.name + ' drew ' + cards.length + ' cards');
      this.emit('draw', { by: p.id, n: cards.length });
      this.setTurn(this.next(idx));
      return ok();
    }

    const [c] = this.draw(1);
    if (!c) {
      this.say('No cards left to draw');
      this.setTurn(this.next(idx));
      return ok();
    }
    p.hand.push(c);
    p.saidUno = false;
    this.say(p.name + ' drew a card');
    this.emit('draw', { by: p.id, n: 1 });
    if (!this.settings.suggestions || this.isPlayable(p, c)) {
      // With suggestions OFF the turn never ends by itself, so nobody can tell whether the card was playable.
      this.drawnCardId = c.id;
    } else {
      this.setTurn(this.next(idx));
    }
    return ok();
  }

  pass(pid) {
    if (this.state !== 'playing') return fail('No round is running');
    const idx = this.players.findIndex((p) => p.id === pid);
    if (idx !== this.turn) return fail('It is not your turn');
    if (this.drawnCardId === null) return fail('Draw a card first');
    this.drawnCardId = null;
    this.unoTarget = null;
    this.say(this.players[idx].name + ' passed');
    this.setTurn(this.next(idx));
    return ok();
  }

  callUno(pid) {
    if (this.state !== 'playing') return fail('No round is running');
    const p = this.players.find((x) => x.id === pid);
    if (!p) return fail('Unknown player');
    if (p.hand.length > 2) return fail('You can call UNO when you have 2 or fewer cards');
    if (p.saidUno) return fail('You already called UNO');
    p.saidUno = true;
    if (this.unoTarget === p.id) this.unoTarget = null;
    this.say(p.name + ' says UNO!');
    this.emit('uno', { by: p.id });
    return ok();
  }

  catchUno(pid) {
    if (this.state !== 'playing') return fail('No round is running');
    if (!this.unoTarget || this.unoTarget === pid) return fail('Nobody to catch');
    const target = this.players.find((p) => p.id === this.unoTarget);
    const catcher = this.players.find((p) => p.id === pid);
    if (!target || !catcher) return fail('Unknown player');
    target.hand.push(...this.draw(2));
    target.saidUno = false;
    this.unoTarget = null;
    this.say(catcher.name + ' caught ' + target.name + ' - draws 2!');
    this.emit('catch', { by: catcher.id, target: target.id });
    return ok();
  }

  // If the player whose turn it is lost connection, anyone can move the game on.
  skipAway(pid) {
    if (this.state !== 'playing') return fail('No round is running');
    if (!this.players.some((p) => p.id === pid)) return fail('Unknown player');
    const cur = this.players[this.turn];
    if (cur.connected) return fail(cur.name + ' is still connected');
    const n = this.pending > 0 ? this.pending : 1;
    cur.hand.push(...this.draw(n));
    cur.saidUno = false;
    this.pending = 0; this.pendingType = null;
    this.drawnCardId = null;
    this.unoTarget = null;
    this.say(cur.name + ' is away - turn skipped');
    this.setTurn(this.next(this.turn));
    return ok();
  }

  // Called regularly by the server. Handles the turn timer. Returns true if the state changed.
  tick(now = Date.now()) {
    if (this.state !== 'playing' || !this.deadline || now < this.deadline) return false;
    const p = this.players[this.turn];
    this.say(p.name + ' ran out of time');
    this.emit('timeout', { by: p.id });
    this.drawCard(p.id);
    if (this.state === 'playing' && this.players[this.turn] === p && this.drawnCardId !== null) this.pass(p.id);
    return true;
  }

  // ---------- Bots ----------
  botChoose(p, playable) {
    const counts = {};
    for (const c of p.hand) if (c.color !== 'wild') counts[c.color] = (counts[c.color] || 0) + 1;
    const nextP = this.players[this.next(this.turn)];
    const danger = !!nextP && nextP.hand.length <= 2;
    let best = null;
    let bestScore = -1e9;
    for (const c of playable) {
      let s = Math.random();
      if (c.color === 'wild') s -= c.value === 'wild4' ? 8 : 5;
      else { s += counts[c.color] || 0; if (!isNumber(c)) s += 2; }
      if (danger && (c.value === 'skip' || c.value === 'draw2' || c.value === 'wild4')) s += 12;
      if (s > bestScore) { bestScore = s; best = c; }
    }
    return best;
  }

  botColor(p, card) {
    const counts = { red: 0, yellow: 0, green: 0, blue: 0 };
    for (const c of p.hand) if (c.color !== 'wild' && c.id !== card.id) counts[c.color]++;
    let best = COLORS[Math.floor(Math.random() * 4)];
    let m = 0;
    for (const col of COLORS) if (counts[col] > m) { m = counts[col]; best = col; }
    return best;
  }

  // Performs ONE bot action if it is a bot's turn. Returns true if something happened.
  botStep() {
    if (this.state !== 'playing') return false;
    const p = this.players[this.turn];
    if (!p || !p.bot) return false;
    if (p.hand.length === 2 && !p.saidUno && Math.random() < 0.75) this.callUno(p.id); // sometimes forgets
    const playable = p.hand.filter((c) => this.isPlayable(p, c));
    if (playable.length) {
      const card = this.botChoose(p, playable);
      const color = card.color === 'wild' ? this.botColor(p, card) : undefined;
      return !this.playCard(p.id, card.id, color).error;
    }
    if (this.drawnCardId !== null) return !this.pass(p.id).error;
    return !this.drawCard(p.id).error;
  }

  endRound(winner) {
    this.state = 'ended';
    this.winnerId = winner.id;
    this.unoTarget = null;
    this.drawnCardId = null;
    this.deadline = 0;
    let total = 0;
    for (const p of this.players) if (p !== winner) for (const c of p.hand) total += points(c);
    winner.score += total;
    this.say(winner.name + ' wins the round and scores ' + total + ' points!');
    this.emit('win', { by: winner.id, points: total });
  }

  view(pid) {
    const idx = this.players.findIndex((p) => p.id === pid);
    const me = idx >= 0 ? this.players[idx] : null;
    const playing = this.state === 'playing';
    const myTurn = playing && idx === this.turn;
    return {
      type: 'state',
      state: this.state,
      round: this.round,
      you: pid,
      hostId: this.hostId(),
      settings: { ...this.settings },
      players: this.players.map((p) => ({
        id: p.id, name: p.name, avatar: p.avatar, bot: p.bot, count: p.hand.length,
        connected: p.connected, score: p.score, saidUno: p.saidUno,
      })),
      hand: me ? me.hand.map((c) => ({ ...c, playable: this.settings.suggestions && myTurn && this.isPlayable(me, c) })) : [],
      top: this.discard.length ? this.top() : null,
      color: this.currentColor,
      turnId: playing ? this.players[this.turn].id : null,
      dir: this.dir,
      pile: this.drawPile.length,
      pending: this.pending,
      pendingType: this.pendingType,
      timerMs: playing && this.deadline ? Math.max(0, this.deadline - Date.now()) : 0,
      drewCard: !!(myTurn && this.drawnCardId !== null),
      unoTarget: this.unoTarget,
      winnerId: this.winnerId,
      log: this.log.slice(-6),
    };
  }
}

module.exports = { Game, COLORS, MAX_PLAYERS, AVATARS, STICKERS, buildDeck };