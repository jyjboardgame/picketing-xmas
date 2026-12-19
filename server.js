'use strict';
// 케콘티 실시간 게임 서버: 모든 판정은 서버(game.js)에서만, 각 기기에는 본인용으로 걸러진 상태만 전송
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const G = require('./game');
const QRCode = require('qrcode');

const PORT = Number(process.env.PORT) || 3000;
const SAVE_FILE = process.env.SAVE_FILE || path.join(__dirname, 'runtime', 'rooms.json');
const ROOM_TTL_MS = 48 * 3600 * 1000;
const HOST_TAKEOVER_MS = 30 * 1000;

// 백업 암호화 키: Render 환경변수 BACKUP_SECRET (없으면 임시 키 → 서버 재시작 후 복원 불가)
let SECRET = process.env.BACKUP_SECRET;
if (!SECRET) {
  SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('[경고] BACKUP_SECRET 환경변수가 없습니다. 서버가 재시작되면 휴대폰 백업으로 방을 복원할 수 없습니다.');
}
const KEY = crypto.createHash('sha256').update(SECRET).digest();

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const newToken = () => crypto.randomBytes(24).toString('base64url');
const newId = () => crypto.randomBytes(6).toString('hex');
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function encrypt(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}
function decrypt(b64) {
  const buf = Buffer.from(String(b64), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'));
}

// ── 저장소 ─────────────────────────────────────────────────────────────────
const rooms = new Map();          // code -> room
const presence = new Map();       // code -> Map(playerId -> { sockets:Set, lastSeen })

function load() {
  try {
    const arr = JSON.parse(fs.readFileSync(SAVE_FILE, 'utf8'));
    for (const r of arr) if (Date.now() - r.updatedAt < ROOM_TTL_MS) rooms.set(r.code, r);
    console.log(`[저장소] 방 ${rooms.size}개 복원`);
  } catch { /* 첫 실행 */ }
}
let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(SAVE_FILE), { recursive: true });
      const tmp = SAVE_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify([...rooms.values()]));
      fs.renameSync(tmp, SAVE_FILE);
    } catch (e) { console.error('[저장 실패]', e.message); }
  }, 300);
}
setInterval(() => {
  for (const [code, r] of rooms) if (Date.now() - r.updatedAt > ROOM_TTL_MS) { rooms.delete(code); presence.delete(code); }
}, 3600 * 1000).unref();

function presenceOf(code) {
  if (!presence.has(code)) presence.set(code, new Map());
  return presence.get(code);
}
function isOnline(code, pid) {
  const p = presence.get(code)?.get(pid);
  return !!p && p.sockets.size > 0;
}

// ── HTTP ───────────────────────────────────────────────────────────────────
const app = express();
app.disable('x-powered-by');
app.get('/favicon.ico', (_req, res) => res.status(204).end());
app.get('/healthz', (_req, res) => res.type('text').send('ok'));
app.get('/api/concerts', (_req, res) => res.json(G.CONCERTS));
app.get('/api/qr', async (req, res) => {
  const code = String(req.query.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0];
  const url = `${proto}://${req.headers.host}/?room=${code}`;
  try { res.type('image/svg+xml').send(await QRCode.toString(url, { type: 'svg', margin: 1, color: { dark: '#0f1030', light: '#ffffff' } })); }
  catch { res.status(500).end(); }
});
app.get('/api/rules', (_req, res) => res.json({ CONFIG: G.CONFIG, ITEMS: G.ITEMS, ITEM_ORDER: G.ITEM_ORDER }));
// 폴더 없이 한 곳에 둔 파일 중 화면용 파일만 공개
const PUBLIC_FILES = new Set(['index.html', 'app.js', 'xmas.js', 'style.css', 'title.woff2']);
const sendFile = (res, name) => res.sendFile(path.join(__dirname, name), { maxAge: '5m' });
app.get('/', (_req, res) => sendFile(res, 'index.html'));
app.get('/:name', (req, res, next) => PUBLIC_FILES.has(req.params.name) ? sendFile(res, req.params.name) : next());
app.get('/cards/:name', (req, res, next) =>
  /^(card(0[1-9]|[1-4]\d|50)\.jpg|photo-frames\.json)$/.test(req.params.name) ? sendFile(res, req.params.name) : next());

