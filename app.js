'use strict';
/* 피켓팅의 신 크리스마스 에디션 — 모바일 클라이언트
   화면은 서버가 보내 준 "내 시점 상태(view)"만 그립니다. 판정·타이머는 모두 서버에서 처리합니다. */

const socket = io({ reconnectionDelayMax: 3000 });
// 혼자 테스트용: 주소 끝에 ?p=1, ?p=2 … 를 붙이면 탭마다 다른 플레이어로 접속
const SLOT = (new URLSearchParams(location.search).get('p') || '').replace(/[^0-9]/g, '').slice(0, 2);
const LS_SESSION = 'kxmas.session' + (SLOT ? '.' + SLOT : '');
const LS_BACKUP = 'kxmas.backup' + (SLOT ? '.' + SLOT : '');
const S = {
  session: readLS(LS_SESSION), view: null, concerts: [], byId: {}, rules: null,
  draft: { seatId: null, itemId: null }, phaseKey: '', concertDraft: '', homeMsg: '', busy: false,
  clockOffset: 0, showStatus: false, revealed: {}, revealTimer: null, viewCard: null, dismissed: readLS('kxmas.dismissed') || {}, lastMsg: null,
};
const urlRoom = (new URLSearchParams(location.search).get('room') || '').toUpperCase().slice(0, 4);

function readLS(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }
function writeLS(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} }
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const rp = (price) => Math.ceil(price * 1.5);
const $app = document.getElementById('app');

// ── 통신 ───────────────────────────────────────────────────────────────────
function emit(ev, payload) {
  return new Promise((resolve) => {
    if (!socket.connected) { toast('서버와 연결이 끊겨 있습니다. 잠시 후 다시 시도해 주세요.'); return resolve({ ok: false }); }
    const t = setTimeout(() => resolve({ ok: false, timeout: true, error: '응답이 늦습니다. 다시 시도해 주세요.' }), 6000);
    socket.emit(ev, payload, (res) => { clearTimeout(t); resolve(res || { ok: false }); });
  });
}
async function act(type, args = {}) {
  if (S.busy) return {};
  S.busy = true; render();
  let res = await emit('action', { type, ...args });
  if (!res.ok && res.timeout) {
    // 응답이 없으면 연결을 새로 맺고 같은 요청을 한 번 더 보냄(같은 요청은 서버에서 한 번만 처리됨)
    toast('연결을 다시 잡는 중…', true);
    await reconnectNow();
    res = await emit('action', { type, ...args });
    if (!res.ok && /이미|지났/.test(res.error || '')) res = { ok: true };
  }
  S.busy = false;
  if (!res.ok && res.error) toast(res.error);
  render();
  return res;
}
async function reconnectNow() {
  socket.disconnect();
  await new Promise(r => { socket.once('connect', r); socket.connect(); setTimeout(r, 6000); });
  if (S.session && socket.connected) await emit('resume', { code: S.session.code, token: S.session.token });
}
// 폰을 다시 켰을 때(화면 잠금 해제·앱 복귀) 바로 최신 상태 받기
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !S.session) return;
  if (!socket.connected) socket.connect();
  else emit('resume', { code: S.session.code, token: S.session.token });
});
// 시간이 끝났는데 결과가 안 오면 4초 뒤 스스로 최신 상태를 다시 요청
setInterval(() => {
  const v = S.view;
  if (!v || !S.session || !socket.connected || !v.deadline || v.paused) return;
  const over = Date.now() + S.clockOffset - v.deadline;
  if (over > 4000 && over < 60000 && !S.syncing) {
    S.syncing = true;
    emit('resume', { code: S.session.code, token: S.session.token }).finally(() => { setTimeout(() => { S.syncing = false; }, 4000); });
  }
}, 1000);
let toastTimer;
function toast(msg, ok = false) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.className = 'toast' + (ok ? ' ok' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.add('hidden'), 3500);
}

socket.on('connect', async () => { document.getElementById('conn').classList.add('hidden'); if (S.session) await resume(); else render(); });
socket.on('disconnect', () => {
  const el = document.getElementById('conn');
  el.textContent = '연결이 끊겼습니다. 다시 연결하는 중… (확정한 예매와 돈은 서버에 그대로 있습니다)';
  el.classList.remove('hidden');
});
socket.on('state', (msg) => applyState(msg));
function applyState(msg) {
  S.lastMsg = msg;
  const { view, backup } = msg;
  if (!S.session || view.code !== S.session.code || view.meId !== S.session.playerId) return;
  if (backup && backup.blob) {
    const old = readLS(LS_BACKUP);
    if (!old || old.code !== backup.code || old.version <= backup.version) writeLS(LS_BACKUP, backup);
  }
  S.clockOffset = view.serverNow - Date.now();
  const key = view.phase + ':' + view.roundNo;
  if (key !== S.phaseKey) { S.phaseKey = key; S.draft = { seatId: null, itemId: null }; window.scrollTo(0, 0); }
  S.view = view;
  render();
}
async function resume() {
  const { code, token } = S.session;
  let res = await emit('resume', { code, token });
  if (!res.ok && res.code === 'NO_ROOM') {
    const b = readLS(LS_BACKUP);
    if (b && b.code === code) {
      res = await emit('restore', { code, token, blob: b.blob });
      if (res.ok) toast('서버가 재시작되어 휴대폰 백업으로 게임을 복원했습니다.', true);
      else if (res.code === 'EXISTS') res = await emit('resume', { code, token });
    }
  }
  if (!res.ok) {
    S.homeMsg = res.error ? `이전 게임에 다시 접속하지 못했습니다: ${res.error}` : '';
    if (['NO_ROOM', 'BAD_TOKEN', 'BAD_BACKUP'].includes(res.code)) { S.session = null; writeLS(LS_SESSION, null); }
    S.view = null;
  }
  render();
}
async function loadData() {
  const [c, r, f] = await Promise.all([fetch('/api/concerts').then(x => x.json()), fetch('/api/rules').then(x => x.json()),
    fetch('/cards/photo-frames.json').then(x => x.json()).catch(() => ({}))]);
  S.frames = f;
  S.concerts = c; S.byId = Object.fromEntries(c.map(x => [x.id, x])); S.rules = r;
}

// 카운트다운은 전체를 다시 그리지 않고 숫자만 갱신
const serverNow = () => Date.now() + S.clockOffset;
const SELECT_PHASES = ['PRIMARY_SELECT', 'RETRY_SELECT'];
// 공연 공개 후 예매 시작 전(카드 살펴보는 5초)
function preOpen() { const v = S.view; return !!(v && SELECT_PHASES.includes(v.phase) && v.openAt && serverNow() < v.openAt); }
function remainingSec() {
  const v = S.view; if (!v) return null;
  if (v.paused) return Math.ceil(v.paused.remainingMs / 1000);
  if (!v.deadline) return null;
  return Math.max(0, Math.ceil((v.deadline - Math.max(serverNow(), v.openAt || 0)) / 1000));
}
function timerText() {
  const v = S.view; if (!v) return '';
  if (preOpen()) { const k = Math.max(1, Math.ceil((v.openAt - serverNow()) / 1000)); return `${k}초 뒤에 ${v.phase === 'RETRY_SELECT' ? '취켓팅이' : '예매가'} 시작됩니다`; }
  const s = remainingSec(); return s == null ? '' : (v.paused ? '⏸ ' : '') + s + '초';
}
let wasPre = false;
setInterval(() => {
  const s = remainingSec(); const pre = preOpen();
  const el = document.getElementById('cd');
  if (el && s != null) { el.textContent = pre ? '시작 전' : (S.view.paused ? '⏸ ' : '') + s + '초'; el.classList.toggle('low', !pre && s <= 10 && !S.view.paused); }
  document.querySelectorAll('.cdv').forEach(x => { x.textContent = timerText(); x.classList.toggle('low', !pre && s != null && s <= 10 && !S.view.paused); });
  if (wasPre && !pre) render();   // 예매 시작 순간 버튼 활성화·공개 화면 닫기
  wasPre = pre;
}, 200);

