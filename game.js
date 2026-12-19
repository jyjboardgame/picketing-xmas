'use strict';
// 피켓팅의 신 크리스마스 에디션 — 규칙 엔진 (영구강화·스피드 체인지·럭키박스·산타의 선물)
// 네트워크와 무관한 순수 로직. 모든 판정은 여기서만 이루어집니다.

const CONCERTS = require('./concerts.json');
const CONCERT_BY_ID = new Map(CONCERTS.map(c => [c.id, c]));

const CONFIG = {
  MIN_PLAYERS: 3,
  MAX_PLAYERS: 8,
  TOTAL_ROUNDS: 10,
  START_MONEY: 30,          // 크리스마스 에디션: 30원으로 시작
  ROUND_INCOME: 15,         // 방장이 '다음 라운드로'를 누르면 지급 (2~10라운드, 9회)
  SANTA_GIFTS: { 3: 10, 6: 10 },   // 산타의 선물: 3·6라운드가 끝나면 전원 +10원
  UPGRADE_COST: 25,         // 영구강화: SPEED 영구 +1 (취켓팅 포함), 산 사람은 직장동료 못 씀
  SWAP_COST: 10,            // 스피드 체인지: SPEED 공개 후·공연 공개 전, 라운드당 선착순 1명
  LUCKY_MAX: 5,             // 럭키박스: +0 ~ +5
  RETRY_PRICE_RATE: 1.5,    // 취켓팅 가격 = 원가 × 1.5 (올림), 만족도는 전부
  VIDEO_COST: 5,
  VIDEO_SCORE: 3,
  VIDEO_MIN_STREAK: 2,
  TIMER_CHOICES: [30, 45, 60],
  DEFAULT_TIMER: 30,
  PREOPEN_MS: 7000,           // 공연 공개 후 예매 시작까지 카드 살펴보는 시간
  ONLINE_BANDS: { T: 4, M: 3, R: 3 }, // 온라인 모드 10라운드 구성: 빽빽 4 · 적당 3 · 여유 3
  SPEED_SETS: {
    3: [6, 7, 8, 9],          // 3인: 4장 중 3장만 분배(1장은 비공개로 빠짐)
    4: [6, 7, 8, 9],
    5: [6, 7, 7, 8, 9],
    6: [6, 7, 7, 8, 8, 9],
    7: [6, 6, 7, 7, 8, 8, 9],
    8: [6, 6, 7, 7, 8, 8, 9, 9],
  },
};

const ITEMS = {
  pc:        { id: 'pc',        name: '고성능 PC',        obj: '를', start: 2, cost: 2,  bonus: 1, desc: 'SPEED +1' },
  internet:  { id: 'internet',  name: '초고속 인터넷',    obj: '을', start: 2, cost: 5,  bonus: 2, desc: 'SPEED +2' },
  premium:   { id: 'premium',   name: '프리미엄 장비',    obj: '를', start: 2, cost: 8,  bonus: 3, desc: 'SPEED +3' },
  ultimate:  { id: 'ultimate',  name: '최첨단 장비',      obj: '를', start: 1, cost: 12, bonus: 4, desc: 'SPEED +4' },
  colleague: { id: 'colleague', name: '손 빠른 직장동료', obj: '를', start: 1, cost: 15, bonus: 0, desc: '기본 SPEED 6 → 12' },
  lucky:     { id: 'lucky',     name: '럭키박스',         obj: '를', start: 2, cost: 7,  bonus: 0, desc: 'SPEED +0~+5 랜덤' },
};
// 숫자를 소리 내어 읽었을 때 받침 여부로 조사 선택 (13이, 12가, 9가, 8이 …)
function numJosa(n, withFinal, withoutFinal) {
  const last = Math.abs(n) % 10;   // 0(십)·1(일)·3(삼)·6(육)·7(칠)·8(팔)은 받침 있음
  return [2, 4, 5, 9].includes(last) ? withoutFinal : withFinal;
}
const ITEM_ORDER = ['pc', 'internet', 'premium', 'ultimate', 'colleague', 'lucky'];

const PHASE = {
  LOBBY: 'LOBBY',                 // 접속·레디
  SETUP: 'SETUP',                 // 착석 순서·최초 선진입 입력
  SPEED_INPUT: 'SPEED_INPUT',     // 라운드 시작: 기본 SPEED 입력 → 방장 공연 번호 입력
  PRIMARY_SELECT: 'PRIMARY_SELECT', // 제한시간 내 예매
  PRIMARY_RESULT: 'PRIMARY_RESULT', // 결과 + 실패자 취켓팅 도전 예/아니오
  RETRY_SOLO: 'RETRY_SOLO',       // 도전자 1명: 남은 좌석 자유 선택(확정 구매)
  RETRY_SPEED: 'RETRY_SPEED',     // 도전자 2명 이상: SPEED 재분배 입력
  RETRY_SELECT: 'RETRY_SELECT',   // 제한시간 내 취켓팅
  VIDEO_SELECT: 'VIDEO_SELECT',
  ROUND_RESULT: 'ROUND_RESULT',   // 전원 '다음 라운드로'
  GAME_OVER: 'GAME_OVER',
};

class GameError extends Error {
  constructor(msg, code) { super(msg); this.name = 'GameError'; this.code = code; }
}
const fail = (msg) => { throw new GameError(msg); };
const retryPrice = (price) => Math.ceil(price * CONFIG.RETRY_PRICE_RATE);

// ── 생성/로비 ──────────────────────────────────────────────────────────────
function newPlayer(id, nickname, tokenHash) {
  return {
    id, nickname, tokenHash, ready: false,
    money: CONFIG.START_MONEY, score: 0, failStreak: 0, upgraded: false, upgradedRound: null,
    inventory: Object.fromEntries(ITEM_ORDER.map(k => [k, ITEMS[k].start])),
    tickets: [],   // { roundNo, concertId, seatId, stage, price, score }
    stats: { primaryWins: 0, retryWins: 0, itemsUsed: 0, colleagueRound: null, videos: 0, videoScore: 0, maxStreak: 0, swaps: 0, swapped: 0, lucky: [] },
  };
}

function cleanNick(n) {
  const s = String(n || '').trim().replace(/\s+/g, ' ').slice(0, 10);
  if (!s) fail('닉네임을 입력해 주세요.');
  return s;
}

function createRoom({ code, hostId, nickname, tokenHash, mode = 'offline', now = Date.now() }) {
  const room = {
    code, createdAt: now, updatedAt: now, version: 1,
    hostId, phase: PHASE.LOBBY, roundNo: 0,
    seatOrder: [hostId], firstIndex: 0, firstPlayerId: hostId,
    usedConcertIds: [],
    options: { timerSec: CONFIG.DEFAULT_TIMER, mode: mode === 'online' ? 'online' : 'offline', excludeBig: true },
    players: {}, round: null, history: [], deadline: null,
  };
  room.players[hostId] = newPlayer(hostId, cleanNick(nickname), tokenHash);
  return room;
}

