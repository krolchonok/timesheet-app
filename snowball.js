// ── Снежки: бросаем коллеге, прилетают при следующем открытии расписания ──
// Первый снежок летит «в экран» и ненадолго накрывает его, остальные — по краям.
// Показ идёт не дольше 5 минут с открытия страницы, ставится на паузу, пока человек
// печатает, открыт диалог или вкладка скрыта, и никогда не перехватывает клики.
(function () {
  const OFF_KEY = 'timesheet-snowball-off';
  const MUTE_KEY = 'timesheet-snowball-mute';
  const MAX_SHOW_MS = 5 * 60 * 1000;
  const TYPING_PAUSE_MS = 2500;
  const CONFIRM_FROM = 6;
  const SNOOZE_MS = 10 * 60 * 1000;
  const LOCK_MS = 30 * 1000;

  const els = {
    open: document.getElementById('btn-snowball'),
    dialog: document.getElementById('snowball-dialog'),
    form: document.getElementById('snowball-form'),
    from: document.getElementById('snowball-from'),
    to: document.getElementById('snowball-to'),
    anon: document.getElementById('snowball-anon'),
    error: document.getElementById('snowball-error'),
    status: document.getElementById('snowball-status'),
    throw1: document.getElementById('snowball-throw'),
    close: document.getElementById('snowball-close'),
    prefReceive: document.getElementById('snowball-pref-receive'),
    prefSound: document.getElementById('snowball-pref-sound'),
    incoming: document.getElementById('snowball-incoming-dialog'),
    incomingText: document.getElementById('snowball-incoming-text'),
    incomingLater: document.getElementById('snowball-incoming-later'),
    incomingShow: document.getElementById('snowball-incoming-show'),
  };
  if (!els.dialog || !els.open) return;

  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  function getFlag(key) {
    try { return localStorage.getItem(key) === '1'; } catch (_) { return false; }
  }
  function setFlag(key, on) {
    try {
      if (on) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
    } catch (_) {}
  }
  const rand = (min, max) => min + Math.random() * (max - min);
  const sleep = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
  const me = () => document.getElementById('person-select')?.value.trim() || '';

  // ───────────── Звук (синтез через Web Audio, файлов не нужно) ─────────────
  let audio = null;
  let noiseBuf = null;

  function ensureAudio() {
    if (audio) return audio;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      audio = new Ctx();
      const len = Math.floor(audio.sampleRate * 0.8);
      noiseBuf = audio.createBuffer(1, len, audio.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i += 1) data[i] = Math.random() * 2 - 1;
    } catch (_) {
      audio = null;
    }
    return audio;
  }

  // Браузер разрешает звук только после действия пользователя: первый жест «будит» контекст.
  function unlockAudio() {
    const ctx = ensureAudio();
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
  }
  ['pointerdown', 'keydown', 'touchstart'].forEach((type) => {
    window.addEventListener(type, unlockAudio, { once: true, passive: true });
  });

  // Звук играем только если контекст уже «проснулся»: иначе он прозвучал бы с опозданием.
  function soundReady() {
    if (getFlag(MUTE_KEY)) return null;
    const ctx = ensureAudio();
    if (!ctx || ctx.state !== 'running') return null;
    return ctx;
  }

  function noiseSource(ctx, duration) {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    src.start(ctx.currentTime);
    src.stop(ctx.currentTime + duration + 0.05);
    return src;
  }

  // «Вжух»: шум через полосовой фильтр, частота скользит вверх.
  function playWhoosh(volume = 0.16, duration = 0.5) {
    const ctx = soundReady();
    if (!ctx) return;
    const t = ctx.currentTime;
    const src = noiseSource(ctx, duration);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.2;
    filter.frequency.setValueAtTime(350, t);
    filter.frequency.exponentialRampToValueAtTime(2600, t + duration * 0.9);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(volume, t + duration * 0.8);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    src.connect(filter).connect(gain).connect(ctx.destination);
  }

  // «Шлёп»: глухой удар + мокрый шорох. big — для снежка в весь экран.
  function playSplat(big) {
    const ctx = soundReady();
    if (!ctx) return;
    const t = ctx.currentTime;
    const dur = big ? 0.45 : 0.22;
    const vol = big ? 0.32 : 0.12;

    const src = noiseSource(ctx, dur);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(big ? 1800 : 2400, t);
    lp.frequency.exponentialRampToValueAtTime(260, t + dur);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(vol, t);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(lp).connect(ng).connect(ctx.destination);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(big ? 150 : 210, t);
    osc.frequency.exponentialRampToValueAtTime(big ? 45 : 90, t + dur);
    const og = ctx.createGain();
    og.gain.setValueAtTime(vol * 1.4, t);
    og.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(og).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }

  // ───────────── Визуальные эффекты ─────────────
  let layer = null;
  function getLayer() {
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'snowfx';
      layer.setAttribute('aria-hidden', 'true');
      document.body.appendChild(layer);
    }
    return layer;
  }

  function labelText(item) {
    return item.from_fio ? item.from_fio : '';
  }

  function makeBlob(size) {
    const blob = document.createElement('i');
    blob.className = 'snowfx__blob';
    blob.style.width = `${size}px`;
    blob.style.height = `${size * rand(0.8, 1.1)}px`;
    return blob;
  }

  // Первый снежок: летит прямо в экран, шлёпается, накрывает его и тает.
  function flyBig(item) {
    return new Promise((resolve) => {
      const root = getLayer();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const size = 160;

      const ball = document.createElement('div');
      ball.className = 'snowfx__ball snowfx__ball--big';
      ball.style.width = `${size}px`;
      ball.style.height = `${size}px`;
      ball.style.left = `${vw / 2 - size / 2}px`;
      ball.style.top = `${vh / 2 - size / 2}px`;
      ball.style.opacity = '0';
      root.appendChild(ball);

      const fromX = rand(-0.35, 0.35) * vw;
      const fromY = vh * 0.45;
      const cover = (Math.hypot(vw, vh) * 1.15) / size;
      playWhoosh(0.2, 0.85);

      const flight = ball.animate([
        { opacity: 1, transform: `translate(${fromX}px, ${fromY}px) scale(0.06) rotate(0deg)` },
        { opacity: 1, transform: `translate(${fromX * 0.3}px, ${fromY * 0.1}px) scale(0.7) rotate(240deg)`, offset: 0.7 },
        { opacity: 1, transform: `translate(0px, 0px) scale(${cover}) rotate(420deg)` },
      ], { duration: 900, easing: 'cubic-bezier(0.5, 0, 0.9, 0.6)', fill: 'forwards' });

      flight.onfinish = () => {
        playSplat(true);
        ball.remove();

        const splat = document.createElement('div');
        splat.className = 'snowfx__splat';
        const blobs = document.createElement('div');
        blobs.className = 'snowfx__splat-blobs';
        for (let i = 0; i < 22; i += 1) {
          const size2 = rand(0.22, 0.5) * Math.max(vw, vh);
          const blob = makeBlob(size2);
          blob.style.left = `${rand(-8, 100) / 100 * vw - size2 / 2}px`;
          blob.style.top = `${rand(-8, 100) / 100 * vh - size2 / 2}px`;
          blobs.appendChild(blob);
          blob.animate(
            [{ transform: 'scale(0.2)', opacity: 0.4 }, { transform: 'scale(1)', opacity: 1 }],
            { duration: 140 + i * 6, easing: 'ease-out', fill: 'backwards' },
          );
        }
        splat.appendChild(blobs);

        const card = document.createElement('div');
        card.className = 'snowfx__card';
        const who = labelText(item);
        card.innerHTML = '<span class="snowfx__card-icon">❄</span>';
        const text = document.createElement('span');
        text.className = 'snowfx__card-text';
        text.textContent = who ? `${who} кинул(а) в вас снежок!` : 'В вас прилетел снежок!';
        card.appendChild(text);
        splat.appendChild(card);
        root.appendChild(splat);

        const total = 3400;
        blobs.animate([
          { transform: 'translateY(0)' },
          { transform: 'translateY(7vh)' },
        ], { duration: total, easing: 'ease-in', fill: 'forwards' });
        card.animate([
          { opacity: 0, transform: 'scale(0.7)' },
          { opacity: 1, transform: 'scale(1)', offset: 0.1 },
          { opacity: 1, transform: 'scale(1)', offset: 0.5 },
          { opacity: 0, transform: 'scale(1.04)' },
        ], { duration: total, fill: 'forwards' });
        const fade = splat.animate([
          { opacity: 1 },
          { opacity: 1, offset: 0.4 },
          { opacity: 0 },
        ], { duration: total, easing: 'ease-in', fill: 'forwards' });
        fade.onfinish = () => {
          splat.remove();
          resolve();
        };
      };
    });
  }

  // Остальные снежки: прилетают к краю экрана, оставляют след и подпись, тают.
  function flyEdge(item) {
    const root = getLayer();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const side = ['left', 'right', 'left', 'right', 'top', 'bottom'][Math.floor(Math.random() * 6)];
    const size = rand(30, 46);

    let tx;
    let ty;
    let sx;
    let sy;
    if (side === 'left') { tx = rand(0.02, 0.1) * vw; ty = rand(0.18, 0.85) * vh; sx = -size * 2; sy = ty + rand(-0.15, 0.15) * vh; }
    else if (side === 'right') { tx = rand(0.9, 0.98) * vw; ty = rand(0.18, 0.85) * vh; sx = vw + size * 2; sy = ty + rand(-0.15, 0.15) * vh; }
    else if (side === 'top') { tx = rand(0.15, 0.85) * vw; ty = rand(0.02, 0.07) * vh; sx = tx + rand(-0.15, 0.15) * vw; sy = -size * 2; }
    else { tx = rand(0.15, 0.85) * vw; ty = rand(0.92, 0.97) * vh; sx = tx + rand(-0.15, 0.15) * vw; sy = vh + size * 2; }

    const ball = document.createElement('div');
    ball.className = 'snowfx__ball';
    ball.style.width = `${size}px`;
    ball.style.height = `${size}px`;
    ball.style.left = `${-size / 2}px`;
    ball.style.top = `${-size / 2}px`;
    ball.style.opacity = '0';
    root.appendChild(ball);

    playWhoosh(0.07, 0.4);
    const flight = ball.animate([
      { opacity: 1, transform: `translate(${sx}px, ${sy}px) rotate(0deg)` },
      { opacity: 1, transform: `translate(${tx}px, ${ty}px) rotate(${rand(180, 420)}deg)` },
    ], { duration: rand(550, 800), easing: 'cubic-bezier(0.2, 0.6, 0.4, 1)', fill: 'forwards' });

    flight.onfinish = () => {
      ball.remove();
      playSplat(false);

      const mark = document.createElement('div');
      mark.className = 'snowfx__mark';
      mark.style.left = `${tx}px`;
      mark.style.top = `${ty}px`;
      const blob = makeBlob(size * rand(2.0, 2.8));
      blob.style.left = '0';
      blob.style.top = '0';
      blob.style.transform = 'translate(-50%, -50%)';
      mark.appendChild(blob);

      const who = labelText(item);
      if (who) {
        const tag = document.createElement('span');
        tag.className = 'snowfx__tag';
        tag.textContent = `❄ ${who}`;
        if (tx > vw * 0.55) tag.classList.add('snowfx__tag--left');
        mark.appendChild(tag);
      }
      root.appendChild(mark);

      mark.animate([
        { opacity: 0, transform: 'scale(0.4)' },
        { opacity: 0.95, transform: 'scale(1)', offset: 0.1 },
        { opacity: 0.9, transform: 'scale(1)', offset: 0.55 },
        { opacity: 0, transform: 'translateY(26px) scale(1.05)' },
      ], { duration: 2800, easing: 'ease-out', fill: 'forwards' }).onfinish = () => mark.remove();
    };
  }

  // ───────────── Расписание показа ─────────────
  let lastKeyAt = 0;
  window.addEventListener('keydown', () => { lastKeyAt = Date.now(); }, true);

  function blocked() {
    return document.hidden
      || !!document.querySelector('dialog[open]')
      || Date.now() - lastKeyAt < TYPING_PAUSE_MS;
  }

  let cancelled = false;
  let deadline = 0;

  // Ждём, пока можно показывать; false — время вышло или пользователь отключил показ.
  async function waitClear() {
    while (!cancelled && Date.now() < deadline) {
      if (!blocked()) return true;
      await sleep(800);
    }
    return false;
  }

  function showToast(total, shown) {
    const toast = document.createElement('div');
    toast.className = 'snowfx-toast';
    const text = document.createElement('span');
    const extra = total > shown ? ` (сейчас ${shown}, остальные позже)` : '';
    text.textContent = `❄ Вам кинули снежков: ${total}${extra}`;
    const off = document.createElement('button');
    off.type = 'button';
    off.className = 'snowfx-toast__off';
    off.textContent = 'Не надо';
    off.addEventListener('click', () => {
      cancelled = true;
      setFlag(OFF_KEY, true);
      toast.remove();
    });
    const hint = document.createElement('small');
    hint.textContent = 'Кинуть снежок в ответ можно кнопкой «❄ Снежок» вверху';
    const body = document.createElement('div');
    body.className = 'snowfx-toast__body';
    body.append(text, hint);
    toast.append(body, off);
    document.body.appendChild(toast);
    window.setTimeout(() => toast.remove(), 12000);
    return toast;
  }

  async function play(data) {
    const items = data.items || [];
    if (!items.length) return;
    deadline = Date.now() + MAX_SHOW_MS;
    showToast(data.total || items.length, items.length);

    // без анимации: только уведомление со списком отправителей
    if (reduceMotion) return;

    await sleep(1500);
    if (!(await waitClear())) return;
    await flyBig(items[0]);

    const rest = items.slice(1);
    // средний интервал подбираем так, чтобы все влезли в пятиминутное окно
    const room = Math.max(deadline - Date.now() - 6000, 0);
    const mean = Math.min(4500, rest.length ? room / rest.length : 4500);
    for (const item of rest) {
      await sleep(mean * rand(0.5, 1.4));
      if (!(await waitClear())) return;
      flyEdge(item);
    }
  }

  function confirmIncoming(total) {
    return new Promise((resolve) => {
      els.incomingText.textContent = `Вам пришло ${countRu(total, ['снежок', 'снежка', 'снежков'])}. Показать их сейчас? Если не хотите отвлекаться, нажмите «Не сейчас» — снежки останутся до следующего открытия расписания.`;
      const finish = () => resolve(els.incoming.returnValue === 'show');
      els.incoming.addEventListener('close', finish, { once: true });
      els.incoming.returnValue = 'later';
      els.incoming.showModal();
    });
  }
  // Шуточная VIP-кнопка: по всему экрану понемногу отъезжает от курсора.
  // Бегунок — popover внутри диалога: он в top layer над модальным окном,
  // не инертен и позиционируется от окна браузера, а не от диалога.
  (() => {
    const home = document.getElementById('snowball-vip-btn');
    const runner = document.getElementById('snowball-vip-runner');
    const note = document.getElementById('snowball-vip-note');
    if (!home || !note || !els.incoming) return;
    const canRun = !!runner && typeof runner.showPopover === 'function';
    if (runner && !canRun) runner.remove();

    const RADIUS = 70; // ближе этого кнопка отъезжает
    const GAP = 10; // отступ от краёв окна
    let running = false;
    let x = 0;
    let y = 0;
    let w = 0;
    let h = 0;
    let caught = 0;

    function clampX(v) { return Math.min(Math.max(v, GAP), Math.max(GAP, window.innerWidth - w - GAP)); }
    function clampY(v) { return Math.min(Math.max(v, GAP), Math.max(GAP, window.innerHeight - h - GAP)); }
    function distAt(px, py, bx, by) {
      const dx = Math.max(bx - px, 0, px - (bx + w));
      const dy = Math.max(by - py, 0, py - (by + h));
      return Math.hypot(dx, dy);
    }
    function moveTo(nx, ny, jump) {
      x = clampX(nx);
      y = clampY(ny);
      runner.classList.toggle('snow-vip__runner--jump', !!jump);
      runner.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    }

    function start() {
      if (running) return;
      const r = home.getBoundingClientRect();
      runner.style.transition = 'none';
      runner.showPopover();
      const rr = runner.getBoundingClientRect();
      w = rr.width;
      h = rr.height;
      moveTo(r.left, r.top);
      void runner.offsetWidth; // зафиксировать стартовую точку без анимации
      runner.style.transition = '';
      home.classList.add('snow-vip__btn--away');
      running = true;
    }
    function stop() {
      if (!running) return;
      running = false;
      if (runner.matches(':popover-open')) runner.hidePopover();
      runner.style.transform = '';
      home.classList.remove('snow-vip__btn--away');
    }

    // Перескок в дальнюю часть экрана, если зажали в углу.
    function jumpAway(px, py) {
      let best = [x, y];
      let bestD = -1;
      for (let i = 0; i < 20; i++) {
        const nx = clampX(GAP + Math.random() * (window.innerWidth - w - 2 * GAP));
        const ny = clampY(GAP + Math.random() * (window.innerHeight - h - 2 * GAP));
        const d = distAt(px, py, nx, ny);
        if (d > bestD) { bestD = d; best = [nx, ny]; }
      }
      moveTo(best[0], best[1], true);
    }

    function flee(px, py) {
      if (distAt(px, py, x, y) >= RADIUS) return;
      let vx = x + w / 2 - px;
      let vy = y + h / 2 - py;
      const len = Math.hypot(vx, vy) || 1;
      vx /= len;
      vy /= len;
      const step = RADIUS - distAt(px, py, x, y) + 8;
      // Пробуем прямо от курсора и под углом — так кнопка скользит вдоль стен.
      let best = null;
      let bestD = -1;
      for (const deg of [0, 30, -30, 60, -60, 90, -90, 120, -120]) {
        const a = (deg * Math.PI) / 180;
        const dx = vx * Math.cos(a) - vy * Math.sin(a);
        const dy = vx * Math.sin(a) + vy * Math.cos(a);
        const nx = clampX(x + dx * step);
        const ny = clampY(y + dy * step);
        const d = distAt(px, py, nx, ny);
        if (d >= RADIUS) { best = [nx, ny]; bestD = d; break; }
        if (d > bestD) { bestD = d; best = [nx, ny]; }
      }
      if (bestD < RADIUS * 0.5) jumpAway(px, py);
      else moveTo(best[0], best[1]);
    }

    function onPointer(event) {
      if (!canRun || !els.incoming.open || event.pointerType === 'touch') return;
      if (!running) {
        const r = home.getBoundingClientRect();
        w = r.width;
        h = r.height;
        if (distAt(event.clientX, event.clientY, r.left, r.top) >= RADIUS) return;
        start();
      }
      flee(event.clientX, event.clientY);
    }
    document.addEventListener('pointermove', onPointer, { passive: true });

    // На телефоне наведения нет: от касания кнопка перескакивает.
    function onTouch(event) {
      if (!canRun) return;
      event.preventDefault();
      const t = event.touches[0];
      start();
      jumpAway(t.clientX, t.clientY);
    }
    home.addEventListener('touchstart', onTouch, { passive: false });
    runner?.addEventListener('touchstart', onTouch, { passive: false });

    // Если всё же поймали (клавиатура, резкий рывок мышью) — раскрываем шутку.
    function onCatch() {
      caught += 1;
      note.hidden = false;
      note.textContent = caught > 1
        ? 'Кидайте на крипту, обойдём налоги вместе 🤝'
        : 'Поймали! Кидайте на крипту, обойдём налоги вместе 😎';
    }
    home.addEventListener('click', onCatch);
    runner?.addEventListener('click', onCatch);

    window.addEventListener('resize', () => { if (running) moveTo(x, y); });
    els.incoming.addEventListener('close', () => {
      stop();
      note.hidden = true;
      caught = 0;
    });
  })();
  els.incomingLater.addEventListener('click', () => els.incoming.close('later'));
  els.incomingShow.addEventListener('click', () => els.incoming.close('show'));

  // Одна вкладка на сотрудника получает право спросить и показать снежки.
  // Web Locks атомарны; для браузеров без них — обновляемая метка в localStorage.
  async function withDeliveryLock(fio, callback) {
    const key = `timesheet-snowball-delivery:${fio}`;
    if (navigator.locks?.request) {
      return navigator.locks.request(key, { ifAvailable: true }, (lock) => lock ? callback() : undefined);
    }
    const token = `${Date.now()}:${Math.random()}`;
    try {
      const previous = JSON.parse(localStorage.getItem(key) || 'null');
      if (previous && previous.until > Date.now()) return;
      localStorage.setItem(key, JSON.stringify({ token, until: Date.now() + LOCK_MS }));
      if (JSON.parse(localStorage.getItem(key) || 'null')?.token !== token) return;
    } catch (_) {
      // localStorage может быть запрещён; сервер всё равно выдаёт каждый снежок лишь однажды.
      return callback();
    }
    const renew = window.setInterval(() => {
      try {
        if (JSON.parse(localStorage.getItem(key) || 'null')?.token === token) {
          localStorage.setItem(key, JSON.stringify({ token, until: Date.now() + LOCK_MS }));
        }
      } catch (_) {}
    }, LOCK_MS / 3);
    try { return await callback(); } finally {
      window.clearInterval(renew);
      try {
        if (JSON.parse(localStorage.getItem(key) || 'null')?.token === token) localStorage.removeItem(key);
      } catch (_) {}
    }
  }

  function snoozeKey(fio) { return `timesheet-snowball-snooze:${fio}`; }
  function snoozed(fio) {
    try { return Number(localStorage.getItem(snoozeKey(fio))) > Date.now(); }
    catch (_) { return false; }
  }
  function snooze(fio) {
    try { localStorage.setItem(snoozeKey(fio), String(Date.now() + SNOOZE_MS)); }
    catch (_) {}
  }

  async function deliver() {
    if (getFlag(OFF_KEY)) return;
    // имя сотрудника подставляется после загрузки списка людей
    let fio = '';
    for (let i = 0; i < 40 && !fio; i += 1) {
      fio = me();
      if (!fio) await sleep(250);
    }
    if (!fio) return;
    try {
      await withDeliveryLock(fio, async () => {
        if (getFlag(OFF_KEY) || snoozed(fio) || me() !== fio) return;
        const pending = await api(`/api/snowballs/pending?fio=${encodeURIComponent(fio)}`);
        if (!pending.total) return;
        if (pending.total >= CONFIRM_FROM) {
          // Не перекрываем другие окна; отказ ничего не списывает на сервере.
          while (document.querySelector('dialog[open]') || document.getElementById('holiday-intro')) await sleep(500);
          if (getFlag(OFF_KEY) || snoozed(fio) || me() !== fio) return;
          if (!(await confirmIncoming(pending.total))) {
            snooze(fio); // остальные открытые вкладки не повторяют вопрос
            return;
          }
        }
        if (getFlag(OFF_KEY) || me() !== fio) return;
        const data = await api('/api/snowballs/claim', {
          method: 'POST',
          body: JSON.stringify({ fio }),
        });
        await play(data);
      });
    } catch (_) {
      // снежки — не критичная функция: тихо молчим
    }
  }

  // ───────────── Диалог «Кинуть снежок» ─────────────
  function fillSelect(select, placeholder, selected, exclude) {
    select.replaceChildren();
    const first = document.createElement('option');
    first.value = '';
    first.textContent = placeholder;
    select.appendChild(first);
    (typeof people !== 'undefined' ? people : [])
      .filter((person) => person.name !== exclude)
      .forEach((person) => {
        const option = document.createElement('option');
        option.value = person.name;
        option.textContent = person.name;
        select.appendChild(option);
      });
    select.value = selected && [...select.options].some((o) => o.value === selected) ? selected : '';
  }

  function showError(text) {
    els.error.textContent = text || '';
    els.error.classList.toggle('hidden', !text);
  }

  function openDialog() {
    showError('');
    els.status.textContent = '';
    fillSelect(els.from, '— Выберите себя —', me(), '');
    fillSelect(els.to, '— Выберите коллегу —', '', els.from.value);
    els.anon.checked = false;
    els.prefReceive.checked = !getFlag(OFF_KEY);
    els.prefSound.checked = !getFlag(MUTE_KEY);
    els.throw1.disabled = false;
    els.dialog.showModal();
  }

  async function throwBall() {
    showError('');
    els.status.textContent = '';
    if (!els.from.value) return showError('Сначала выберите себя');
    if (!els.to.value) return showError('Выберите, в кого кидать');
    unlockAudio();
    els.throw1.disabled = true;
    try {
      await api('/api/snowballs', {
        method: 'POST',
        body: JSON.stringify({
          from_fio: els.from.value,
          to_fio: els.to.value,
          anonymous: els.anon.checked,
        }),
      });
      els.status.textContent = `Снежок для «${els.to.value}» заложен ❄ Прилетит при следующем открытии расписания`;
      playWhoosh(0.14, 0.45);
    } catch (error) {
      showError(error.message);
    } finally {
      els.throw1.disabled = false;
    }
  }

  els.open.addEventListener('click', openDialog);
  els.close.addEventListener('click', () => els.dialog.close());
  els.form.addEventListener('submit', (event) => {
    event.preventDefault();
    throwBall();
  });
  els.from.addEventListener('change', () => fillSelect(els.to, '— Выберите коллегу —', els.to.value, els.from.value));
  els.prefReceive.addEventListener('change', () => setFlag(OFF_KEY, !els.prefReceive.checked));
  els.prefSound.addEventListener('change', () => {
    setFlag(MUTE_KEY, !els.prefSound.checked);
    if (els.prefSound.checked) {
      unlockAudio();
      playSplat(false);
    }
  });
  els.dialog.addEventListener('click', (e) => {
    if (e.target === els.dialog) els.dialog.close();
  });

  // ───────────── Подсказка: «здесь можно кинуть снежок» ─────────────
  // Один раз на устройство, мягкая: пузырь под кнопкой без затемнения экрана.
  const HINT_KEY = 'timesheet-snowball-hint-v1';
  let hintEl = null;
  let hintObserver = null;

  function placeHint() {
    if (!hintEl) return;
    const rect = els.open.getBoundingClientRect();
    const vw = window.innerWidth;
    const width = Math.min(260, vw - 24);
    const center = rect.left + rect.width / 2;
    const left = Math.min(Math.max(center - width / 2, 12), vw - width - 12);
    hintEl.style.width = `${width}px`;
    hintEl.style.left = `${left}px`;
    hintEl.style.top = `${rect.bottom + 14}px`;
    hintEl.style.setProperty('--arrow-x', `${center - left}px`);
  }

  function hideHint(remember) {
    if (remember) setFlag(HINT_KEY, true);
    els.open.classList.remove('snow-btn--hint');
    window.removeEventListener('resize', placeHint);
    window.removeEventListener('scroll', placeHint, true);
    hintObserver?.disconnect();
    hintObserver = null;
    hintEl?.remove();
    hintEl = null;
  }

  async function showHint() {
    if (getFlag(HINT_KEY)) return;
    // не перебиваем приветствие (оно появляется с задержкой), тур и диалоги
    const introPending = () => (typeof window.holidayIntroPending === 'function'
      ? window.holidayIntroPending()
      : Boolean(document.getElementById('holiday-intro')));
    const thanksPending = () => typeof window.thanksHintPending === 'function' && window.thanksHintPending();
    while (introPending() || thanksPending() || document.querySelector('.thanks-tour, .tour-overlay, dialog[open], #holiday-settings')) {
      await sleep(1000);
    }
    if (document.hidden || getFlag(HINT_KEY) || !els.open.offsetParent) return;

    hintEl = document.createElement('div');
    hintEl.className = 'snow-hint';
    hintEl.setAttribute('role', 'note');
    hintEl.innerHTML = '<p class="snow-hint__title">❄ Можно кинуть снежок!</p>'
      + '<p class="snow-hint__text">Выберите коллегу — снежок прилетит ему на экран, когда он откроет расписание.</p>'
      + '<button type="button" class="btn btn--primary btn--small snow-hint__ok">Понятно</button>';
    document.body.appendChild(hintEl);
    els.open.classList.add('snow-btn--hint');
    placeHint();
    window.addEventListener('resize', placeHint);
    // шапка может достраиваться и сдвигаться — держим подсказку под кнопкой
    window.addEventListener('scroll', placeHint, { capture: true, passive: true });
    if ('ResizeObserver' in window) {
      hintObserver = new ResizeObserver(() => placeHint());
      hintObserver.observe(document.body);
      // кнопка двигается, когда меняются соседи (подпись недели, индикатор часов)
      const chrome = els.open.closest('header, .v2-chrome') || els.open.parentElement;
      if (chrome) [chrome, ...chrome.querySelectorAll('*')].forEach((el) => hintObserver.observe(el));
    }
    hintEl.querySelector('.snow-hint__ok').addEventListener('click', () => hideHint(true));
    els.open.addEventListener('click', () => hideHint(true), { once: true });
  }

  deliver();
  showHint();
})();