// ── 렌더링 ─────────────────────────────────────────────────────────────────
// 짧은 시간에 상태가 여러 번 오면 한 번만 그림
let renderQueued = false;
function render() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderNow(); });
}
function renderNow() {
  if (!S.rules) return;
  const v = S.view;
  const active = document.activeElement;
  const focusId = active && active.id; const caret = active && active.selectionStart;
  if (!S.session || !v) $app.innerHTML = homeHTML();
  else if (v.phase === 'LOBBY') $app.innerHTML = lobbyHTML(v);
  else if (v.phase === 'SETUP') $app.innerHTML = setupHTML(v);
  else $app.innerHTML = gameHTML(v);
  if (v && S.session) xmasEvents(v);
  if (focusId) { const el = document.getElementById(focusId); if (el) { el.focus(); try { el.setSelectionRange(caret, caret); } catch {} } }
}
const nick = (v, id) => v.players.find(p => p.id === id)?.nickname ?? '?';
// ── 크리스마스 알림: 스피드 체인지·영구강화·산타의 선물 (모두에게 팝업, 2.6초 뒤 자동 닫힘) ──
function xmasEvents(v) {
  const base = `${v.code}:${v.gameNo}:${v.roundNo}`;
  const r = v.round;
  if (v.santa) Xmas.notify({ key: base + ':santa', icon: '🎅', tone: 'gold', title: '산타의 선물 도착!',
    html: `${v.santa.afterRound}라운드를 마친 모두에게<br><b class="xbig">+${v.santa.amount}원</b><br><span class="small">라운드 수입 +15원과 함께 들어왔어요</span>` });
  for (const by of (r && r.upgrades) || []) {
    const me = by === v.meId;
    Xmas.notify({ key: base + ':up:' + by, icon: '⭐', tone: 'green', ms: 2200, title: me ? '영구강화 완료!' : `${esc(nick(v, by))}님 영구강화 현질!`,
      html: `${me ? '내' : esc(nick(v, by)) + '님의'} SPEED가 이제부터 <b>계속 +1</b><br><span class="small">취켓팅에도 적용 · 손 빠른 직장동료는 못 써요</span>` });
  }
  if (r && r.swap) {
    const sw = r.swap, by = esc(nick(v, sw.by)), w = esc(nick(v, sw.with));
    const mine = sw.by === v.meId || sw.with === v.meId;
    const upLost = v.players.find(p => p.id === sw.with)?.upgraded;
    Xmas.notify({ key: base + ':swap', icon: '🔄', tone: 'red', ms: 2800, title: '스피드 체인지!',
      html: `<b>${by}</b>님이 <b>${w}</b>님과 SPEED를 바꿨어요<div class="xswap"><span>${by}<b>${sw.byFrom} → ${sw.byTo}</b></span><span>${w}<b>${sw.withFrom} → ${sw.withTo}</b></span></div>`
        + (upLost ? `<span class="small">${w}님의 영구강화 +1까지 통째로 넘어갔어요 ㅋㅋ (이번 라운드만)</span>` : '')
        + (mine && v.options.mode !== 'online' ? `<span class="small">실물 SPEED 카드도 서로 바꿔 주세요</span>` : '') });
  }
}
// 결과 화면용 SPEED 계산식: 카드 9 + 영구강화 1 + 럭키박스 3 = 13
function speedExpr(r) {
  if (r.finalSpeed == null) return '';
  const parts = [];
  if (r.swap) parts.push(`체인지로 받은 ${r.baseSpeed}`);
  else { parts.push(`카드 ${r.cardSpeed ?? r.baseSpeed}`); if (r.upgradeBonus) parts.push('⭐영구강화 1'); }
  if (r.itemId === 'lucky') parts.push(`🎁럭키박스 ${r.luckyRoll}`);
  else if (r.itemId === 'colleague') return `${parts.join(' + ')} → 직장동료 12`;
  else if (r.itemId) parts.push(`${esc(itemName(r.itemId))} ${S.rules.ITEMS[r.itemId].bonus}`);
  return parts.join(' + ');
}
// 이번 라운드 크리스마스 이벤트 요약(체인지·럭키박스·영구강화)
function xmasSummaryHTML(v) {
  const r = v.round; if (!r) return '';
  const lines = [];
  if (r.swap) lines.push(`🔄 <b>${esc(nick(v, r.swap.by))}</b> 스피드 체인지 → <b>${esc(nick(v, r.swap.with))}</b>와 교환 (${r.swap.byFrom}↔${r.swap.byTo})`);
  for (const [out, label] of [[r.primary, '1차'], [r.retry && r.retry.outcome, '취켓팅']])
    for (const x of (out?.rows || [])) if (x.luckyRoll != null)
      lines.push(`🎁 <b>${esc(nick(v, x.playerId))}</b> ${label} 럭키박스 <b>+${x.luckyRoll}</b>${x.luckyWasted ? ' (열고 예매 안 함)' : ` → SPEED ${x.finalSpeed}`}`);
  for (const id of r.upgrades || []) lines.push(`⭐ <b>${esc(nick(v, id))}</b> 영구강화 구매`);
  return lines.length ? `<div class="card xmasbox"><h3>🎄 이번 라운드 크리스마스 이벤트</h3>${lines.map(l => `<div class="small">${l}</div>`).join('')}</div>` : '';
}
const spdMark = (p) => `${p.upgraded ? '<i class="star" title="영구강화">⭐</i>' : ''}`;
const itemName = (k) => S.rules.ITEMS[k]?.name ?? '';
const invHTML = (inv) => `<div class="inv">${S.rules.ITEM_ORDER.map(k => `<span>${esc(itemName(k))} ${inv[k]}</span>`).join('')}</div>`;

function homeHTML() {
  return `
  <div class="homehero">
    <div class="lights" aria-hidden="true"></div>
    <div class="moon" aria-hidden="true"></div>
    <div class="ribbon">CHRISTMAS EDITION</div>
    <div class="title">피켓팅의 신</div><div class="sub">K-POP 크리스마스 콘서트 티켓팅</div>
    <div class="treeRow" aria-hidden="true">${treeSVG(64)}${treeSVG(92)}${treeSVG(58)}</div>
    <div class="strip"><img src="${cardImg(2)}" style="--r:-7deg" alt=""><img src="${cardImg(34)}" style="--r:0deg;transform:translateY(-8px)" alt=""><img src="${cardImg(50)}" style="--r:7deg" alt=""></div>
    <div class="drift" aria-hidden="true"></div></div>
  ${S.session ? `<div class="card small muted">이전 방 ${esc(S.session.code)}에 다시 연결 중…</div>` : ''}
  ${S.homeMsg ? `<div class="card warnbox">${esc(S.homeMsg)}</div>` : ''}
  <div class="card"><h3>🧣 닉네임</h3>
    <input id="nick" type="text" maxlength="10" placeholder="예: 담온" value="${esc(readLS('kxmas.nick' + (SLOT ? '.' + SLOT : '')) || (SLOT ? '테스트' + SLOT : ''))}" autocomplete="nickname"></div>
  <div class="card"><h3>🎟️ 방 참가하기</h3>
    <div class="row"><input id="code" type="text" maxlength="4" placeholder="방 코드 4자리" value="${esc(urlRoom || S.lastCode || '')}" style="text-transform:uppercase" autocapitalize="characters">
    <button class="teal" data-act="join" style="flex:0 0 auto">참가</button></div></div>
  ${urlRoom ? '' : `<div class="card"><h3>🎅 방장이라면: 새 게임방 만들기</h3>
    <button class="primary block" data-act="create" data-mode="offline">모여서 하기 (실물 카드)</button>
    <button class="blue block" data-act="create" data-mode="online" style="margin-top:8px">온라인으로 하기 (앱이 카드 뽑기)</button>
    <p class="small muted" style="margin:8px 0 0">온라인은 만나지 않고 보이스톡 등을 켜 두고 하는 모드입니다. SPEED와 공연장을 앱이 무작위로 정합니다.</p></div>`}
  <div class="card xmasbox"><h3>🎁 크리스마스 에디션 특별 규칙</h3>
    <div class="small rules">
      <div>💰 시작 자금 <b>30원</b> · 매 라운드 +15원</div>
      <div>🎅 <b>산타의 선물</b>: 3라운드·6라운드가 끝나면 모두 <b>+10원</b></div>
      <div>⭐ <b>영구강화 25원</b>: SPEED 영구 +1(취켓팅 포함) · 직장동료 사용 불가</div>
      <div>🔄 <b>스피드 체인지 10원</b>: SPEED 공개 후·공연 공개 전, 라운드당 선착순 1명, 무작위 상대와 SPEED를 통째로 교환</div>
      <div>🎁 <b>럭키박스 7원</b>(2개): 열면 SPEED +0~+5 랜덤, 그 예매엔 럭키박스만</div>
    </div></div>
  <p class="small muted center">3~8명 · 10라운드 · 크리스마스 공연장 카드 50장 + SPEED 카드 8장</p>`;
}
// 장식용 크리스마스 트리(원본 그림)
function treeSVG(h) {
  return `<svg width="${Math.round(h * .72)}" height="${h}" viewBox="0 0 72 100"><polygon points="36,4 39,12 48,12 41,17 44,26 36,20 28,26 31,17 24,12 33,12" fill="#F4C542"/>
    <polygon points="36,18 58,50 46,50 64,76 8,76 26,50 14,50" fill="#1E7A4C"/><polygon points="36,18 58,50 46,50 64,76 36,76" fill="#16613C"/>
    <rect x="31" y="76" width="10" height="14" rx="2" fill="#7A4A2A"/>
    <circle cx="30" cy="44" r="3" fill="#E23B4E"/><circle cx="43" cy="56" r="3" fill="#F4C542"/><circle cx="25" cy="66" r="3" fill="#7EC8F0"/>
    <circle cx="48" cy="69" r="3" fill="#E23B4E"/><circle cx="36" cy="62" r="2.5" fill="#fff"/></svg>`;
}

function timerSelectHTML(v) {
  return `<div class="row wrap"><span class="grow">예매 제한시간</span>${S.rules.CONFIG.TIMER_CHOICES.map(t =>
    `<button class="sm ${v.options.timerSec === t ? 'teal' : 'ghost'}" data-act="timer" data-v="${t}">${t === 60 ? '1분' : t + '초'}</button>`).join('')}</div>`;
}