const server = http.createServer(app);
// 끊긴 휴대폰을 20초 안에 감지(기존 최대 45초)
const io = new Server(server, { pingInterval: 10000, pingTimeout: 10000, maxHttpBufferSize: 2e6 });

// ── 상태 전송 ─────────────────────────────────────────────────────────────
// 백업은 단계가 바뀔 때·10번에 한 번만 보냄(매 탭마다 보내던 것을 줄임)
const lastBackup = new Map(); // code -> { key, version }
function broadcast(room) {
  scheduleSave();
  const key = room.phase + ':' + room.roundNo;
  const lb = lastBackup.get(room.code);
  let blob = null;
  if (!lb || lb.key !== key || room.version - lb.version >= 10) { blob = encrypt(room); lastBackup.set(room.code, { key, version: room.version }); }
  const pres = presenceOf(room.code);
  for (const [pid, info] of pres) {
    if (!room.players[pid]) continue;
    const view = decorate(room, G.viewFor(room, pid));
    const msg = blob ? { view, backup: { code: room.code, version: room.version, blob } } : { view };
    for (const sid of info.sockets) io.to(sid).emit('state', msg);
  }
}
function decorate(room, view) {
  for (const p of view.players) p.online = isOnline(room.code, p.id);
  const host = presence.get(room.code)?.get(room.hostId);
  view.hostOffline = !isOnline(room.code, room.hostId);
  view.hostOfflineSince = view.hostOffline && host ? host.lastSeen : null;
  view.canTakeHost = view.hostOffline && (!host || Date.now() - host.lastSeen > HOST_TAKEOVER_MS);
  return view;
}

function logPresence(room, pid, what) {
  const pres = presence.get(room.code);
  const online = room.seatOrder.filter(id => pres?.get(id)?.sockets.size).length;
  console.log(`[연결] 방 ${room.code} R${room.roundNo} ${room.phase} · ${room.players[pid]?.nickname ?? '?'} ${what} (접속 ${online}/${room.seatOrder.length})`);
}
function bind(socket, code, pid) {
  const old = socket.data;
  if (old?.code) unbind(socket);
  socket.data = { code, pid };
  socket.join('room:' + code);
  const pres = presenceOf(code);
  if (!pres.has(pid)) pres.set(pid, { sockets: new Set(), lastSeen: Date.now() });
  pres.get(pid).sockets.add(socket.id);
  pres.get(pid).lastSeen = Date.now();
}
function unbind(socket) {
  const { code, pid } = socket.data || {};
  if (!code) return;
  const info = presence.get(code)?.get(pid);
  if (info) { info.sockets.delete(socket.id); info.lastSeen = Date.now(); }
  socket.leave('room:' + code);
  socket.data = {};
}