function joinRoom(room, { playerId, nickname, tokenHash }) {
  if (room.phase !== PHASE.LOBBY) fail('이미 게임이 시작된 방입니다. 기존 참가자만 다시 접속할 수 있습니다.');
  if (room.seatOrder.length >= CONFIG.MAX_PLAYERS) fail(`최대 ${CONFIG.MAX_PLAYERS}명까지 참가할 수 있습니다.`);
  const nick = cleanNick(nickname);
  if (Object.values(room.players).some(p => p.nickname === nick)) fail('같은 닉네임이 이미 있습니다.');
  room.players[playerId] = newPlayer(playerId, nick, tokenHash);
  room.seatOrder.push(playerId);
  touch(room);
}

function setNickname(room, playerId, nickname) {
  if (![PHASE.LOBBY, PHASE.SETUP].includes(room.phase)) fail('이름은 게임 시작 전에만 바꿀 수 있습니다.');
  const nick = cleanNick(nickname);
  if (Object.values(room.players).some(p => p.id !== playerId && p.nickname === nick)) fail('같은 이름이 이미 있습니다.');
  room.players[playerId].nickname = nick;
  touch(room);
}

// 방장 일시정지: 남은 시간을 보관했다가 다시 시작하면 그만큼 이어서 진행
function pauseTimer(room, actorId, now = Date.now()) {
  requireHost(room, actorId);
  if (!stageOf(room.phase) || !room.deadline) fail(room.paused ? '이미 일시정지 중입니다.' : '지금은 멈출 시간이 없습니다.');
  if (room.openAt && now < room.openAt) fail('예매가 시작된 뒤에 멈출 수 있습니다.');
  room.paused = { remainingMs: Math.max(0, room.deadline - now) };
  room.deadline = null;
  touch(room);
}
function resumeTimer(room, actorId, now = Date.now()) {
  requireHost(room, actorId);
  if (!stageOf(room.phase) || !room.paused) fail('일시정지 상태가 아닙니다.');
  room.deadline = now + Math.max(room.paused.remainingMs, 3000); // 다시 시작 직후 최소 3초 보장
  room.paused = null;
  touch(room);
}

// ── 나가기 / 전체 종료 ─────────────────────────────────────────────────────
const activeIds = (room) => room.seatOrder.filter(pid => !room.players[pid].left);
function dropFromOrder(room, pid) {
  const i = room.seatOrder.indexOf(pid); if (i < 0) return;
  room.seatOrder.splice(i, 1);
  if (!room.seatOrder.length) return;
  if (i < room.firstIndex) room.firstIndex -= 1;
  room.firstIndex %= room.seatOrder.length;
}
function passHost(room, leaverId) {
  if (room.hostId !== leaverId) return;
  const next = room.seatOrder.find(pid => pid !== leaverId && !room.players[pid].left);
  if (next) room.hostId = next;
}
// 방장 '전체 게임 종료' 또는 인원 부족 → 대기실로. 남은 사람은 처음 상태(20원, 아이템 10개)로 초기화.
function resetToLobby(room, notice = null) {
  for (const pid of Object.keys(room.players)) if (room.players[pid].left) delete room.players[pid];
  room.seatOrder = room.seatOrder.filter(pid => room.players[pid]);
  for (const pid of room.seatOrder) {
    const o = room.players[pid];
    room.players[pid] = newPlayer(o.id, o.nickname, o.tokenHash);
  }
  Object.assign(room, { phase: PHASE.LOBBY, roundNo: 0, round: null, history: [], usedConcertIds: [],
    deadline: null, paused: null, openAt: null, bandPlan: null, firstIndex: 0, firstPlayerId: room.hostId, notice, gameNo: (room.gameNo || 1) + 1, santa: null });
  touch(room);
}
function endGame(room, actorId) {
  requireHost(room, actorId);
  if (room.phase === PHASE.LOBBY) fail('이미 대기실입니다.');
  resetToLobby(room, `${room.players[actorId].nickname}(방장)님이 게임을 종료했습니다. 방장이 다시 시작할 수 있습니다.`);
}

// 나가기: 대기실·준비·종료 화면에서는 방에서 바로 빠지고, 게임 중이면 남은 선택을 자동 처리한 뒤 다음 라운드부터 빠짐
function leaveRoom(room, playerId) {
  const p = room.players[playerId];
  if (!p || p.left) return { empty: activeIds(room).length === 0 };
  if ([PHASE.LOBBY, PHASE.SETUP, PHASE.GAME_OVER].includes(room.phase)) {
    passHost(room, playerId);
    delete room.players[playerId];
    room.seatOrder = room.seatOrder.filter(id => id !== playerId);
    if (room.firstPlayerId === playerId) room.firstPlayerId = room.hostId;
    if (room.phase === PHASE.SETUP && room.seatOrder.length < CONFIG.MIN_PLAYERS)
      resetToLobby(room, `${p.nickname}님이 나가서 인원이 부족합니다. 대기실로 돌아왔습니다.`);
    else if (room.phase === PHASE.GAME_OVER) { /* 결과는 그대로 */ }
    touch(room);
    return { empty: room.seatOrder.length === 0 };
  }
  p.left = true;
  passHost(room, playerId);
  if (activeIds(room).length < CONFIG.MIN_PLAYERS) {
    resetToLobby(room, `${p.nickname}님이 나가서 인원이 ${CONFIG.MIN_PLAYERS}명 미만이 되었습니다. 대기실로 돌아왔습니다.`);
    return { empty: room.seatOrder.length === 0 };
  }
  autoResolveLeft(room, playerId);
  touch(room);
  return { empty: false };
}
function autoResolveLeft(room, pid) {
  const r = room.round; if (!r) return;
  switch (room.phase) {
    case PHASE.SPEED_INPUT:
      delete r.speeds[pid]; delete r.start[pid]; dropFromOrder(room, pid);
      if (r.swap) {   // 인원이 바뀌면 이번 라운드 스피드 체인지는 취소하고 돈을 돌려줌
        const by = room.players[r.swap.by]; if (by && !by.left) { by.money += CONFIG.SWAP_COST; by.stats.swaps -= 1; }
        r.swap = null; r.fixed = {};
      }
      if (isOnline(room)) dealSpeeds(room); break;
    case PHASE.PRIMARY_SELECT: case PHASE.RETRY_SELECT: {
      const stage = stageOf(room.phase);
      if (stageParticipants(room, stage).includes(pid) && !r[stage].subs[pid]) {
        r[stage].subs[pid] = { action: 'pass', seatId: null, itemId: null };
        if (stageParticipants(room, stage).every(id => r[stage].subs[id])) resolveStage(room, stage);
      }
      break;
    }
    case PHASE.PRIMARY_RESULT: if (!(pid in r.retryChoice)) r.retryChoice[pid] = false; maybeStartRetry(room); break;
    case PHASE.RETRY_SOLO: if (r.retry.participants[0] === pid) soloBuy(room, pid, { roundNo: room.roundNo, giveUp: true }); break;
    case PHASE.RETRY_SPEED: {
      r.retry.participants = r.retry.participants.filter(id => id !== pid); delete r.retry.speeds[pid];
      if (r.retry.participants.length === 0) settleAfterTicketing(room);
      else if (r.retry.participants.length === 1) { r.retry.mode = 'solo'; room.phase = PHASE.RETRY_SOLO; }
      else if (retrySpeedStatus(room).ok) startTimer(room, PHASE.RETRY_SELECT);
      break;
    }
    case PHASE.VIDEO_SELECT: {
      const v = r.video;
      if (v.eligible.includes(pid) && !(pid in v.choices)) v.choices[pid] = false;
      if (v.eligible.every(id => id in v.choices)) { v.done = true; finishRound(room); }
      break;
    }
    case PHASE.ROUND_RESULT: break;   // 다음 라운드는 방장이 진행
  }
}