function modeSelectHTML(v) {
  const on = v.options.mode === 'online';
  return `<div class="row wrap"><span class="grow">진행 방식</span>
    <button class="sm ${!on ? 'teal' : 'ghost'}" data-act="mode" data-v="offline">모여서(실물 카드)</button>
    <button class="sm ${on ? 'teal' : 'ghost'}" data-act="mode" data-v="online">온라인</button></div>
    <p class="small muted" style="margin:6px 0 0">${on ? '앱이 SPEED를 나눠 주고, 공연장을 빽빽 4 · 적당 3 · 여유 3으로 섞어 무작위로 공개합니다.' : '실물 SPEED 카드와 공연장 카드를 뽑아 번호를 입력합니다.'}</p>`;
}
function bigSelectHTML(v) {
  return `<div class="row wrap"><span class="grow">3·4인 큰 공연장</span>
    <button class="sm ${v.options.excludeBig ? 'teal' : 'ghost'}" data-act="big" data-v="1">제외</button>
    <button class="sm ${!v.options.excludeBig ? 'teal' : 'ghost'}" data-act="big" data-v="0">포함</button></div>
    <p class="small muted" style="margin:6px 0 0">제외하면 3인은 1~25·41~45번(30장), 4인은 1~30·41~45번(35장)만 씁니다. 5~6인은 50장 전부, 7~8인은 1~10번을 뺀 40장입니다.</p>`;
}
function lobbyHTML(v) {
  const isHost = v.hostId === v.meId; const me = v.players.find(p => p.isMe);
  const n = v.players.length;
  const link = `${location.origin}/?room=${v.code}`;
  return `
  <div class="center"><div class="brand">🎄 피켓팅의 신 · 크리스마스 대기실</div>
    <div class="codebox">${esc(v.code)}</div>
    <img class="qr" src="/api/qr?code=${esc(v.code)}" alt="방 참가 QR코드">
    <div class="small muted">카메라로 QR을 찍거나 링크로 들어오세요</div>
    <div class="row" style="justify-content:center;margin-top:6px"><button class="sm ghost" data-act="share" data-link="${esc(link)}">링크 보내기</button></div></div>
  ${v.notice ? `<div class="card warnbox">${esc(v.notice)}</div>` : ''}
  <div class="card"><div class="spread"><h3>참가자 ${n}명</h3><span class="small muted">3~8명</span></div>
    <div class="plist">${v.players.map(p => `<div class="pl ${p.isMe ? 'me' : ''}"><div class="grow"><b>${esc(p.nickname)}</b>
      ${p.isHost ? '<span class="badge pink">방장</span>' : '<span class="badge ok">입장</span>'}
      ${p.online ? '' : '<span class="badge off">연결 끊김</span>'}</div>
      ${isHost && !p.isHost ? `<button class="sm ghost" data-act="kick" data-id="${p.id}" aria-label="내보내기">✕</button>` : ''}</div>`).join('')}</div></div>
  <div class="card"><h3>내 이름</h3><div class="row"><input id="rename" type="text" maxlength="10" value="${esc(S.renameDraft ?? me.nickname)}">
    <button class="teal" data-act="rename" style="flex:0 0 auto">반영</button></div>
    <p class="small muted">게임 시작 전까지 바꿀 수 있습니다. 레디는 필요 없고, 모두 모이면 방장이 시작합니다.</p></div>
  ${isHost ? `<div class="card">${modeSelectHTML(v)}<hr style="border:none;border-top:1px dashed var(--line);margin:12px 0">${timerSelectHTML(v)}<hr style="border:none;border-top:1px dashed var(--line);margin:12px 0">${bigSelectHTML(v)}</div>`
    : `<div class="card small muted">${v.options.mode === 'online' ? '온라인 모드(앱이 카드 뽑기)' : '모여서 하기(실물 카드)'} · 예매 제한시간 ${v.options.timerSec === 60 ? '1분' : v.options.timerSec + '초'} · 3·4인 큰 공연장 ${v.options.excludeBig ? '제외' : '포함'}</div>`}
  <div class="actionbar"><div class="inner">
    <button class="ghost" data-act="leave">← 뒤로</button>
    ${isHost ? `<button class="primary" data-act="start" ${n >= 3 && n <= 8 && !S.busy ? '' : 'disabled'}>${n >= 3 ? `🎄 게임 시작 (${n}명)` : `3명부터 시작 (${n}명)`}</button>`
      : `<button disabled>방장이 시작하면 바로 열려요</button>`}
  </div></div>`;
}

function setupHTML(v) {
  const isHost = v.hostId === v.meId; const n = v.players.length;
  const list = v.players.map((p, i) => `<div class="pl ${p.isMe ? 'me' : ''}">
      <div class="pri ${p.id === v.firstPlayerId ? 'first' : ''}">${i + 1}</div>
      <div class="grow"><b>${esc(p.nickname)}</b> ${p.id === v.firstPlayerId ? '<span class="badge pink">선진입 마커</span>' : ''}</div>
      ${isHost ? `<div class="row"><button class="sm ghost" data-act="up" data-id="${p.id}" ${i === 0 ? 'disabled' : ''}>▲</button>
        <button class="sm ghost" data-act="down" data-id="${p.id}" ${i === n - 1 ? 'disabled' : ''}>▼</button>
        <button class="sm ${p.id === v.firstPlayerId ? 'teal' : 'ghost'}" data-act="first" data-id="${p.id}">마커</button></div>` : ''}</div>`).join('');
  return `<div class="center"><div class="brand">🎄 피켓팅의 신 · 게임 준비</div><h2>착석 순서와 선진입 마커</h2></div>
    <div class="card"><p class="small">${isHost && v.options.mode === 'online' ? '보이스톡에서 정한 대로 ▲▼로 순서를 정하고, 처음 선진입 마커를 받을 사람을 고르세요. 이 순서대로 매 라운드 한 칸씩 넘어갑니다.' : isHost ? '① 실제 테이블에 앉은 순서대로 <b>시계방향</b>이 되도록 ▲▼로 정렬하세요.<br>② <b>가장 최근에 티켓팅을 해 본 사람</b>에게 선진입 마커를 주세요. (없거나 동률이면 가위바위보)' : '방장이 착석 순서와 선진입 마커를 정하고 있습니다.'}</p>
    <div class="plist">${list}</div>
    <p class="small muted">마커를 가진 사람이 1라운드 1위, 이후 매 라운드 시계방향으로 한 칸씩 넘어갑니다.</p></div>
    <div class="actionbar"><div class="inner">${isHost ? `<button class="primary" data-act="confirmSetup" ${S.busy ? 'disabled' : ''}>순서 확정 → 1라운드 시작</button>` : '<button disabled>방장이 순서를 정하는 중</button>'}</div></div>`;
}

function topHTML(v) {
  const myP = v.players.find(p => p.isMe);
  return `<div class="top">
    <div class="garland" aria-hidden="true"></div>
    <div class="appbar"><div><div class="brand">🎄 피켓팅의 신 <span class="xed">X-MAS</span></div><div class="meta">ROUND ${v.roundNo} / ${v.totalRounds} · 방 ${esc(v.code)}</div></div>
      <span class="row"><button class="iconbtn" data-act="status">전체 현황</button><button class="iconbtn" data-act="leave">나가기</button></span></div>
    <div class="stats">
      <div class="stat"><b>${v.me.money}</b><span>내 돈(원)</span></div>
      <div class="stat"><b>${v.me.score}</b><span>만족도</span></div>
      ${['RETRY_SPEED', 'RETRY_SELECT'].includes(v.phase) && v.round?.retry.participants.includes(v.meId)
        ? `<div class="stat hl"><b>${myP.retryEff ?? '–'}</b><span>취켓팅 SPEED${myP.upgraded ? ' ⭐' : ''}</span></div>`
        : `<div class="stat"><b>${myP.effSpeed ?? '–'}</b><span>내 SPEED${myP.upgraded ? ' ⭐' : ''}</span></div>`}
      <div class="stat hl"><b>${myP.priority + 1}위</b><span>선진입 순위</span></div>
    </div>${scoreboardHTML(v)}${SELECT_PHASES.includes(v.phase) && (v.deadline || v.paused)
      ? `<div class="toptimer"><span>${v.phase === 'RETRY_SELECT' ? '취켓팅' : '예매'} ${preOpen() ? '' : '남은 시간'}</span><b class="cdv">${timerText()}</b></div>` : ''}</div>`;
}
const cardImg = (id) => `/cards/card${pad(id)}.jpg`;
// 카드 이미지에서 사진 영역만 잘라 보여 줌(PDF에서 측정한 카드별 사진 틀)
function photoStyle(id) {
  const f = (S.frames && S.frames[id]) || [0.0714, 0.3103, 0.8571, 0.4];
  const [fx, fy, fw, fh] = f;
  const ratio = (fw * 178.6) / (fh * 246.6);
  return `background-image:url(${cardImg(id)});background-size:${(100 / fw).toFixed(2)}% auto;` +
    `background-position:${(fx / (1 - fw) * 100).toFixed(2)}% ${(fy / (1 - fh) * 100).toFixed(2)}%;aspect-ratio:${ratio.toFixed(3)}`;
}
// 예매 사이트 상품 상단처럼: 공연 사진 + 공연명
function heroHTML(c, { retry = false } = {}) {
  return `<div class="hero"><div class="ph" style="${photoStyle(c.id)}"></div><div class="shade"></div>
    <button class="cardbtn" data-act="viewCard" data-id="${c.id}">카드 보기</button>
    <div class="info"><span class="pill ${retry ? 'pink' : 'lime'}">${retry ? '취켓팅' : '공연 카드'} · LIVE #${pad(c.id)}</span>
      <h1>${esc(c.name)}</h1><div class="small" style="opacity:.9;font-weight:700">${esc(c.category)} · 총 ${c.seats.length}석</div></div></div>`;
}
function miniHeroHTML(c) {
  return `<div class="card row" style="padding:8px"><div class="ph" style="${photoStyle(c.id)};width:76px;flex:0 0 76px;border-radius:10px"></div>
    <div class="grow"><div class="small muted" style="font-weight:800">LIVE #${pad(c.id)} · ${esc(c.category)}</div><b>${esc(c.name)}</b></div>
    <button class="sm ghost" data-act="viewCard" data-id="${c.id}">카드</button></div>`;
}
const gradeOf = (id) => id.startsWith('VIP') ? 'g-vip' : id.startsWith('스탠딩') ? 'g-st' : id[0] === 'R' ? 'g-r' : id[0] === 'S' ? 'g-s' : 'g-a';
function legendHTML(c) {
  const g = [['g-vip', 'VIP', 'var(--g-vip)'], ['g-r', 'R석', 'var(--g-r)'], ['g-s', 'S석', 'var(--g-s)'], ['g-a', 'A석', 'var(--g-a)'], ['g-st', '스탠딩', 'var(--g-st)']];
  const used = new Set(c.seats.map(s => gradeOf(s.id)));
  return `<div class="legend">${g.filter(x => used.has(x[0])).map(x => `<span><i style="background:${x[2]}"></i>${x[1]}</span>`).join('')}</div>`;
}