// ── 소켓 이벤트 ──────────────────────────────────────────────────────────
const HANDLERS = {
  setReady: (room, pid, a) => G.setReady(room, pid, a.ready),
  setNickname: (room, pid, a) => G.setNickname(room, pid, a.nickname),
  pause: (room, pid) => G.pauseTimer(room, pid),
  resume: (room, pid) => G.resumeTimer(room, pid),
  removePlayer: (room, pid, a) => G.removePlayer(room, pid, a.playerId),
  setOptions: (room, pid, a) => G.setOptions(room, pid, a),
  startGame: (room, pid) => G.startGame(room, pid),
  setSeatOrder: (room, pid, a) => G.setSeatOrder(room, pid, a.order),
  setFirstPlayer: (room, pid, a) => G.setFirstPlayer(room, pid, a.playerId),
  confirmSetup: (room, pid) => G.confirmSetup(room, pid),
  setSpeed: (room, pid, a) => G.setSpeed(room, pid, a.value),
  setConcert: (room, pid, a) => G.setConcert(room, pid, { concertId: a.concertId, roundNo: a.roundNo }),
  revealConcert: (room, pid, a) => G.revealConcert(room, pid, { roundNo: a.roundNo }),
  submit: (room, pid, a) => G.submitSelection(room, pid, {
    stage: a.stage, roundNo: a.roundNo, action: a.action, seatId: a.seatId ?? null, itemId: a.itemId ?? null }),
  retry: (room, pid, a) => G.chooseRetry(room, pid, { roundNo: a.roundNo, join: a.join }),
  soloBuy: (room, pid, a) => G.soloBuy(room, pid, { roundNo: a.roundNo, seatId: a.seatId, giveUp: !!a.giveUp }),
  video: (room, pid, a) => G.chooseVideo(room, pid, { roundNo: a.roundNo, watch: a.watch }),
  endGame: (room, pid) => G.endGame(room, pid),
  readyNext: (room, pid, a) => G.readyNext(room, pid, { roundNo: a.roundNo }),
  buyUpgrade: (room, pid, a) => G.buyUpgrade(room, pid, { roundNo: a.roundNo }),
  speedChange: (room, pid, a) => G.speedChange(room, pid, { roundNo: a.roundNo }),
  openLucky: (room, pid, a) => G.openLucky(room, pid, { stage: a.stage, roundNo: a.roundNo }),
  takeHost: (room, pid) => {
    const host = presence.get(room.code)?.get(room.hostId);
    if (pid === room.hostId) return;
    if (isOnline(room.code, room.hostId)) throw new G.GameError('방장이 접속 중입니다.');
    if (host && Date.now() - host.lastSeen < HOST_TAKEOVER_MS) throw new G.GameError('방장 연결이 끊긴 지 30초가 지나야 넘겨받을 수 있습니다.');
    room.hostId = pid; room.version += 1; room.updatedAt = Date.now();
  },
  giveHost: (room, pid, a) => {
    if (pid !== room.hostId) throw new G.GameError('방장만 넘길 수 있습니다.');
    if (!room.players[a.playerId]) throw new G.GameError('없는 참가자입니다.');
    room.hostId = a.playerId; room.version += 1; room.updatedAt = Date.now();
  },
};