function requireHost(room, actorId) { if (actorId !== room.hostId) fail('방장만 할 수 있는 동작입니다.'); }

function setReady(room, playerId, ready) {
  if (room.phase !== PHASE.LOBBY) fail('대기실에서만 레디할 수 있습니다.');
  room.players[playerId].ready = !!ready;
  touch(room);
}

function removePlayer(room, actorId, targetId) {
  requireHost(room, actorId);
  if (room.phase !== PHASE.LOBBY) fail('게임 시작 후에는 참가자를 내보낼 수 없습니다.');
  if (targetId === room.hostId || !room.players[targetId]) fail('내보낼 수 없는 참가자입니다.');
  delete room.players[targetId];
  room.seatOrder = room.seatOrder.filter(id => id !== targetId);
  touch(room);
}

function setOptions(room, actorId, opts) {
  requireHost(room, actorId);
  if (![PHASE.LOBBY, PHASE.SETUP].includes(room.phase)) fail('게임 시작 후에는 설정을 바꿀 수 없습니다.');
  if (opts.timerSec != null) {
    if (!CONFIG.TIMER_CHOICES.includes(Number(opts.timerSec))) fail('제한시간은 30초, 45초, 1분 중에서 고릅니다.');
    room.options.timerSec = Number(opts.timerSec);
  }
  if (opts.mode != null) {
    if (room.phase !== PHASE.LOBBY) fail('모드는 대기실에서만 바꿀 수 있습니다.');
    room.options.mode = opts.mode === 'online' ? 'online' : 'offline';
  }
  if (typeof opts.excludeBig === 'boolean') room.options.excludeBig = opts.excludeBig;
  touch(room);
}

function startGame(room, actorId) {
  requireHost(room, actorId);
  if (room.phase !== PHASE.LOBBY) fail('이미 시작된 게임입니다.');
  const n = room.seatOrder.length;
  if (n < CONFIG.MIN_PLAYERS || n > CONFIG.MAX_PLAYERS) fail(`${CONFIG.MIN_PLAYERS}~${CONFIG.MAX_PLAYERS}명일 때만 시작할 수 있습니다. (현재 ${n}명)`);
  room.phase = PHASE.SETUP;
  room.notice = null;
  touch(room);
}

// 시작 후: 실제 시계방향 착석 순서 + 최초 선진입자(가장 최근에 티켓팅한 사람)
function setSeatOrder(room, actorId, order) {
  requireHost(room, actorId);
  if (room.phase !== PHASE.SETUP) fail('착석 순서는 게임 시작 직후에만 정할 수 있습니다.');
  const cur = [...room.seatOrder].sort();
  const next = [...(order || [])];
  if (next.length !== cur.length || [...next].sort().some((v, i) => v !== cur[i])) fail('착석 순서 정보가 올바르지 않습니다.');
  room.seatOrder = next;
  touch(room);
}
function setFirstPlayer(room, actorId, playerId) {
  requireHost(room, actorId);
  if (room.phase !== PHASE.SETUP) fail('최초 선진입자는 게임 시작 직후에만 정할 수 있습니다.');
  if (!room.players[playerId]) fail('없는 참가자입니다.');
  room.firstPlayerId = playerId;
  touch(room);
}
function confirmSetup(room, actorId) {
  requireHost(room, actorId);
  if (room.phase !== PHASE.SETUP) fail('이미 확정되었습니다.');
  room.firstIndex = Math.max(0, room.seatOrder.indexOf(room.firstPlayerId));
  room.roundNo = 1;
  room.bandPlan = shuffle(Object.entries(CONFIG.ONLINE_BANDS).flatMap(([b, k]) => Array(k).fill(b)));
  beginRound(room);
  touch(room);
}