// 상단 고정 순위판: 만족도 → 동점이면 잔액 순(최종 순위 규칙과 동일)
function scoreboardHTML(v) {
  const ps = v.players.filter(p => !p.left);
  const better = (q, p) => q.score > p.score || (q.score === p.score && q.money > p.money);
  const rows = ps.map(p => ({ p, rank: 1 + ps.filter(q => better(q, p)).length })).sort((a, b) => a.rank - b.rank);
  return `<div class="board">${rows.map(({ p, rank }) => `<div class="bchip ${p.isMe ? 'me' : ''} ${rank === 1 ? 'first' : ''}">
    <span class="br">${rank}</span><span class="bn">${esc(p.nickname)}</span><span class="bs"><b>${p.score}</b>점 · ${p.money}원</span></div>`).join('')}</div>`;
}

function statusModalHTML(v) {
  if (!S.showStatus) return '';
  return `<div class="modal" data-act="closeStatus"><div class="sheet" data-stop="1">
    <div class="spread"><h2>전체 현황 (R${v.roundNo})</h2><button class="sm ghost" data-act="closeStatus">닫기</button></div>
    <div class="plist">${[...v.players].sort((a, b) => a.priority - b.priority).map(p => `<div class="pl ${p.isMe ? 'me' : ''}" style="align-items:flex-start">
      <div class="pri ${p.priority === 0 ? 'first' : ''}">${p.priority + 1}</div>
      <div class="grow"><div class="spread"><b>${esc(p.nickname)}${p.left ? ' <span class="badge off">나감</span>' : ''}</b><span><b>${p.money}</b>원 · <b>${p.score}</b>점</span></div>
        <div class="small muted">티켓 ${p.ticketCount}장 · 연속 실패 ${p.failStreak}회</div>${invHTML(p.inventory)}</div></div>`).join('')}</div>
    <p class="small muted">숫자 = 이번 라운드 선진입 순위(시계방향)</p></div></div>`;
}

function playersHTML(v, mode) {
  return `<div class="card"><h3>플레이어 <span class="small muted">(숫자 = 선진입 순위)</span></h3><div class="plist">${
    [...v.players].sort((a, b) => a.priority - b.priority).map(p => {
      let st = '';
      if (mode === 'speed') st = p.baseSpeed != null ? '<span class="badge ok">입력</span>' : '<span class="badge">입력 전</span>';
      if (mode === 'rspeed') st = p.retrySpeedEntered ? '<span class="badge ok">입력</span>' : (v.round.retry.participants.includes(p.id) ? '<span class="badge">입력 전</span>' : '');
      if (mode === 'select') st = p.inStage ? (p.submitted ? '<span class="badge ok">예매 완료</span>' : '<span class="badge">고르는 중</span>') : '<span class="badge">관전</span>';
      if (mode === 'retry' && p.retryDecider) st = p.retryDecided ? '<span class="badge ok">선택 완료</span>' : '<span class="badge warn">고르는 중</span>';
      if (mode === 'video' && p.videoEligible) st = p.videoDecided ? '<span class="badge ok">선택 완료</span>' : '<span class="badge warn">고르는 중</span>';
      const swapped = v.round?.swap && [v.round.swap.by, v.round.swap.with].includes(p.id) && !['rspeed', 'retrysel'].includes(mode);
      const spd = (mode === 'rspeed' || mode === 'retrysel' ? (p.retryEff ?? (p.retrySpeedEntered ? '?' : '')) : (p.effSpeed ?? '–')) + (swapped ? '<i class="swp">🔄</i>' : '');
      return `<div class="pl ${p.isMe ? 'me' : ''}"><div class="pri ${p.priority === 0 ? 'first' : ''}">${p.priority + 1}</div>
        <div class="grow"><b>${esc(p.nickname)}</b>${spdMark(p)}${p.isHost ? ' <span class="badge pink">방장</span>' : ''}${p.left ? ' <span class="badge off">나감</span>' : (p.online ? '' : ' <span class="badge off">끊김</span>')}<br>
        <span class="small muted">${p.money}원 · ${p.score}점</span></div>${st}<div class="spd">${spd}</div></div>`;
    }).join('')}</div></div>`;
}

// 🎄 크리스마스 상점: 영구강화 / 스피드 체인지 (라운드 시작, 공연 공개 전)
function shopHTML(v, me) {
  const C = S.rules.CONFIG; const r = v.round; const sw = r.swap;
  const ready = r.speedsReady;
  const upBtn = me.upgraded
    ? `<div class="shopitem done"><div class="si">⭐</div><div class="grow"><b>영구강화 완료</b><div class="small muted">SPEED 계속 +1 (취켓팅 포함)</div></div></div>`
    : `<button class="shopitem" data-act="upgrade" ${v.me.money >= C.UPGRADE_COST && !S.busy ? '' : 'disabled'}><div class="si">⭐</div><div class="grow"><b>영구강화 · ${C.UPGRADE_COST}원</b>
        <div class="small">지금부터 SPEED 영구 +1 · 직장동료 사용 불가</div></div></button>`;
  let swBtn;
  if (sw) swBtn = `<div class="shopitem done"><div class="si">🔄</div><div class="grow"><b>이번 라운드 체인지 마감</b><div class="small muted">${esc(nick(v, sw.by))} ↔ ${esc(nick(v, sw.with))} (${sw.byFrom}↔${sw.byTo})</div></div></div>`;
  else swBtn = `<button class="shopitem red" data-act="swap" ${ready && v.me.money >= C.SWAP_COST && !S.busy ? '' : 'disabled'}><div class="si">🔄</div><div class="grow"><b>스피드 체인지 · ${C.SWAP_COST}원</b>
        <div class="small">${ready ? '선착순 1명! 나와 SPEED가 다른 사람과 무작위로 통째 교환' : '모두 SPEED를 입력하면 쓸 수 있어요'}</div></div></button>`;
  return `<div class="card xmasbox"><h3>🎄 크리스마스 상점 <span class="small muted">공연 공개 전까지</span></h3><div class="shop">${upBtn}${swBtn}</div>
    ${v.hostId === v.meId ? '<p class="small muted" style="margin:8px 0 0">방장: 스피드 체인지·영구강화를 쓸 사람이 있는지 물어본 뒤 공연을 공개하세요.</p>' : ''}</div>`;
}
function seatGrid(c, { stage, v, selectable }) {
  const retry = stage !== 'primary';
  const me = v.me, d = S.draft, I = S.rules.ITEMS;
  const itemCost = d.itemId ? I[d.itemId].cost : 0;
  return `<div class="stage">STAGE</div>${legendHTML(c)}<div class="seats">${c.seats.map(s => {
    const owner = v.round.sold[s.id];
    const price = retry ? rp(s.price) : s.price;
    const short = selectable && !owner && price + itemCost > me.money;
    const inner = `<span class="sid">${esc(s.id)}</span><span class="sp"><b>${price}</b>원 · <span class="pts">${s.satisfaction}점</span></span>
      ${retry && !owner ? `<span class="orig">원가 ${s.price}원</span>` : ''}
      ${owner ? `<span class="tag" style="color:var(--muted)">매진 · ${esc(nick(v, owner))}</span>` : (short ? '<span class="tag">돈 부족</span>' : '')}`;
    const cls = `seat ${gradeOf(s.id)} ${d.seatId === s.id && selectable ? 'sel' : ''} ${owner ? 'sold' : ''}`;
    return selectable
      ? `<button class="${cls}" data-act="seat" data-id="${esc(s.id)}" ${owner ? 'disabled' : ''}>${inner}</button>`
      : `<div class="${cls}">${inner}</div>`;
  }).join('')}</div>`;
}

