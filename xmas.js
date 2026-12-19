'use strict';
/* 피켓팅의 신 크리스마스 에디션 — 눈 내리는 배경, 알림 팝업(스피드 체인지·산타의 선물), 럭키박스 개봉 연출
   모두 #app 바깥(body)에 붙여서 화면이 다시 그려져도 끊기지 않습니다. */
window.Xmas = (() => {
  const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ── 눈 내리기: 화면 맨 뒤(카드·글씨 아래)에서만 내림 ──
  const cv = document.createElement('canvas');
  cv.id = 'snow'; cv.setAttribute('aria-hidden', 'true');
  document.body.prepend(cv);
  const ctx = cv.getContext('2d');
  let W = 0, H = 0, flakes = [], last = 0, running = true;
  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    W = innerWidth; H = innerHeight;
    cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.round(Math.min(90, Math.max(40, W * H / 9000)));
    flakes = Array.from({ length: n }, () => newFlake(true));
  }
  function newFlake(anywhere) {
    const r = 1.2 + Math.random() * 3.2;
    return { x: Math.random() * W, y: anywhere ? Math.random() * H : -10, r, vy: 18 + r * 9 + Math.random() * 10,
             sway: 10 + Math.random() * 24, ph: Math.random() * 6.28, sp: .4 + Math.random() * .8, a: .55 + Math.random() * .4 };
  }
  function draw(t) {
    if (!running) return;
    const dt = Math.min(.05, (t - last) / 1000 || 0); last = t;
    ctx.clearRect(0, 0, W, H);
    for (const f of flakes) {
      f.y += f.vy * dt; f.ph += f.sp * dt;
      const x = f.x + Math.sin(f.ph) * f.sway;
      if (f.y > H + 8) Object.assign(f, newFlake(false));
      ctx.beginPath(); ctx.arc(x, f.y, f.r, 0, 6.283);
      ctx.fillStyle = `rgba(255,255,255,${f.a})`; ctx.fill();
      ctx.lineWidth = .6; ctx.strokeStyle = 'rgba(120,150,180,.28)'; ctx.stroke();
    }
    requestAnimationFrame(draw);
  }
  resize(); addEventListener('resize', resize);
  if (reduce) { running = false; draw(0); }      // 움직임 줄이기 설정이면 멈춘 눈만
  else requestAnimationFrame(draw);
  document.addEventListener('visibilitychange', () => {
    if (reduce) return;
    running = document.visibilityState === 'visible';
    if (running) { last = performance.now(); requestAnimationFrame(draw); }
  });

  // ── 알림 팝업: 한 번에 하나씩, 2.5초 뒤 자동으로 닫힘, ✕ 또는 아무 데나 눌러 닫기 ──
  const SEEN_KEY = 'kconti.xmas.seen';
  let seen = {}; try { seen = JSON.parse(sessionStorage.getItem(SEEN_KEY)) || {}; } catch {}
  const queue = []; let showing = null, timer = null;
  function notify({ key, icon = '🎄', title, html = '', tone = 'red', ms = 2600 }) {
    if (key) { if (seen[key]) return; seen[key] = 1; try { sessionStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch {} }
    queue.push({ icon, title, html, tone, ms });
    if (!showing) next();
  }
  function next() {
    const it = queue.shift(); if (!it) { showing = null; return; }
    const el = document.createElement('div');
    el.className = `xpop ${it.tone}`; el.setAttribute('role', 'alertdialog');
    el.innerHTML = `<div class="xpop-card"><button class="xpop-x" aria-label="닫기">✕</button>
      <div class="xpop-icon">${it.icon}</div><div class="xpop-title">${it.title}</div><div class="xpop-body">${it.html}</div>
      <div class="xpop-bar"><i style="animation-duration:${it.ms}ms"></i></div></div>`;
    document.body.appendChild(el);
    showing = el;
    const close = () => {
      if (el.dataset.closed) return; el.dataset.closed = '1'; clearTimeout(timer);
      el.classList.add('out'); setTimeout(() => { el.remove(); showing = null; next(); }, 220);
    };
    el.addEventListener('click', close);
    timer = setTimeout(close, it.ms);
  }

  // ── 럭키박스 개봉: 상자가 흔들리다 뚜껑이 열리고 +N이 뿅! ──
  function lucky(roll) {
    const el = document.createElement('div');
    el.className = 'lucky' + (roll >= 4 ? ' big' : roll === 0 ? ' zero' : '');
    const msg = roll === 0 ? '꽝… 그래도 메리 크리스마스!' : roll >= 5 ? '대박! 최고 숫자!' : roll >= 3 ? '좋아요! 쾌속 질주!' : '조금 빨라졌어요';
    el.innerHTML = `<div class="lk-stage">
        <div class="lk-rays"></div>
        <div class="lk-box"><div class="lk-lid"><i></i></div><div class="lk-body"><i></i></div></div>
        <div class="lk-num">+${roll}</div>
        <div class="lk-spark">${'<b></b>'.repeat(14)}</div>
      </div>
      <div class="lk-title">럭키박스 오픈!</div><div class="lk-msg">SPEED +${roll} · ${msg}</div>
      <div class="lk-tip">이번 예매에는 럭키박스만 쓸 수 있어요 · 눌러서 닫기</div>`;
    document.body.appendChild(el);
    el.querySelectorAll('.lk-spark b').forEach((b, i) => { b.style.setProperty('--a', (i * 360 / 14) + 'deg'); b.style.setProperty('--d', (70 + (i % 3) * 26) + 'px'); });
    const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 250); };
    el.addEventListener('click', close);
    setTimeout(close, reduce ? 1800 : 3200);
  }

  return { notify, lucky };
})();