io.on('connection', (socket) => {
  socket.data = {};
  let created = 0;
  const safe = (fn) => (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try { reply({ ok: true, ...(fn(payload || {}) || {}) }); }
    catch (e) {
      if (e instanceof G.GameError) reply({ ok: false, error: e.message, code: e.code });
      else { console.error('[오류]', e); reply({ ok: false, error: '서버 오류가 발생했습니다. 다시 시도해 주세요.' }); }
    }
  };
  const err = (msg, code) => { const e = new G.GameError(msg); e.code = code; throw e; };

  socket.on('create', safe(({ nickname, mode }) => {
    if (++created > 5) err('방을 너무 많이 만들었습니다.');
    let code;
    do { code = Array.from({ length: 4 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join(''); } while (rooms.has(code));
    const token = newToken(); const pid = newId();
    const room = G.createRoom({ code, hostId: pid, nickname, tokenHash: sha(token), mode });
    rooms.set(code, room);
    bind(socket, code, pid);
    setImmediate(() => broadcast(room));
    return { code, token, playerId: pid };
  }));

  socket.on('join', safe(({ code, nickname }) => {
    const room = rooms.get(String(code || '').trim().toUpperCase());
    if (!room) err('방 코드를 찾을 수 없습니다.', 'NO_ROOM');
    const token = newToken(); const pid = newId();
    G.joinRoom(room, { playerId: pid, nickname, tokenHash: sha(token) });
    bind(socket, room.code, pid);
    setImmediate(() => broadcast(room));
    return { code: room.code, token, playerId: pid };
  }));

  socket.on('resume', safe(({ code, token }) => {
    const room = rooms.get(String(code || '').toUpperCase());
    if (!room) err('방이 서버에 없습니다.', 'NO_ROOM');
    const h = sha(token);
    const p = Object.values(room.players).find(x => x.tokenHash === h);
    if (!p || p.left) err('이 방의 참가자 정보가 아닙니다.', 'BAD_TOKEN');
    bind(socket, room.code, p.id);
    lastBackup.delete(room.code); // 다시 들어온 기기에 백업을 새로 줌
    logPresence(room, p.id, '재접속');
    setImmediate(() => broadcast(room));
    return { code: room.code, playerId: p.id };
  }));

  // 서버 재시작 등으로 방이 사라진 경우: 참가자 휴대폰의 암호화 백업으로 복원
  socket.on('restore', safe(({ code, token, blob }) => {
    code = String(code || '').toUpperCase();
    if (rooms.has(code)) err('방이 이미 있습니다. 다시 접속합니다.', 'EXISTS');
    let snap;
    try { snap = decrypt(blob); } catch { err('백업을 읽을 수 없습니다. (서버 BACKUP_SECRET 설정 확인)', 'BAD_BACKUP'); }
    if (snap.code !== code) err('백업의 방 코드가 다릅니다.', 'BAD_BACKUP');
    const h = sha(token);
    const p = Object.values(snap.players).find(x => x.tokenHash === h);
    if (!p) err('이 백업의 참가자가 아닙니다.', 'BAD_TOKEN');
    snap.version += 1; snap.updatedAt = Date.now();
    rooms.set(code, snap);
    console.log(`[복원] 방 ${code} R${snap.roundNo} ${snap.phase} (by ${p.nickname})`);
    bind(socket, code, p.id);
    setImmediate(() => broadcast(snap));
    return { code, playerId: p.id, restored: true };
  }));

  socket.on('leaveRoom', safe(() => {
    const { code, pid } = socket.data || {};
    const room = code && rooms.get(code);
    unbind(socket);
    if (!room || !room.players[pid]) return;
    const { empty } = G.leaveRoom(room, pid);
    // 나간 사람의 다른 기기 연결도 정리
    presence.get(code)?.delete(pid);
    if (empty) { rooms.delete(code); presence.delete(code); scheduleSave(); return; }
    broadcast(room);
  }));

  socket.on('action', safe(({ type, ...args }) => {
    const { code, pid } = socket.data || {};
    const room = code && rooms.get(code);
    if (!room || !room.players[pid] || room.players[pid].left) err('방에 접속되어 있지 않습니다.', 'NOT_BOUND');
    const h = HANDLERS[type];
    if (!h) err('알 수 없는 동작입니다.');
    const result = h(room, pid, args);
    broadcast(room);
    return { result };
  }));

  socket.on('disconnect', (reason) => {
    const { code, pid } = socket.data || {};
    unbind(socket);
    const room = code && rooms.get(code);
    if (room && room.players[pid]) logPresence(room, pid, `끊김(${reason})`);
    if (room) setTimeout(() => rooms.get(code) === room && broadcast(room), 50);
  });
});

// 방장 넘겨받기 버튼 활성화를 위해 주기적으로 방장 오프라인 방에 상태 재전송
setInterval(() => {
  for (const room of rooms.values()) if (!isOnline(room.code, room.hostId) && presence.get(room.code)?.size) broadcast(room);
}, 10000).unref();

// 예매 제한시간: 서버가 시간을 재고 끝나면 자동 판정
setInterval(() => {
  for (const room of rooms.values()) {
    try { if (G.tick(room)) broadcast(room); } catch (e) { console.error('[tick 오류]', e); }
  }
}, 250).unref();

load();
server.listen(PORT, () => console.log(`피켓팅의 신 크리스마스 서버 실행 중: http://localhost:${PORT}`));

module.exports = { server, io, rooms };