// 예매(1차/경쟁 취켓팅) 화면
function selectBlock(v, c, stage) {
  const d = S.draft, I = S.rules.ITEMS, me = v.me, myP = v.players.find(p => p.isMe);
  const base = stage === 'primary' ? myP.effSpeed : myP.retryEff;
  const roll = v.round.myLucky;   // 럭키박스를 열었으면 이번 예매는 럭키박스로 고정
  if (roll != null) d.itemId = 'lucky';
  const seat = c.seats.find(s => s.id === d.seatId);
  const price = seat ? (stage === 'primary' ? seat.price : rp(seat.price)) : 0;
  const itemCost = d.itemId && d.itemId !== 'lucky' ? I[d.itemId].cost : 0;   // 럭키박스는 열 때 이미 냄
  const luckyBtn = roll != null
    ? `<div class="luckyopen"><div class="lb">🎁</div><div><b>럭키박스 결과 +${roll}</b><div class="small">이번 예매는 럭키박스로 확정 · 다른 아이템 불가 (7원 이미 지불)</div></div></div>`
    : `<button class="item luckybtn" data-act="openLucky" ${me.inventory.lucky > 0 && me.money >= I.lucky.cost && !S.busy && !preOpen() ? '' : 'disabled'}>
        <div class="nm">🎁 럭키박스 열기 <span class="small muted">×${me.inventory.lucky}</span></div>
        <div class="ef">${I.lucky.cost}원 · SPEED +0~+5 랜덤 · 열면 이번 예매엔 럭키박스만${me.inventory.lucky <= 0 ? ' · <b>모두 사용</b>' : me.money < I.lucky.cost ? ' · <b>돈 부족</b>' : ''}</div></button>`;
  const items = (roll != null ? '' : `<button class="item ${!d.itemId ? 'sel' : ''}" data-act="item" data-id=""><div class="nm">아이템 안 씀</div><div class="ef">0원</div></button>` +
    S.rules.ITEM_ORDER.filter(k => k !== 'lucky').map(k => {
      let why = '';
      if (me.inventory[k] <= 0) why = '모두 사용';
      else if (k === 'colleague' && me.upgraded) why = '영구강화 구매자 불가';
      else if (k === 'colleague' && base !== 6) why = '기본 6일 때만';
      return `<button class="item ${d.itemId === k ? 'sel' : ''}" data-act="item" data-id="${k}" ${why ? 'disabled' : ''}>
        <div class="nm">${esc(I[k].name)} <span class="small muted">×${me.inventory[k]}</span></div>
        <div class="ef">${esc(I[k].desc)} · ${I[k].cost}원${why ? ` · <b>${why}</b>` : ''}</div></button>`;
    }).join('')) + luckyBtn;
  const spd = d.itemId === 'lucky' ? base + roll : d.itemId === 'colleague' ? 12 : base + (d.itemId ? I[d.itemId].bonus : 0);
  let summary = '<div class="muted">좌석을 고르세요. 아이템은 최대 1개입니다.</div>', can = false;
  if (seat) {
    const total = price + itemCost;
    can = total <= me.money;
    summary = can
      ? `<div class="spread"><span>예상 SPEED</span><span class="big">${spd}</span></div>
         <div class="small">성공 시 −${total}원, +${seat.satisfaction}점 → 잔액 ${me.money - total}원</div>
         <div class="small muted">${d.itemId === 'lucky' ? '럭키박스 값 7원은 이미 냈습니다' : `실패 시 아이템 값 −${itemCost}원만 나갑니다`}</div>`
      : `<div class="warnbox" style="font-size:1.05rem">돈이 부족해서 예매할 수 없습니다.</div><div class="small muted">필요 ${total}원 / 보유 ${me.money}원${d.itemId ? ' · 아이템을 빼 보세요' : ''}</div>`;
  }
  const step = !seat ? 0 : 1;
  const body = `${heroHTML(c, { retry: stage !== 'primary' })}
    <div class="timerbar"><div><div class="lbl">${stage === 'primary' ? '1차 티켓팅 진행 중' : '취켓팅 진행 중'}</div><div class="small" style="opacity:.8">남은 시간</div></div><div id="cd" class="countdown">${remainingSec() ?? ''}초</div></div>
    <div class="steps"><span class="${step === 0 ? 'on' : ''}">① 좌석 선택</span><span class="${step === 1 ? 'on' : ''}">② 아이템</span><span>③ 예매하기</span></div>
    <div class="card"><p class="small muted" style="margin-top:0">${stage === 'primary' ? '시간 안에 예매하기를 누르지 않으면 포기입니다. 안 할 거면 예매 포기를 누르세요. 모두 누르면 바로 결과가 나옵니다.' : '가격은 원가의 1.5배(올림), 만족도는 전부. 시간 안에 누르지 않으면 포기입니다.'}</p>
    ${seatGrid(c, { stage, v, selectable: true })}</div>
    <div class="card"><h3>🎁 아이템 <span class="small muted">최대 1개 · 사용하면 당첨 여부와 상관없이 소모</span></h3>
    <div class="small muted" style="margin:-4px 0 8px">내 SPEED <b>${base}</b>${myP.upgraded && !(stage === 'primary' && v.round.swap && [v.round.swap.by, v.round.swap.with].includes(v.meId)) ? ' (⭐영구강화 +1 포함)' : ''}${stage === 'primary' && v.round.swap && [v.round.swap.by, v.round.swap.with].includes(v.meId) ? ' (🔄 체인지로 받은 SPEED)' : ''}</div>
    <div class="items">${items}</div></div>
    <div class="summary">${summary}</div>`;
  const pre = preOpen();
  const bar = `<button class="ghost" data-act="giveUp" style="flex:0 0 30%" ${S.busy || pre ? 'disabled' : ''}>예매 포기</button><button class="primary block" data-act="buy" ${can && !S.busy && !pre ? '' : 'disabled'}>${pre ? `<span class="cdv">${timerText()}</span>` : (seat ? (can ? `예매하기 · SPEED ${spd} · ${price + itemCost}원` : '돈 부족') : '좌석을 고르세요') + ` · ⏱<span class="cdv">${timerText()}</span>`}</button>`;
  return { body, bar };
}

function rowLine(v, r, retry) {
  return `<div class="res-line"><span>${r.won ? '<span class="win">성공</span>' : '<span class="lose">실패</span>'} ${esc(nick(v, r.playerId))} <span class="small muted">(${r.priority + 1}위)</span></span>
    <span class="small">SPEED <b>${r.finalSpeed}</b> = ${speedExpr(r)}</span></div>
    <div class="small muted" style="margin:-2px 0 4px">${esc(r.reason)}${r.itemCost ? ` · 아이템 −${r.itemCost}원` : ''}${r.won ? ` · 좌석 −${r.seatPrice}원 · +${r.scoreGain}점` : ''}</div>`;
}
function outcomeHTML(v, c, out, retry, title) {
  if (!out) return '';
  const bySeat = {};
  for (const r of out.rows) if (r.action === 'apply') (bySeat[r.seatId] ||= []).push(r);
  const blocks = c.seats.filter(s => bySeat[s.id]).map(s => {
    const g = bySeat[s.id].sort((a, b) => (b.won - a.won) || (b.finalSpeed - a.finalSpeed) || (a.priority - b.priority));
    const solo = g.length === 1 && g[0].finalSpeed == null;
    return `<div class="res-seat ${g.some(r => r.won) ? 'has-win' : ''}"><b>${esc(s.id)}</b> <span class="small muted">${retry ? rp(s.price) : s.price}원 · ${s.satisfaction}점 · 신청 ${g.length}명</span>
      ${solo ? `<div class="res-line"><span class="win">성공</span> ${esc(nick(v, g[0].playerId))} <span class="small muted">단독 취켓팅 확정 구매 · −${g[0].seatPrice}원 · +${g[0].scoreGain}점</span></div>` : g.map(r => rowLine(v, r, retry)).join('')}</div>`;
  }).join('');
  const others = out.rows.filter(r => r.action !== 'apply');
  return `<div class="card"><h3>${title}</h3>${blocks || '<p class="muted">예매한 사람이 없습니다.</p>'}
    ${others.length ? `<p class="small muted">포기: ${others.map(r => esc(nick(v, r.playerId)) + (r.luckyWasted ? ` (🎁+${r.luckyRoll} 열고 포기)` : '')).join(', ')}</p>` : ''}</div>`;
}
// 내 결과 배너(누구와 겹쳤고 왜 졌는지)
function myBanner(v, out, retry) {
  const mine = out && out.rows.find(r => r.playerId === v.meId);
  if (!mine) return '';
  const label = retry ? '취켓팅' : '예매';
  if (mine.won) return `<div class="banner win"><div class="head">🎉 ${label} 성공! ${esc(mine.seatId)}</div>
    <div class="detail">SPEED <b>${mine.finalSpeed ?? '-'}</b>${mine.finalSpeed != null ? ` = ${speedExpr(mine)}` : ''}<br>−${mine.seatPrice + mine.itemCost}원 · +${mine.scoreGain}점${mine.rivals.length ? `<br>경쟁: ${mine.rivals.map(id => esc(nick(v, id))).join(', ')} — ${esc(mine.reason)}` : ''}</div></div>`;
  if (mine.action !== 'apply') return `<div class="banner lose"><div class="head">${label} 실패</div><div class="detail">${esc(mine.reason)}</div></div>`;
  const rivals = out.rows.filter(r => r.seatId === mine.seatId && r.playerId !== v.meId);
  const lines = rivals.map(r => `· ${esc(nick(v, r.playerId))}: ${speedExpr(r)} = <b>${r.finalSpeed}</b> (선진입 ${r.priority + 1}위)${r.won ? ' → 성공' : ''}`).join('<br>');
  return `<div class="banner lose"><div class="head">${label} 실패 · ${esc(mine.seatId)}</div>
    <div class="detail">나: ${speedExpr(mine)} = <b>${mine.finalSpeed}</b> (선진입 ${mine.priority + 1}위)<br>${lines}<br>
    <b>${esc(mine.reason)}</b>${mine.itemCost ? `<br>아이템 값 −${mine.itemCost}원은 돌려받지 못합니다.` : ''}</div></div>`;
}

function retryPopupHTML(v, c) {
  const out = v.round?.retry?.outcome;
  const key = `${v.code}:${v.gameNo}:${v.roundNo}`;
  if (!out || S.dismissed[key]) return '';
  return `<div class="modal"><div class="sheet">
    <div class="spread"><h2>취켓팅 결과</h2><button class="sm ghost" data-act="dismiss" data-k="${key}">닫기</button></div>
    ${myBanner(v, out, true)}${outcomeHTML(v, c, out, true, v.round.retry.mode === 'solo' ? '단독 취켓팅' : '경쟁 취켓팅')}
    <button class="primary block" data-act="dismiss" data-k="${key}">확인</button></div></div>`;
}