function beginRound(room) {
  room.round = {
    concertId: null,
    start: {},
    speeds: {},
    primary: { subs: {}, outcome: null },
    retryChoice: {},        // pid -> true/false (취켓팅 도전 여부)
    retryBlocked: [],       // 돈이 없어 도전 불가
    retry: { mode: null, participants: [], speeds: {}, subs: {}, outcome: null, skipped: null },
    tickets: {}, sold: {},
    streak: null,
    video: { eligible: [], blocked: [], choices: {}, done: false },
    nextReady: {},
    fixed: {},              // 스피드 체인지로 받은 1차 SPEED(영구강화 +1 미적용)
    swap: null,             // { by, with, byFrom, byTo, withFrom, withTo }
    lucky: { primary: {}, retry: {} },   // 럭키박스 결과(단계별)
  };
  for (const pid of room.seatOrder) {
    const p = room.players[pid];
    room.round.start[pid] = { money: p.money, score: p.score };
  }
  room.deadline = null; room.openAt = null; room.paused = null;
  room.phase = PHASE.SPEED_INPUT;
  if (isOnline(room)) dealSpeeds(room);
}
const isOnline = (room) => room.options.mode === 'online';
// 온라인: 앱이 SPEED 카드를 무작위로 나눠 줌(3인은 4장 중 3장)
function dealSpeeds(room) {
  const ids = room.seatOrder.filter(pid => !room.players[pid].left);
  const cards = shuffle(CONFIG.SPEED_SETS[room.seatOrder.length]);
  room.round.speeds = {};
  ids.forEach((pid, i) => { room.round.speeds[pid] = cards[i]; });
}
let rng = Math.random;
function setRng(f) { rng = f || Math.random; }
function shuffle(arr) { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// ── SPEED / 공연 ───────────────────────────────────────────────────────────
function multisetFits(values, set) {
  const pool = [...set];
  for (const v of values) { const i = pool.indexOf(v); if (i < 0) return false; pool.splice(i, 1); }
  return true;
}
function speedStatus(room) {
  const n = room.seatOrder.length;
  const expected = CONFIG.SPEED_SETS[n];
  const values = room.seatOrder.map(pid => room.round.speeds[pid]).filter(v => v != null);
  const complete = values.length === n;
  return { complete, ok: complete && multisetFits(values, expected), entered: values.length, expected };
}
function retrySpeedStatus(room) {
  const r = room.round;
  const expected = CONFIG.SPEED_SETS[room.seatOrder.length];
  const values = r.retry.participants.map(pid => r.retry.speeds[pid]).filter(v => v != null);
  const complete = values.length === r.retry.participants.length;
  return { complete, ok: complete && multisetFits(values, expected), entered: values.length, expected };
}

function setSpeed(room, playerId, value) {
  if (isOnline(room)) fail('온라인 모드에서는 앱이 SPEED를 나눠 줍니다.');
  const v = Number(value);
  if (![6, 7, 8, 9].includes(v)) fail('SPEED는 6, 7, 8, 9 중 하나입니다.');
  if (room.phase === PHASE.SPEED_INPUT) {
    if (room.round.swap) fail('스피드 체인지가 끝난 뒤에는 SPEED를 바꿀 수 없습니다.');
    room.round.speeds[playerId] = v;
  } else if (room.phase === PHASE.RETRY_SPEED) {
    const r = room.round;
    if (!r.retry.participants.includes(playerId)) fail('취켓팅 도전자만 입력합니다.');
    r.retry.speeds[playerId] = v;
    const st = retrySpeedStatus(room);
    if (st.ok) startTimer(room, PHASE.RETRY_SELECT);
  } else fail('지금은 SPEED를 입력하는 단계가 아닙니다.');
  touch(room);
}

function concertAllowed(room, id) {
  const c = CONCERT_BY_ID.get(id);
  if (!c) return { ok: false, reason: '01~50 사이의 카드 번호를 입력해 주세요.' };
  const n = activeIds(room).length;
  if (n >= 7 && id <= 10) return { ok: false, reason: `1~10번은 7~8인 게임에서 쓰지 않는 공연장입니다. 다른 공연장 번호를 입력해 주세요.` };
  if (room.options.excludeBig && isBig(n, id)) return { ok: false, reason: `${pad(id)}번은 큰 공연장입니다. 다른 공연장 번호를 입력해 주세요.` };
  if (room.usedConcertIds.includes(id)) return { ok: false, reason: `${pad(id)}번은 이미 사용한 공연입니다.` };
  return { ok: true, concert: c };
}

// 3인: 1~25·41~45번(5석 이하)만, 4인: 1~30·41~45번(7석 이하)만 — '큰 공연장 제외'를 켰을 때
function isBig(n, id) {
  if (n === 3) return (id >= 26 && id <= 40) || id >= 46;
  if (n === 4) return (id >= 31 && id <= 40) || id >= 46;
  return false;
}
function allowedConcertIds(room) { return CONCERTS.filter(c => concertAllowed(room, c.id).ok).map(c => c.id); }
// 온라인 모드 구간: 빽빽(T) / 적당(M) / 여유(R) — 좌석 수 기준
function bandOf(n, seats) {
  if (n === 3) return seats <= 3 ? 'T' : seats === 4 ? 'M' : 'R';
  if (n === 4) return seats <= 4 ? 'T' : seats === 5 ? 'M' : 'R';
  return seats <= 5 ? 'T' : seats <= 7 ? 'M' : 'R';
}
const BAND_FALLBACK = { T: ['T', 'M', 'R'], M: ['M', 'T', 'R'], R: ['R', 'M', 'T'] };
function drawOnlineConcert(room) {
  const n = activeIds(room).length;
  const pool = allowedConcertIds(room).map(id => CONCERT_BY_ID.get(id));
  const want = (room.bandPlan && room.bandPlan[room.roundNo - 1]) || 'M';
  for (const b of BAND_FALLBACK[want]) {
    const cand = pool.filter(c => bandOf(n, c.seats.length) === b);
    if (cand.length) return { concert: cand[Math.floor(rng() * cand.length)], band: b, want };
  }
  fail('남은 공연장 카드가 없습니다.');
}
// 온라인: 방장이 '공연 공개'를 누르면 앱이 공연을 뽑음
function revealConcert(room, actorId, { roundNo }, now = Date.now()) {
  requireHost(room, actorId);
  if (!isOnline(room)) fail('오프라인 모드에서는 실물 카드 번호를 입력합니다.');
  if (room.phase !== PHASE.SPEED_INPUT || roundNo !== room.roundNo) fail('지금은 공연을 공개하는 단계가 아닙니다.');
  const { concert, band } = drawOnlineConcert(room);
  room.usedConcertIds.push(concert.id);
  room.round.concertId = concert.id;
  room.round.band = band;
  startTimer(room, PHASE.PRIMARY_SELECT, now);
  touch(room);
}

function setConcert(room, actorId, { concertId, roundNo }, now = Date.now()) {
  requireHost(room, actorId);
  if (isOnline(room)) fail('온라인 모드에서는 \'공연 공개\'를 누르면 앱이 공연을 뽑습니다.');
  if (room.phase !== PHASE.SPEED_INPUT || roundNo !== room.roundNo) fail('지금은 공연을 입력하는 단계가 아닙니다.');
  const st = speedStatus(room);
  if (!st.complete) fail('모두 기본 SPEED를 입력한 뒤에 공연을 공개합니다.');
  if (!st.ok) fail(`SPEED 입력값이 카드 구성(${st.expected.join('·')})과 다릅니다.`);
  const id = Number(concertId);
  const chk = concertAllowed(room, id);
  if (!chk.ok) fail(chk.reason);
  room.usedConcertIds.push(id);
  room.round.concertId = id;
  startTimer(room, PHASE.PRIMARY_SELECT, now);
  touch(room);
}

function startTimer(room, phase, now = Date.now()) {
  room.phase = phase;
  room.paused = null;
  const testMs = Number(process.env.KCONTI_TEST_TIMER_MS); // 자동 테스트 전용(배포 시 설정하지 않음)
  const pre = process.env.KCONTI_TEST_PREOPEN_MS != null ? Number(process.env.KCONTI_TEST_PREOPEN_MS) : CONFIG.PREOPEN_MS;
  room.openAt = now + pre;   // 공개 후 몇 초는 카드만 살펴봄
  room.deadline = room.openAt + (testMs > 0 ? testMs : room.options.timerSec * 1000);
}

// ── 공통 계산 ─────────────────────────────────────────────────────────────
function priorityOf(room, playerId) {
  const n = room.seatOrder.length;
  return (room.seatOrder.indexOf(playerId) - room.firstIndex + n) % n;
}
const seatOf = (concert, seatId) => concert.seats.find(s => s.id === seatId);
function finalSpeed(base, itemId) {
  if (!itemId) return base;
  if (itemId === 'colleague') return 12;
  return base + ITEMS[itemId].bonus;
}
function stageOf(phase) {
  if (phase === PHASE.PRIMARY_SELECT) return 'primary';
  if (phase === PHASE.RETRY_SELECT) return 'retry';
  return null;
}
function stageParticipants(room, stage) {
  return stage === 'primary' ? [...room.seatOrder] : [...room.round.retry.participants];
}
function rawBase(room, stage, pid) {
  return stage === 'primary' ? room.round.speeds[pid] : room.round.retry.speeds[pid];
}
// 실제 기본 SPEED: 받은 카드 + 영구강화(+1). 스피드 체인지로 받은 1차 SPEED는 그대로(+1 없음)
function stageBase(room, stage, pid) {
  const raw = rawBase(room, stage, pid); if (raw == null) return null;
  if (stage === 'primary' && room.round.fixed && room.round.fixed[pid] != null) return room.round.fixed[pid];
  return raw + (room.players[pid].upgraded ? 1 : 0);
}

// ── 크리스마스: 영구강화 / 스피드 체인지 / 럭키박스 ─────────────────────────
function speedsReady(room) { return isOnline(room) ? true : speedStatus(room).ok; }
function buyUpgrade(room, playerId, { roundNo }) {
  if (room.phase !== PHASE.SPEED_INPUT || roundNo !== room.roundNo) fail('영구강화는 라운드 시작(공연 공개 전)에만 살 수 있습니다.');
  const p = room.players[playerId];
  if (p.upgraded) return { duplicate: true };
  if (p.money < CONFIG.UPGRADE_COST) fail(`돈이 부족합니다. (필요 ${CONFIG.UPGRADE_COST}원 / 보유 ${p.money}원)`);
  p.money -= CONFIG.UPGRADE_COST; p.upgraded = true; p.upgradedRound = room.roundNo;
  (room.round.upgrades ||= []).push(playerId);
  touch(room);
  return { duplicate: false };
}
function speedChange(room, playerId, { roundNo }) {
  if (room.phase !== PHASE.SPEED_INPUT || roundNo !== room.roundNo) fail('스피드 체인지는 SPEED 공개 후, 공연 공개 전에만 쓸 수 있습니다.');
  const r = room.round;
  if (!speedsReady(room)) fail('모두 SPEED를 입력한 뒤에 쓸 수 있습니다.');
  if (r.swap) { if (r.swap.by === playerId) return { duplicate: true }; fail(`이번 라운드 스피드 체인지는 이미 ${room.players[r.swap.by].nickname}님이 썼습니다.`); }
  const p = room.players[playerId];
  if (p.money < CONFIG.SWAP_COST) fail(`돈이 부족합니다. (필요 ${CONFIG.SWAP_COST}원 / 보유 ${p.money}원)`);
  const mine = stageBase(room, 'primary', playerId);
  const cands = activeIds(room).filter(id => id !== playerId && stageBase(room, 'primary', id) !== mine);
  if (!cands.length) fail('나와 SPEED가 다른 사람이 없어서 바꿀 수 없습니다.');
  const w = cands[Math.floor(rng() * cands.length)];
  const theirs = stageBase(room, 'primary', w);
  p.money -= CONFIG.SWAP_COST;
  r.fixed[playerId] = theirs; r.fixed[w] = mine;   // 영구강화가 반영된 SPEED째로 통째 교환
  r.swap = { by: playerId, with: w, byFrom: mine, byTo: theirs, withFrom: theirs, withTo: mine, at: room.version + 1 };
  p.stats.swaps += 1; room.players[w].stats.swapped += 1;
  touch(room);
  return { duplicate: false, with: w };
}
function openLucky(room, playerId, { stage, roundNo }, now = Date.now()) {
  const cur = stageOf(room.phase);
  if (!cur || cur !== stage || roundNo !== room.roundNo) fail('지금은 럭키박스를 열 수 없습니다.');
  if (room.openAt && now < room.openAt - 300) fail('예매가 시작된 뒤에 열 수 있습니다.');
  if (!stageParticipants(room, stage).includes(playerId)) fail('이번 예매 참가자가 아닙니다.');
  const r = room.round; const p = room.players[playerId];
  if (r[stage].subs[playerId]) fail('이미 예매를 확정했습니다.');
  if (r.lucky[stage][playerId] != null) return { duplicate: true, roll: r.lucky[stage][playerId] };
  if ((p.inventory.lucky || 0) <= 0) fail('럭키박스를 모두 사용했습니다.');
  if (p.money < ITEMS.lucky.cost) fail(`돈이 부족합니다. (필요 ${ITEMS.lucky.cost}원 / 보유 ${p.money}원)`);
  const roll = Math.floor(rng() * (CONFIG.LUCKY_MAX + 1));
  p.money -= ITEMS.lucky.cost; p.inventory.lucky -= 1; p.stats.itemsUsed += 1;
  p.stats.lucky.push({ roundNo: room.roundNo, stage, roll });
  r.lucky[stage][playerId] = roll;
  touch(room);
  return { duplicate: false, roll };
}
function seatCost(stage, seat) { return stage === 'primary' ? seat.price : retryPrice(seat.price); }

// 신청 가능 여부(서버 검증과 화면 표시에 같은 함수 사용)
function checkApplication(room, playerId, stage, { seatId, itemId }) {
  const p = room.players[playerId];
  const concert = CONCERT_BY_ID.get(room.round.concertId);
  const seat = seatOf(concert, seatId);
  if (!seat) return '좌석을 선택해 주세요.';
  if (stage !== 'primary' && room.round.sold[seatId]) return '이미 판매된 좌석입니다.';
  let cost = 0;
  const opened = stage !== 'solo' && room.round.lucky[stage] && room.round.lucky[stage][playerId] != null;
  if (opened && itemId !== 'lucky') return '럭키박스를 열었으니 이번 예매에는 럭키박스만 씁니다.';
  if (itemId === 'lucky') {
    if (!opened) return '럭키박스를 먼저 열어 주세요.';
  } else if (itemId) {
    if (stage === 'solo') return '단독 취켓팅에는 아이템이 필요 없습니다.';
    const it = ITEMS[itemId];
    if (!it) return '없는 아이템입니다.';
    if ((p.inventory[itemId] || 0) <= 0) return `${it.name}${it.obj} 모두 사용했습니다.`;
    if (itemId === 'colleague' && p.upgraded) return '영구강화를 산 사람은 손 빠른 직장동료를 쓸 수 없습니다.';
    if (itemId === 'colleague' && stageBase(room, stage, playerId) !== 6) return '손 빠른 직장동료는 기본 SPEED가 6일 때만 쓸 수 있습니다.';
    cost = it.cost;
  }
  const need = seatCost(stage, seat) + cost;
  if (need > p.money) return `돈이 부족해서 예매할 수 없습니다. (필요 ${need}원 / 보유 ${p.money}원)`;
  return null;
}

// 예매하기(누르면 확정). 누르지 않으면 시간 종료 시 포기 처리.
function submitSelection(room, playerId, { stage, roundNo, action = 'apply', seatId = null, itemId = null }, now = Date.now()) {
  const cur = stageOf(room.phase);
  if (!cur || cur !== stage || roundNo !== room.roundNo) fail('예매 시간이 끝났거나 아직 시작하지 않았습니다.');
  if (room.deadline && now > room.deadline + 1500) fail('예매 시간이 끝났습니다.');
  if (room.openAt && now < room.openAt - 300) fail('아직 예매 시작 전입니다. 잠시만 기다려 주세요.');
  if (!stageParticipants(room, stage).includes(playerId)) fail('이번 취켓팅 참가자가 아닙니다.');
  const bucket = room.round[stage].subs;
  const sub = action === 'pass' ? { action: 'pass', seatId: null, itemId: null } : { action: 'apply', seatId, itemId: itemId || null };
  if (bucket[playerId]) {
    const o = bucket[playerId];
    if (o.action === sub.action && o.seatId === sub.seatId && o.itemId === sub.itemId) return { duplicate: true };
    fail('이미 예매를 확정했습니다.');
  }
  if (sub.action === 'apply') { const err = checkApplication(room, playerId, stage, sub); if (err) fail(err); }
  bucket[playerId] = sub;
  touch(room);
  if (stageParticipants(room, stage).every(pid => bucket[pid])) resolveStage(room, stage);
  return { duplicate: false };
}

// 시간 경과 처리(서버가 주기적으로 호출). 처리했으면 true.
function tick(room, now = Date.now()) {
  const stage = stageOf(room.phase);
  if (!stage || !room.deadline || now < room.deadline) return false;
  resolveStage(room, stage);
  touch(room);
  return true;
}

function resolveStage(room, stage) {
  const r = room.round;
  const concert = CONCERT_BY_ID.get(r.concertId);
  const subs = r[stage].subs;
  const list = stageParticipants(room, stage);
  const rows = {};

  for (const pid of list) {
    const s = subs[pid] || { action: 'timeout' };
    const p = room.players[pid];
    const base = stageBase(room, stage, pid);
    const luckyRoll = r.lucky[stage][pid] ?? null;
    const sw = stage === 'primary' && r.swap && (r.swap.by === pid || r.swap.with === pid) ? r.swap : null;
    const row = { playerId: pid, action: s.action, seatId: s.seatId || null, itemId: s.itemId || null, baseSpeed: base,
                  cardSpeed: rawBase(room, stage, pid), upgradeBonus: p.upgraded && !sw ? 1 : 0,
                  swap: sw ? { by: sw.by, with: sw.with, from: sw.by === pid ? sw.byFrom : sw.withFrom, to: base } : null,
                  luckyRoll, luckyWasted: false,
                  finalSpeed: null, itemCost: luckyRoll != null ? ITEMS.lucky.cost : 0, seatPrice: 0, scoreGain: 0, won: false, reason: '', rivals: [],
                  priority: priorityOf(room, pid) };
    if (s.action === 'apply') {
      // 확정 후 시간 안에 돈이 바뀌는 일은 없지만, 안전을 위해 재검증
      const err = checkApplication(room, pid, stage, s);
      if (err) { row.action = 'invalid'; row.reason = err; rows[pid] = row; continue; }
      if (s.itemId === 'lucky') {   // 럭키박스: 열 때 이미 값을 냄
        row.finalSpeed = base + luckyRoll;
      } else row.finalSpeed = finalSpeed(base, s.itemId);
      if (s.itemId && s.itemId !== 'lucky') {
        const it = ITEMS[s.itemId];
        p.money -= it.cost; p.inventory[s.itemId] -= 1; row.itemCost = it.cost;
        p.stats.itemsUsed += 1;
        if (s.itemId === 'colleague') p.stats.colleagueRound = room.roundNo;
      }
    } else {
      row.reason = s.action === 'pass' ? '예매 포기' : '시간 내 예매하지 않음(포기)';
      if (luckyRoll != null) { row.luckyWasted = true; row.itemId = 'lucky'; }
    }
    rows[pid] = row;
  }

  const bySeat = {};
  for (const pid of list) if (rows[pid].action === 'apply') (bySeat[rows[pid].seatId] ||= []).push(rows[pid]);
  for (const [seatId, group] of Object.entries(bySeat)) {
    group.sort((a, b) => (b.finalSpeed - a.finalSpeed) || (a.priority - b.priority));
    const w = group[0];
    const seat = seatOf(concert, seatId);
    const price = seatCost(stage, seat);
    awardTicket(room, w.playerId, seat, stage, price);
    w.won = true; w.seatPrice = price; w.scoreGain = seat.satisfaction;
    const wn = room.players[w.playerId].nickname;
    w.reason = group.length === 1 ? '단독 신청'
      : (group[1].finalSpeed === w.finalSpeed ? `SPEED ${w.finalSpeed} 동점 → 선진입 순서 우선` : `최고 SPEED ${w.finalSpeed}`);
    for (const x of group) x.rivals = group.filter(y => y !== x).map(y => y.playerId);
    for (const l of group.slice(1)) {
      l.reason = l.finalSpeed < w.finalSpeed
        ? `${wn}의 SPEED ${w.finalSpeed}${numJosa(w.finalSpeed, '이', '가')} 내 SPEED ${l.finalSpeed}보다 빨랐음`
        : `SPEED ${l.finalSpeed} 동점, 선진입 순서(${w.priority + 1}위 ${wn} > ${l.priority + 1}위)로 밀림`;
    }
  }
  assertInvariants(room);
  r[stage].outcome = { rows: list.map(pid => rows[pid]) };
  room.deadline = null; room.paused = null;
  if (stage === 'primary') enterPrimaryResult(room);
  else settleAfterTicketing(room);
}

function awardTicket(room, pid, seat, stage, price) {
  const r = room.round; const p = room.players[pid];
  p.money -= price; p.score += seat.satisfaction;
  r.sold[seat.id] = pid;
  r.tickets[pid] = { seatId: seat.id, stage, price, score: seat.satisfaction };
  p.tickets.push({ roundNo: room.roundNo, concertId: r.concertId, seatId: seat.id, stage, price, score: seat.satisfaction });
  if (stage === 'primary') p.stats.primaryWins += 1; else p.stats.retryWins += 1;
}

function assertInvariants(room) {
  for (const pid of room.seatOrder) {
    const p = room.players[pid];
    if (p.money < 0 || Object.values(p.inventory).some(v => v < 0)) throw new Error('INVARIANT: negative resource');
  }
}

// ── 취켓팅 도전 여부 ─────────────────────────────────────────────────────
function cheapestRetry(room) {
  const c = CONCERT_BY_ID.get(room.round.concertId);
  const prices = c.seats.filter(s => !room.round.sold[s.id]).map(s => retryPrice(s.price));
  return prices.length ? Math.min(...prices) : null;
}
function enterPrimaryResult(room) {
  const r = room.round;
  const cheapest = cheapestRetry(room);
  const failed = room.seatOrder.filter(pid => !r.tickets[pid]);
  r.retryBlocked = cheapest == null ? [...failed] : failed.filter(pid => room.players[pid].money < cheapest);
  for (const pid of r.retryBlocked) r.retryChoice[pid] = false;
  room.phase = PHASE.PRIMARY_RESULT;
  maybeStartRetry(room);
}
function retryDeciders(room) {
  return room.seatOrder.filter(pid => !room.round.tickets[pid] && !room.round.retryBlocked.includes(pid) && !room.players[pid].left);
}
function chooseRetry(room, playerId, { roundNo, join }) {
  if (room.phase !== PHASE.PRIMARY_RESULT || roundNo !== room.roundNo) fail('지금은 취켓팅 도전 여부를 고르는 단계가 아닙니다.');
  if (!retryDeciders(room).includes(playerId)) fail('취켓팅 도전 대상이 아닙니다.');
  const r = room.round;
  if (playerId in r.retryChoice) {
    if (r.retryChoice[playerId] === !!join) return { duplicate: true };
    fail('이미 선택했습니다.');
  }
  r.retryChoice[playerId] = !!join;
  touch(room);
  maybeStartRetry(room);
  return { duplicate: false };
}
function maybeStartRetry(room) {
  const r = room.round;
  const deciders = retryDeciders(room);
  if (!deciders.every(pid => pid in r.retryChoice)) return;
  const joined = room.seatOrder.filter(pid => r.retryChoice[pid] === true);
  r.retry.participants = joined;
  if (joined.length === 0) {
    r.retry.skipped = room.seatOrder.every(pid => r.tickets[pid]) ? '전원 1차 예매 성공' :
      (cheapestRetry(room) == null ? '남은 좌석 없음' : '취켓팅 도전자 없음');
    if (deciders.length === 0 && room.seatOrder.some(pid => !r.tickets[pid]) && cheapestRetry(room) != null) r.retry.skipped = '도전 가능한 사람 없음(돈 부족)';
    settleAfterTicketing(room);
  } else if (joined.length === 1) {
    r.retry.mode = 'solo';
    room.phase = PHASE.RETRY_SOLO;
  } else {
    r.retry.mode = 'contest';
    if (isOnline(room)) {   // 온라인: 앱이 취켓팅 SPEED를 다시 나눠 주고 바로 시작
      const cards = shuffle(CONFIG.SPEED_SETS[room.seatOrder.length]);
      joined.forEach((pid, i) => { r.retry.speeds[pid] = cards[i]; });
      startTimer(room, PHASE.RETRY_SELECT);
    } else room.phase = PHASE.RETRY_SPEED;
  }
}

// 단독 취켓팅: 남은 좌석 하나를 골라 1.5배(올림) 가격으로 확정 구매
function soloBuy(room, playerId, { roundNo, seatId, giveUp = false }) {
  if (room.phase !== PHASE.RETRY_SOLO || roundNo !== room.roundNo) fail('지금은 단독 취켓팅 단계가 아닙니다.');
  const r = room.round;
  if (r.retry.participants[0] !== playerId) fail('단독 취켓팅 도전자가 아닙니다.');
  const c = CONCERT_BY_ID.get(r.concertId);
  const row = { playerId, action: giveUp ? 'pass' : 'apply', seatId: giveUp ? null : seatId, itemId: null,
                baseSpeed: null, finalSpeed: null, itemCost: 0, seatPrice: 0, scoreGain: 0, won: false,
                reason: giveUp ? '취켓팅 포기' : '단독 도전 → 확정 구매', rivals: [], priority: priorityOf(room, playerId) };
  if (!giveUp) {
    const err = checkApplication(room, playerId, 'solo', { seatId });
    if (err) fail(err);
    const seat = seatOf(c, seatId);
    const price = retryPrice(seat.price);
    awardTicket(room, playerId, seat, 'retry', price);
    row.won = true; row.seatPrice = price; row.scoreGain = seat.satisfaction;
  }
  r.retry.outcome = { rows: [row] };
  assertInvariants(room);
  settleAfterTicketing(room);
  touch(room);
}

// 1차+취켓팅 종료 후 연속 실패 갱신(라운드당 1회) → 영상
function settleAfterTicketing(room) {
  const r = room.round;
  if (r.streak) return;
  room.deadline = null;
  r.streak = {};
  for (const pid of room.seatOrder) {
    const p = room.players[pid];
    const before = p.failStreak;
    p.failStreak = r.tickets[pid] ? 0 : before + 1;
    p.stats.maxStreak = Math.max(p.stats.maxStreak, p.failStreak);
    r.streak[pid] = { before, after: p.failStreak };
  }
  const elig = room.seatOrder.filter(pid => !room.players[pid].left && room.players[pid].failStreak >= CONFIG.VIDEO_MIN_STREAK);
  r.video.eligible = elig.filter(pid => room.players[pid].money >= CONFIG.VIDEO_COST);
  r.video.blocked = elig.filter(pid => room.players[pid].money < CONFIG.VIDEO_COST);
  if (r.video.eligible.length === 0) finishRound(room);
  else room.phase = PHASE.VIDEO_SELECT;
}

function chooseVideo(room, playerId, { roundNo, watch }) {
  if (room.phase !== PHASE.VIDEO_SELECT || roundNo !== room.roundNo) fail('지금은 영상 선택 단계가 아닙니다.');
  const v = room.round.video;
  if (!v.eligible.includes(playerId)) fail('이번 라운드 영상 구매 대상이 아닙니다.');
  if (playerId in v.choices) {
    if (v.choices[playerId] === !!watch) return { duplicate: true };
    fail('이미 선택했습니다.');
  }
  v.choices[playerId] = !!watch;
  if (watch) {
    const p = room.players[playerId];
    p.money -= CONFIG.VIDEO_COST; p.score += CONFIG.VIDEO_SCORE;
    p.stats.videos += 1; p.stats.videoScore += CONFIG.VIDEO_SCORE;
  }
  touch(room);
  if (v.eligible.every(pid => pid in v.choices)) { v.done = true; finishRound(room); }
  return { duplicate: false };
}

function finishRound(room) {
  const r = room.round;
  const summary = { roundNo: room.roundNo, concertId: r.concertId, firstPlayerId: room.seatOrder[room.firstIndex],
                    retryMode: r.retry.mode, players: {} };
  for (const pid of room.seatOrder) {
    const p = room.players[pid];
    summary.players[pid] = {
      moneyBefore: r.start[pid].money, moneyAfter: p.money,
      scoreBefore: r.start[pid].score, scoreAfter: p.score,
      ticket: r.tickets[pid] || null, video: !!r.video.choices[pid], failStreak: p.failStreak,
    };
  }
  room.history = room.history.filter(h => h.roundNo !== room.roundNo);
  room.history.push(summary);
  room.phase = PHASE.ROUND_RESULT;
}

// 전원이 '다음 라운드로'(마지막엔 '최종 결과 보기')를 누르면 진행. 방장은 끊긴 사람 대신 진행 가능.
// 크리스마스 에디션: 방장이 '다음 라운드로'를 누르면 바로 진행
function readyNext(room, playerId, { roundNo }) {
  if (room.phase !== PHASE.ROUND_RESULT || roundNo !== room.roundNo) {
    if (roundNo < room.roundNo || room.phase === PHASE.GAME_OVER) return { duplicate: true };
    fail('지금은 다음 라운드로 넘어갈 수 없습니다.');
  }
  requireHost(room, playerId);
  touch(room);
  if (room.roundNo >= CONFIG.TOTAL_ROUNDS) { room.phase = PHASE.GAME_OVER; room.round = null; return { done: true }; }
  // 다음 선진입자: 현재 선진입자 다음(시계방향)의 남아 있는 사람
  const n0 = room.seatOrder.length;
  let nextFirst = null;
  for (let k = 1; k <= n0; k++) { const id = room.seatOrder[(room.firstIndex + k) % n0]; if (!room.players[id].left) { nextFirst = id; break; } }
  for (const id of [...room.seatOrder]) if (room.players[id].left) room.seatOrder = room.seatOrder.filter(x => x !== id);
  room.roundNo += 1;
  room.firstIndex = Math.max(0, room.seatOrder.indexOf(nextFirst));
  const gift = CONFIG.SANTA_GIFTS[room.roundNo - 1] || 0;   // 방금 끝난 라운드 기준
  for (const pid of room.seatOrder) room.players[pid].money += CONFIG.ROUND_INCOME + gift;
  room.santa = gift ? { afterRound: room.roundNo - 1, amount: gift, roundNo: room.roundNo } : null;
  beginRound(room);
  return { next: true };
}

// 최종 순위: 만족도 → 동점이면 잔액 많은 사람 → 그래도 같으면 공동
function ranking(room) {
  const ps = room.seatOrder.map(pid => room.players[pid]).filter(p => !p.left);
  const better = (q, p) => q.score > p.score || (q.score === p.score && q.money > p.money);
  return ps.map(p => ({
    playerId: p.id, nickname: p.nickname, score: p.score, money: p.money, stats: p.stats, tickets: p.tickets,
    rank: 1 + ps.filter(q => better(q, p)).length,
  })).sort((a, b) => a.rank - b.rank || room.seatOrder.indexOf(a.playerId) - room.seatOrder.indexOf(b.playerId));
}

// ── 플레이어별 화면 상태 ───────────────────────────────────────────────────
// 돈·점수·아이템은 전원 공개(작가 확정). 비밀은 예매 확정 내용(공개 전)과 영상 선택 전 단계뿐.
function viewFor(room, viewerId, now = Date.now()) {
  const r = room.round;
  const stage = stageOf(room.phase);
  const inGame = ![PHASE.LOBBY, PHASE.SETUP].includes(room.phase);
  const players = room.seatOrder.map((pid, idx) => {
    const p = room.players[pid];
    const o = {
      id: pid, nickname: p.nickname, seatIndex: idx, isHost: pid === room.hostId, isMe: pid === viewerId,
      ready: p.ready, left: !!p.left, money: p.money, score: p.score, failStreak: p.failStreak, inventory: { ...p.inventory },
      ticketCount: p.tickets.length,
      priority: inGame ? priorityOf(room, pid) : null,
      baseSpeed: r ? (r.speeds[pid] ?? null) : null,       // 받은 카드 숫자(입력값)
      effSpeed: r && r.speeds[pid] != null ? stageBase(room, 'primary', pid) : null,   // 영구강화·체인지 반영
      upgraded: !!p.upgraded,
      // 취켓팅 SPEED는 진행 중에는 본인 것만, 결과가 나오면 공개
      retrySpeed: r && (pid === viewerId || ![PHASE.RETRY_SPEED, PHASE.RETRY_SELECT].includes(room.phase)) ? (r.retry.speeds[pid] ?? null) : null,
      retrySpeedEntered: r ? r.retry.speeds[pid] != null : false,
      retryEff: r && r.retry.speeds[pid] != null && (pid === viewerId || ![PHASE.RETRY_SPEED, PHASE.RETRY_SELECT].includes(room.phase)) ? stageBase(room, 'retry', pid) : null,
      hasTicket: r ? !!r.tickets[pid] : false,
    };
    if (stage) { o.inStage = stageParticipants(room, stage).includes(pid); o.submitted = !!r[stage].subs[pid]; }
    if (r && room.phase === PHASE.PRIMARY_RESULT) {
      o.retryDecider = retryDeciders(room).includes(pid);
      o.retryDecided = pid in r.retryChoice;
    }
    if (r && room.phase === PHASE.VIDEO_SELECT) { o.videoEligible = r.video.eligible.includes(pid); o.videoDecided = pid in r.video.choices; }
    if (r && room.phase === PHASE.ROUND_RESULT) o.nextReady = !!r.nextReady[pid];
    return o;
  });
  const me = room.players[viewerId];
  const view = {
    code: room.code, version: room.version, phase: room.phase, roundNo: room.roundNo, totalRounds: CONFIG.TOTAL_ROUNDS,
    hostId: room.hostId, meId: viewerId, serverNow: now, deadline: room.deadline,
    paused: room.paused ? { remainingMs: room.paused.remainingMs } : null,
    firstPlayerId: inGame ? room.seatOrder[room.firstIndex] : room.firstPlayerId,
    options: { ...room.options }, playerCount: room.seatOrder.length, players, notice: room.notice || null, gameNo: room.gameNo || 1,
    activeCount: activeIds(room).length, openAt: room.openAt || null,
    allowedConcertIds: room.phase === PHASE.SPEED_INPUT ? allowedConcertIds(room) : null,
    usedConcertIds: [...room.usedConcertIds],
    me: me ? { id: me.id, nickname: me.nickname, money: me.money, score: me.score, failStreak: me.failStreak,
               inventory: { ...me.inventory }, upgraded: !!me.upgraded } : null,
    santa: room.santa && room.santa.roundNo === room.roundNo ? { ...room.santa } : null,
    // 기록은 라운드 결과·최종 화면에서만 필요 → 그때만 보냄(메시지 크기 절감)
    history: [PHASE.ROUND_RESULT, PHASE.GAME_OVER].includes(room.phase)
      ? (room.phase === PHASE.GAME_OVER ? room.history : room.history.filter(h => h.roundNo === room.roundNo)) : [],
    round: null,
  };
  if (r) {
    // 1차 공개 전에는 다른 사람의 선택 여부(누름/안누름)만, 영상은 각자 선택이 끝난 뒤 공개
    const retryChoices = {};
    if (room.phase !== PHASE.PRIMARY_RESULT || retryDeciders(room).every(pid => pid in r.retryChoice)) Object.assign(retryChoices, r.retryChoice);
    else if (viewerId in r.retryChoice) retryChoices[viewerId] = r.retryChoice[viewerId];
    view.round = {
      concertId: r.concertId,
      speedCheck: room.phase === PHASE.SPEED_INPUT ? speedStatus(room) : null,
      retrySpeedCheck: room.phase === PHASE.RETRY_SPEED ? retrySpeedStatus(room) : null,
      sold: { ...r.sold }, tickets: { ...r.tickets },
      mySubmission: stage ? (r[stage].subs[viewerId] || null) : null,
      primary: r.primary.outcome,
      retryBlocked: [...r.retryBlocked],
      retryChoices,
      retry: { mode: r.retry.mode, participants: [...r.retry.participants], skipped: r.retry.skipped, outcome: r.retry.outcome },
      streak: r.streak,
      swap: r.swap ? { ...r.swap } : null,
      upgrades: [...(r.upgrades || [])],
      myLucky: stage && r.lucky[stage][viewerId] != null ? r.lucky[stage][viewerId] : null,
      speedsReady: room.phase === PHASE.SPEED_INPUT ? speedsReady(room) : null,
      video: { eligible: [...r.video.eligible], blocked: [...r.video.blocked], done: r.video.done,
               choices: r.video.done ? { ...r.video.choices } : (viewerId in r.video.choices ? { [viewerId]: r.video.choices[viewerId] } : {}) },
    };
  }
  if (room.phase === PHASE.GAME_OVER) view.ranking = ranking(room);
  return view;
}

function touch(room) { room.version += 1; room.updatedAt = Date.now(); }
function pad(n) { return String(n).padStart(2, '0'); }

module.exports = {
  CONFIG, ITEMS, ITEM_ORDER, PHASE, CONCERTS, CONCERT_BY_ID, GameError, retryPrice,
  createRoom, joinRoom, setReady, setNickname, leaveRoom, endGame, pauseTimer, resumeTimer, removePlayer, setOptions, startGame,
  setSeatOrder, setFirstPlayer, confirmSetup,
  speedStatus, setSpeed, concertAllowed, setConcert, revealConcert, allowedConcertIds, isBig, bandOf, setRng,
  checkApplication, submitSelection, tick, chooseRetry, soloBuy, chooseVideo, readyNext,
  buyUpgrade, speedChange, openLucky, stageBase,
  viewFor, ranking, priorityOf,
};