function gameHTML(v) {
  const isHost = v.hostId === v.meId; const me = v.players.find(p => p.isMe);
  const c = v.round && v.round.concertId ? S.byId[v.round.concertId] : null;
  let body = '', bar = '', mode = '';
  const wait = (t) => `<button disabled>${t}</button>`;
  switch (v.phase) {
    case 'SPEED_INPUT': {
      mode = 'speed';
      const sc = v.round.speedCheck;
      const head = `<div class="card center"><div class="small muted">ROUND ${v.roundNo}</div>
        <div class="bigq">이번 라운드 나의 선진입 순위: <span style="color:var(--pink)">${me.priority + 1}위</span> / ${v.playerCount}명</div>
        <div class="small">보유 ${v.me.money}원 · 만족도 ${v.me.score}점</div>${invHTML(v.me.inventory)}</div>`;
      const shop = shopHTML(v, me);
      if (v.options.mode === 'online') {
        body = head + `<div class="card center"><h2>이번 라운드 내 SPEED</h2>
          <div class="speedbtns" style="grid-template-columns:1fr;max-width:140px;margin:0 auto"><button class="sel" disabled style="opacity:1">${me.effSpeed}</button></div>
          <p class="small muted">${me.effSpeed !== me.baseSpeed ? `받은 카드 ${me.baseSpeed}${v.round.swap && [v.round.swap.by, v.round.swap.with].includes(v.meId) ? ' → 🔄 체인지' : ' + ⭐영구강화 1'} · ` : ''}앱이 무작위로 나눠 줬습니다. 모두의 SPEED는 아래 플레이어 목록에서 볼 수 있습니다.${v.activeCount === 3 ? ' (3인: 6·7·8·9 중 3장, 1장은 아무도 모르게 빠짐)' : ''}</p></div>` + shop;
        bar = isHost ? `<button class="primary" data-act="revealConcert" ${S.busy ? 'disabled' : ''}>공연 공개 (${v.options.timerSec}초 예매)</button>` : wait('방장이 공연을 공개하면 시작');
        break;
      }
      const setTxt = v.activeCount === 3 ? '6·7·8·9 네 장을 섞어 3장만 나눠 갖고(1장은 보지 않고 빼 둠)' : `SPEED 카드(${sc.expected.join('·')})를 섞어 한 장씩 나눠 갖고`;
      body = head + `
        <div class="card"><h2>① 기본 SPEED 입력</h2>
        <p class="small muted">${setTxt}, 받은 숫자를 누르세요.</p>
        <div class="speedbtns">${[6, 7, 8, 9].map(n => `<button data-act="speed" data-v="${n}" class="${me.baseSpeed === n ? 'sel' : ''}" ${v.round.swap ? 'disabled' : ''}>${n}</button>`).join('')}</div>
        ${v.round.swap ? `<p class="small" style="font-weight:800;color:var(--red)">🔄 스피드 체인지 이후에는 SPEED 입력을 바꿀 수 없어요.${me.effSpeed !== me.baseSpeed ? ` 지금 내 SPEED는 <b>${me.effSpeed}</b>입니다.` : ''}</p>` : ''}
        ${me.upgraded && !v.round.swap && me.baseSpeed != null ? `<p class="small" style="font-weight:800;color:var(--green)">⭐ 영구강화: 카드 ${me.baseSpeed} + 1 = 내 SPEED <b>${me.effSpeed}</b></p>` : ''}
        ${sc.complete && !sc.ok ? `<div class="warnbox">입력값이 카드 구성(${v.activeCount === 3 ? '6·7·8·9 중 서로 다른 3장' : sc.expected.join('·')})과 다릅니다. 실물 카드를 확인하고 고쳐 주세요.</div>` : ''}
        ${sc.ok ? '<p class="small" style="color:var(--blue);font-weight:800">전원 입력 완료. 스피드 체인지를 쓸 사람이 없으면 방장이 공연장 카드를 공개합니다.</p>' : `<p class="small muted">입력 ${sc.entered}/${v.playerCount}</p>`}</div>` + shop;
      if (isHost && sc.ok) {
        const num = Number(S.concertDraft); let prev = '', ok = false;
        if (S.concertDraft !== '') {
          const cc = S.byId[num];
          if (!cc) prev = '<div class="warnbox">01~50 사이의 번호를 입력하세요.</div>';
          else if (v.usedConcertIds.includes(num)) prev = `<div class="warnbox">${pad(num)}번은 이미 사용한 공연입니다.</div>`;
          else if (v.activeCount >= 7 && num <= 10) prev = `<div class="warnbox">1~10번은 7~8인 게임에서 쓰지 않는 공연장입니다. 다른 공연장 번호를 입력해 주세요.</div>`;
          else if (v.allowedConcertIds && !v.allowedConcertIds.includes(num)) prev = `<div class="warnbox">${pad(num)}번은 큰 공연장입니다. 다른 공연장 번호를 입력해 주세요.</div>`;
          else { ok = true; prev = `<div class="row" style="align-items:flex-start"><img src="${cardImg(num)}" alt="" style="width:110px;border-radius:10px;box-shadow:var(--shadow)">
            <div><b>No.${pad(num)} ${esc(cc.name)}</b><p class="small muted">손에 든 실물 카드와 같은지 확인한 뒤 공개하세요.</p></div></div>`; }
        }
        body += `<div class="card"><h2>② 공연장 카드 번호</h2><p class="small muted">이번 인원용 공연장 카드를 섞어 한 장을 뽑고 번호를 입력하세요. 공개하면 7초 뒤 ${v.options.timerSec}초 예매가 시작됩니다.</p>
          <input id="concertNo" inputmode="numeric" pattern="[0-9]*" maxlength="2" placeholder="예: 27" value="${esc(S.concertDraft)}"><div style="margin-top:8px">${prev}</div></div>`;
        bar = `<button class="primary" data-act="setConcert" ${ok && !S.busy ? '' : 'disabled'}>공연 공개 → 예매 시작</button>`;
      } else bar = wait(sc.ok ? '방장이 공연장 카드를 뽑는 중' : `SPEED 입력 대기 (${sc.entered}/${v.playerCount})`);
      break;
    }
    case 'PRIMARY_SELECT': case 'RETRY_SELECT': {
      mode = v.phase === 'RETRY_SELECT' ? 'retrysel' : 'select';
      const stage = v.phase === 'PRIMARY_SELECT' ? 'primary' : 'retry';
      const done = v.players.filter(p => p.inStage && p.submitted).length, total = v.players.filter(p => p.inStage).length;
      if (!me.inStage) {
        body = `${heroHTML(c, { retry: true })}<div class="timerbar"><div class="lbl">취켓팅 진행 중 · 관전</div><div id="cd" class="countdown">${remainingSec()}초</div></div>
          <div class="card center"><p class="muted" style="margin:0">${v.round.retry.participants.map(id => esc(nick(v, id))).join(', ')} 님이 남은 좌석을 두고 경쟁합니다.</p></div>
          <div class="card">${seatGrid(c, { stage, v, selectable: false })}</div>`;
        bar = wait(`예매 완료 ${done}/${total}`);
      } else if (v.round.mySubmission) {
        const s = v.round.mySubmission;
        body = `${miniHeroHTML(c)}<div class="timerbar"><div class="lbl">${s.action === 'pass' ? '포기 완료' : '예매 접수 완료'} · 결과 대기</div><div id="cd" class="countdown">${remainingSec()}초</div></div>
          <div class="card center"><h2>${s.action === 'pass' ? '이번 예매는 포기했습니다' : '예매 접수 완료'}</h2>
          <p>${s.action === 'pass' ? '<b>예매 포기</b>를 선택했습니다.' : `좌석 <b>${esc(s.seatId)}</b> · 아이템 <b>${s.itemId ? esc(itemName(s.itemId)) : '안 씀'}</b>`}</p>
          <p class="muted">시간이 끝나거나 모두 예매하면 결과가 동시에 공개됩니다.</p><div class="bigq">${done} / ${total}</div></div>`;
        bar = wait('결과를 기다리는 중');
      } else ({ body, bar } = selectBlock(v, c, stage));
      if (v.paused) body = `<div class="card warnbox center">⏸ 방장이 시간을 멈췄습니다. 선택은 계속할 수 있습니다.</div>` + body;
      if (isHost) body = `<div class="card row"><span class="grow small">방장: 시간 ${v.paused ? '일시정지 중' : '진행 중'}</span>${v.paused
        ? '<button class="sm teal" data-act="resume">▶ 다시 시작</button>' : '<button class="sm ghost" data-act="pause">⏸ 일시정지</button>'}</div>` + body;
      break;
    }
    case 'PRIMARY_RESULT': {
      mode = 'retry';
      const out = v.round.primary;
      body = miniHeroHTML(c) + myBanner(v, out, false) + xmasSummaryHTML(v) + outcomeHTML(v, c, out, false, '1차 티켓팅 결과 (전체)');
      if (me.retryDecider && !me.retryDecided) {
        body += `<div class="card"><div class="bigq">취켓팅에 도전하시겠습니까?</div>
          <p class="small muted center">남은 좌석 가격은 원가의 <b>1.5배(올림)</b>, 만족도는 <b>전부</b>.<br>혼자 도전하면 원하는 좌석을 바로 구매하고, 2명 이상이면 SPEED를 다시 받아 경쟁합니다.</p>
          ${seatGrid(c, { stage: 'retry', v, selectable: false })}</div>`;
        bar = `<button class="ghost" data-act="retry" data-v="0">아니오</button><button class="primary" data-act="retry" data-v="1">예, 도전</button>`;
      } else {
        if (!me.hasTicket && v.round.retryBlocked.includes(v.meId)) body += '<div class="card warnbox">남은 좌석을 살 돈이 부족해 취켓팅에 도전할 수 없습니다.</div>';
        else if (me.retryDecider) body += `<div class="card small">내 선택: <b>${v.round.retryChoices[v.meId] ? '도전' : '도전 안 함'}</b></div>`;
        const waiting = v.players.filter(p => p.retryDecider && !p.retryDecided).map(p => esc(p.nickname));
        bar = wait(`취켓팅 도전 여부 선택 중: ${waiting.join(', ')}`);
      }
      break;
    }
    case 'RETRY_SOLO': {
      const pid = v.round.retry.participants[0];
      body = miniHeroHTML(c) + myBanner(v, v.round.primary, false);
      if (pid === v.meId) {
        const seat = c.seats.find(s => s.id === S.draft.seatId);
        const can = seat && !v.round.sold[seat.id] && rp(seat.price) <= v.me.money;
        body += `<div class="card"><h2>단독 취켓팅</h2><p class="small">도전자가 나 혼자입니다. 남은 좌석 중 하나를 골라 바로 구매하세요. (원가×1.5 올림, 만족도 전부)</p>
          ${seatGrid(c, { stage: 'retry', v, selectable: true })}</div>
          ${seat ? `<div class="summary">${can ? `−${rp(seat.price)}원 · +${seat.satisfaction}점 → 잔액 ${v.me.money - rp(seat.price)}원` : '<div class="warnbox">돈이 부족해서 예매할 수 없습니다.</div>'}</div>` : ''}`;
        bar = `<button class="ghost" data-act="soloGiveUp">포기</button><button class="primary" data-act="soloBuy" ${can && !S.busy ? '' : 'disabled'}>${seat ? `${esc(seat.id)} 구매 · ${rp(seat.price)}원` : '좌석을 고르세요'}</button>`;
      } else {
        body += `<div class="card center"><h2>단독 취켓팅</h2><p>${esc(nick(v, pid))}님 혼자 도전 → 남은 좌석을 고르는 중입니다.</p></div>`;
        bar = wait(`${nick(v, pid)}님이 좌석을 고르는 중`);
      }
      break;
    }
    case 'RETRY_SPEED': {
      mode = 'rspeed';
      const sc = v.round.retrySpeedCheck; const inIt = v.round.retry.participants.includes(v.meId);
      body = miniHeroHTML(c) + myBanner(v, v.round.primary, false) + `<div class="card"><h2>취켓팅 SPEED 다시 받기</h2>
        <p class="small">도전자 ${v.round.retry.participants.map(id => esc(nick(v, id))).join(', ')} — SPEED 카드를 다시 섞어 한 장씩 받고 입력하세요. 모두 입력하면 바로 ${v.options.timerSec}초 취켓팅이 시작됩니다.</p>
        ${inIt ? `<div class="speedbtns">${[6, 7, 8, 9].map(n => `<button data-act="speed" data-v="${n}" class="${me.retrySpeed === n ? 'sel' : ''}">${n}</button>`).join('')}</div>` : ''}
        ${sc.complete && !sc.ok ? `<div class="warnbox">입력값이 SPEED 카드 구성(${sc.expected.join('·')}) 안에서 나올 수 없는 조합입니다. 다시 확인하세요.</div>` : ''}</div>`;
      bar = wait(`SPEED 입력 ${sc.entered}/${v.round.retry.participants.length}`);
      break;
    }
    case 'VIDEO_SELECT': {
      mode = 'video';
      const vid = v.round.video;
      body = miniHeroHTML(c) + myBanner(v, v.round.primary, false);
      if (vid.eligible.includes(v.meId) && !(v.meId in vid.choices)) {
        body += `<div class="card center"><h2>공연 실황 영상</h2><div class="bigq">2회 이상 연속으로 예매하지 못했습니다.<br>공연 실황 영상을 구매하시겠습니까?</div>
          <p><b>5원</b> → 만족도 <b>+3점</b></p><p class="small muted">연속 실패 ${v.me.failStreak}회 · 구매해도 실패 기록은 유지되고, 티켓을 얻으면 0회가 됩니다.</p></div>`;
        bar = `<button class="ghost" data-act="video" data-w="0">아니오</button><button class="primary" data-act="video" data-w="1">예 (−5원 / +3점)</button>`;
      } else bar = wait(`영상 구매 선택 중: ${v.players.filter(p => p.videoEligible && !p.videoDecided).map(p => p.nickname).join(', ')}`);
      break;
    }
    case 'ROUND_RESULT': {
      mode = 'next';
      body = roundResultHTML(v, c);
      const last = v.roundNo >= v.totalRounds;
      const gift = S.rules.CONFIG.SANTA_GIFTS[v.roundNo] || 0;
      bar = isHost ? `<button class="primary" data-act="next" ${S.busy ? 'disabled' : ''}>${last ? '🏆 최종 결과 보기' : `다음 라운드로 (+15원${gift ? ` + 🎅${gift}원` : ''})`}</button>`
        : wait(last ? '방장이 최종 결과를 엽니다' : '방장이 다음 라운드를 열면 진행돼요');
      break;
    }
    case 'GAME_OVER': body = gameOverHTML(v);
      bar = `<button class="ghost" data-act="leave">나가기</button>` + (isHost ? `<button class="primary" data-act="endGame" data-quiet="1">대기실로 (다시 하기)</button>` : wait('방장이 다시 하기를 누르면 대기실로'));
      break;
  }
  const takeover = v.canTakeHost && !isHost ? `<div class="card warnbox">방장 연결이 끊겼습니다. <button class="sm teal" data-act="takeHost">방장 권한 가져오기</button></div>` : '';
  const hostTools = v.phase !== 'GAME_OVER' && isHost ? `<details class="card small"><summary>방장 메뉴</summary>
    <p><button class="sm" style="background:var(--lose);color:#fff" data-act="endGame">전체 게임 종료 → 대기실로</button>
    <span class="muted">설명용 플레이를 끝내고 처음부터 다시 할 때</span></p>
    <p>방장 넘기기: ${v.players.filter(p => !p.isMe).map(p => `<button class="sm ghost" data-act="giveHost" data-id="${p.id}">${esc(p.nickname)}</button>`).join(' ')}</p></details>` : '';
  let popup = (v.phase === 'VIDEO_SELECT' || v.phase === 'ROUND_RESULT') && c ? retryPopupHTML(v, c) : '';
  const rkey = `${v.code}:${v.gameNo}:${v.roundNo}:${v.phase}`;
  if ((v.phase === 'PRIMARY_SELECT' || v.phase === 'RETRY_SELECT') && c && preOpen() && !S.revealed[rkey]) {
    const retry = v.phase === 'RETRY_SELECT';
    popup += `<div class="reveal"><div class="lbl">${retry ? '취켓팅 준비!' : '공연 공개!'}</div>
      <img class="cardimg" src="${cardImg(c.id)}" alt="${esc(c.name)} 카드">
      <div class="prebig"><b class="cdv">${timerText()}</b></div>
      <button class="ghost" data-act="closeReveal" data-k="${rkey}">닫고 좌석표 미리 보기</button></div>`;
  }
  if (S.viewCard) popup += `<div class="modal" data-act="closeCard"><div class="sheet" data-stop="1"><div class="spread"><h2>공연 카드</h2><button class="sm ghost" data-act="closeCard">닫기</button></div>
    <img class="cardview" src="${cardImg(S.viewCard)}" alt=""></div></div>`;
  return `${v.phase === 'GAME_OVER' ? '' : topHTML(v)}${takeover}${body}${v.phase !== 'GAME_OVER' ? playersHTML(v, mode) : ''}${hostTools}
    <div class="actionbar"><div class="inner">${bar}</div></div>${popup}${statusModalHTML(v)}`;
}

function delta(n) { return n === 0 ? '<span class="muted">±0</span>' : `<span class="delta ${n > 0 ? 'plus' : 'minus'}">${n > 0 ? '+' : ''}${n}</span>`; }
function roundResultHTML(v, c) {
  const h = v.history.find(x => x.roundNo === v.roundNo); if (!h) return '';
  const rows = [...v.players].sort((a, b) => a.seatIndex - b.seatIndex).map(p => {
    const x = h.players[p.id];
    const t = x.ticket ? `${esc(x.ticket.seatId)}${x.ticket.stage === 'retry' ? '(취)' : ''}` : (x.video ? '영상' : '—');
    return `<tr><td>${p.isMe ? '<b>' : ''}${esc(p.nickname)}${p.isMe ? '</b>' : ''}</td><td>${t}</td><td>${x.moneyAfter} ${delta(x.moneyAfter - x.moneyBefore)}</td>
      <td>${x.scoreAfter} ${delta(x.scoreAfter - x.scoreBefore)}</td><td>${x.failStreak}</td></tr>`;
  }).join('');
  const nextFirst = v.players.find(p => p.priority === 1 % v.playerCount);
  return `<div class="card"><h2>R${v.roundNo} 결과 · No.${pad(c.id)} ${esc(c.name)}</h2>
    <table class="t"><tr><th>이름</th><th>티켓</th><th>돈</th><th>만족도</th><th>연패</th></tr>${rows}</table>
    ${v.round.retry.skipped ? `<p class="small muted">취켓팅: ${esc(v.round.retry.skipped)}</p>` : ''}
    ${v.roundNo < v.totalRounds ? `<p class="small">다음 라운드 선진입 1위: <b style="color:var(--pink)">${esc(nextFirst?.nickname)}</b> · 방장이 '다음 라운드로'를 누르면 전원 +15원${S.rules.CONFIG.SANTA_GIFTS[v.roundNo] ? ` <b>+ 🎅 산타의 선물 ${S.rules.CONFIG.SANTA_GIFTS[v.roundNo]}원</b>` : ''}</p>` : ''}</div>
    ${xmasSummaryHTML(v)}
    ${myBanner(v, v.round.primary, false)}
    <details class="card"><summary>이번 라운드 예매 내역 전체 보기</summary>${outcomeHTML(v, c, v.round.primary, false, '1차')}${outcomeHTML(v, c, v.round.retry.outcome, true, '취켓팅')}</details>`;
}

function gameOverHTML(v) {
  const rk = v.ranking;
  const winners = rk.filter(r => r.rank === 1);
  const tieByMoney = rk.length > 1 && rk[0].score === rk[1].score && rk[0].rank !== rk[1].rank;
  return `<div class="center finalhead" style="margin:16px 0"><div class="brand">🎄 피켓팅의 신 크리스마스 · FINAL</div>
    <div class="title rank1 namefont">${winners.map(w => esc(w.nickname)).join(' · ')}</div>
    <div class="muted">${winners.length > 1 ? '공동 우승!' : '우승!'} (${winners[0].score}점${tieByMoney ? ', 동점이라 잔액으로 결정' : ''})</div></div>
    <div class="card"><table class="t"><tr><th>순위</th><th>만족도</th><th>잔액</th><th>티켓</th><th>영상</th></tr>
    ${rk.map(r => `<tr><td>${r.rank}. ${esc(r.nickname)}</td><td><b>${r.score}</b></td><td>${r.money}</td><td>${r.tickets.length}</td><td>${r.stats.videos}</td></tr>`).join('')}</table>
    <p class="small muted">순위: 만족도 → 동점이면 남은 돈이 많은 사람 → 그것도 같으면 공동.</p></div>
    ${rk.map(r => `<details class="card"><summary><b>${esc(r.nickname)}</b>의 예매 성공 기록 (${r.tickets.length}장)</summary>
      <table class="t"><tr><th>라운드·공연</th><th>좌석</th><th>가격</th><th>점수</th></tr>
      ${r.tickets.map(t => `<tr><td>R${t.roundNo} ${esc(S.byId[t.concertId]?.name)}</td><td>${esc(t.seatId)}${t.stage === 'retry' ? '(취)' : ''}</td><td>${t.price}</td><td>${t.score}</td></tr>`).join('') || '<tr><td colspan="4">없음</td></tr>'}</table>
      <p class="small muted">아이템 ${r.stats.itemsUsed}개 사용${r.stats.colleagueRound ? ` · 직장동료 R${r.stats.colleagueRound}` : ''} · 영상 ${r.stats.videos}회 · 최장 연속 실패 ${r.stats.maxStreak}회<br>
      ⭐ 영구강화 ${r.upgraded ? `R${r.upgradedRound}` : '안 함'} · 🔄 체인지 ${r.stats.swaps}회 사용 / ${r.stats.swapped}회 당함 · 🎁 럭키박스 ${(r.stats.lucky || []).map(x => '+' + x.roll).join(', ') || '없음'}</p></details>`).join('')}
    <div class="card"><button class="sm ghost" data-act="copyLog">전체 기록 복사(플레이테스트 메모용)</button></div>`;
}

// ── 입력 처리 ─────────────────────────────────────────────────────────────
document.addEventListener('input', (e) => {
  if (e.target.id === 'concertNo') { S.concertDraft = e.target.value.replace(/\D/g, '').slice(0, 2); render(); }
  if (e.target.id === 'nick') writeLS('kxmas.nick' + (SLOT ? '.' + SLOT : ''), e.target.value);
  if (e.target.id === 'rename') S.renameDraft = e.target.value;
});
document.addEventListener('click', async (e) => {
  if (e.target.closest('[data-stop]') && !e.target.closest('[data-act]')) return;
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const a = b.dataset.act, v = S.view;
  switch (a) {
    case 'create': case 'join': {
      const nickname = document.getElementById('nick').value.trim();
      if (!nickname) return toast('닉네임을 입력해 주세요.');
      const payload = { nickname };
      if (a === 'create') payload.mode = b.dataset.mode || 'offline';
      if (a === 'join') { payload.code = document.getElementById('code').value.trim().toUpperCase(); if (payload.code.length !== 4) return toast('방 코드 4자리를 입력해 주세요.'); }
      S.session = null;
      const res = await emit(a, payload);
      if (!res.ok) return toast(res.error || '실패했습니다.');
      S.session = { code: res.code, token: res.token, playerId: res.playerId }; S.homeMsg = '';
      writeLS(LS_SESSION, S.session); writeLS(LS_BACKUP, null);
      if (urlRoom) history.replaceState(null, '', SLOT ? '/?p=' + SLOT : '/');
      if (S.lastMsg) applyState(S.lastMsg);
      return;
    }
    case 'leave':
      if (v && !['LOBBY', 'GAME_OVER'].includes(v.phase) && !window.confirm('게임 중에 나가면 이번 게임에 다시 들어올 수 없습니다.\n남은 선택은 자동으로 포기 처리되고, 다음 라운드부터 빠집니다. 나갈까요?')) return;
      if (v) S.lastCode = v.code;
      await emit('leaveRoom', {});
      S.session = null; S.view = null; writeLS(LS_SESSION, null); writeLS(LS_BACKUP, null);
      return render();
    case 'share': {
      const link = b.dataset.link;
      if (navigator.share) { try { await navigator.share({ title: '피켓팅의 신 크리스마스 에디션', text: `방 코드 ${v.code}`, url: link }); } catch {} return; }
      try { await navigator.clipboard.writeText(link); toast('링크를 복사했습니다. 단톡방에 붙여 넣으세요.', true); } catch { toast(link); }
      return;
    }
    case 'rename': {
      const name = (S.renameDraft ?? '').trim();
      if (!name) return toast('이름을 입력해 주세요.');
      const r = await act('setNickname', { nickname: name });
      if (r.ok) { S.renameDraft = null; writeLS('kxmas.nick', name); toast('이름을 바꿨습니다.', true); render(); }
      return;
    }
    case 'endGame':
      if (!b.dataset.quiet && !window.confirm('전체 게임을 종료하고 대기실로 돌아갈까요?\n모든 점수·돈·아이템이 처음 상태로 돌아갑니다.')) return;
      return act('endGame');
    case 'pause': return act('pause');
    case 'resume': return act('resume');
    case 'giveUp': {
      if (!window.confirm('이번 ' + (v.phase === 'RETRY_SELECT' ? '취켓팅' : '1차 예매') + '을 포기할까요? 되돌릴 수 없습니다.')) return;
      return act('submit', { stage: v.phase === 'RETRY_SELECT' ? 'retry' : 'primary', roundNo: v.roundNo, action: 'pass' });
    }
    case 'ready': return act('setReady', { ready: b.dataset.v === '1' });
    case 'kick': return act('removePlayer', { playerId: b.dataset.id });
    case 'timer': return act('setOptions', { timerSec: Number(b.dataset.v) });
    case 'mode': return act('setOptions', { mode: b.dataset.v });
    case 'big': return act('setOptions', { excludeBig: b.dataset.v === '1' });
    case 'revealConcert': return act('revealConcert', { roundNo: v.roundNo });
    case 'start': return act('startGame');
    case 'up': case 'down': {
      const order = v.players.map(p => p.id); const i = order.indexOf(b.dataset.id); const j = a === 'up' ? i - 1 : i + 1;
      [order[i], order[j]] = [order[j], order[i]];
      return act('setSeatOrder', { order });
    }
    case 'first': return act('setFirstPlayer', { playerId: b.dataset.id });
    case 'confirmSetup': return act('confirmSetup');
    case 'speed': return act('setSpeed', { value: Number(b.dataset.v) });
    case 'setConcert': { const r = await act('setConcert', { concertId: Number(S.concertDraft), roundNo: v.roundNo }); if (r.ok) { S.concertDraft = ''; render(); } return; }
    case 'seat': S.draft.seatId = b.dataset.id; return render();
    case 'item': S.draft.itemId = b.dataset.id || null; return render();
    case 'buy': return act('submit', { stage: v.phase === 'RETRY_SELECT' ? 'retry' : 'primary', roundNo: v.roundNo, action: 'apply', seatId: S.draft.seatId, itemId: S.draft.itemId });
    case 'retry': return act('retry', { roundNo: v.roundNo, join: b.dataset.v === '1' });
    case 'soloBuy': return act('soloBuy', { roundNo: v.roundNo, seatId: S.draft.seatId });
    case 'soloGiveUp': if (window.confirm('취켓팅을 포기할까요?')) return act('soloBuy', { roundNo: v.roundNo, giveUp: true }); return;
    case 'video': return act('video', { roundNo: v.roundNo, watch: b.dataset.w === '1' });
    case 'next': return act('readyNext', { roundNo: v.roundNo });
    case 'upgrade':
      if (!window.confirm(`⭐ 영구강화를 살까요? (${S.rules.CONFIG.UPGRADE_COST}원)\n지금부터 게임 끝까지 SPEED +1 (취켓팅 포함)\n대신 손 빠른 직장동료는 쓸 수 없습니다.`)) return;
      return act('buyUpgrade', { roundNo: v.roundNo });
    case 'swap':
      if (!window.confirm(`🔄 스피드 체인지를 쓸까요? (${S.rules.CONFIG.SWAP_COST}원)\n나와 SPEED가 다른 사람 중 한 명과 무작위로 SPEED를 통째로 바꿉니다.\n라운드당 선착순 1명만 쓸 수 있습니다.`)) return;
      return act('speedChange', { roundNo: v.roundNo });
    case 'openLucky': {
      if (!window.confirm(`🎁 럭키박스를 열까요? (${S.rules.ITEMS.lucky.cost}원)\nSPEED +0~+5가 랜덤으로 나오고, 이번 예매에는 럭키박스만 쓸 수 있습니다.`)) return;
      const stage = v.phase === 'RETRY_SELECT' ? 'retry' : 'primary';
      const r = await act('openLucky', { stage, roundNo: v.roundNo });
      if (r.ok && r.result && r.result.roll != null) { S.draft.itemId = 'lucky'; Xmas.lucky(r.result.roll); render(); }
      return;
    }
    case 'dismiss': S.dismissed[b.dataset.k] = 1; writeLS('kxmas.dismissed', S.dismissed); return render();
    case 'status': S.showStatus = true; return render();
    case 'closeReveal': S.revealed[b.dataset.k] = 1; clearTimeout(S.revealTimer); S.revealTimer = null; return render();
    case 'viewCard': S.viewCard = Number(b.dataset.id); return render();
    case 'closeCard': S.viewCard = null; return render();
    case 'closeStatus': S.showStatus = false; return render();
    case 'takeHost': return act('takeHost');
    case 'giveHost': return act('giveHost', { playerId: b.dataset.id });
    case 'copyLog': {
      const lines = v.history.map(h => `R${h.roundNo} No.${pad(h.concertId)} ` + Object.entries(h.players).map(([id, x]) =>
        `${nick(v, id)}:${x.ticket ? x.ticket.seatId + (x.ticket.stage === 'retry' ? '(취)' : '') : (x.video ? '영상' : '-')}/${x.scoreAfter}점/${x.moneyAfter}원`).join(' '));
      try { await navigator.clipboard.writeText(lines.join('\n')); toast('기록을 복사했습니다.', true); } catch { toast('복사할 수 없는 브라우저입니다.'); }
    }
  }
});

loadData().then(render).catch(() => { $app.innerHTML = '<div class="card warnbox">데이터를 불러오지 못했습니다. 새로고침해 주세요.</div>'; });
