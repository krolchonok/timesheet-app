// Локальная история изменений: хранится только в этом браузере (localStorage).
// Перехватывает api() для /api/tasks*, запоминает состояние «до» и позволяет
// откатить свои изменения до выбранного момента. На сервере ничего не хранится.
(function () {
  'use strict';
  if (typeof api !== 'function') return;

  const STORE_KEY = 'timesheet-history-v1';
  const MAX_ENTRIES = 300;
  const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
  const MERGE_MS = 30 * 1000; // подряд идущие правки одной задачи склеиваем
  const FIELDS = ['fio', 'task', 'category', 'comment', 'mon', 'tue', 'wed', 'thu', 'fri', 'week_start', 'is_project'];
  const KEEP = [...FIELDS, 'id', 'final_task', 'status', 'sort_order'];
  const DAY_LABEL = { mon: 'Пн', tue: 'Вт', wed: 'Ср', thu: 'Чт', fri: 'Пт' };
  const TEXT_LABEL = {
    fio: 'ФИО', task: 'название', category: 'категория', comment: 'комментарий',
    week_start: 'неделя', is_project: 'тип',
  };

  const cache = new Map(); // id -> последний известный снимок задачи
  let state = loadState();

  // ── хранилище ──
  function loadState() {
    let parsed = null;
    try { parsed = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (_) { /* ignore */ }
    const s = {
      seq: Number(parsed?.seq) || 0,
      entries: Array.isArray(parsed?.entries) ? parsed.entries : [],
      idMap: parsed?.idMap && typeof parsed.idMap === 'object' ? parsed.idMap : {},
    };
    const minTs = Date.now() - MAX_AGE_MS;
    s.entries = s.entries.filter((e) => e && e.ts >= minTs).slice(-MAX_ENTRIES);
    return s;
  }

  function saveState() {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(state));
        return;
      } catch (_) {
        state.entries = state.entries.slice(Math.ceil(state.entries.length / 2)); // квота — режем старое
      }
    }
  }

  function snap(row) {
    const out = {};
    KEEP.forEach((key) => { if (row[key] !== undefined) out[key] = row[key]; });
    return out;
  }

  function same(a, b, key) {
    if (['mon', 'tue', 'wed', 'thu', 'fri'].includes(key)) return Number(a[key] || 0) === Number(b[key] || 0);
    if (key === 'is_project') return Boolean(a[key]) === Boolean(b[key]);
    return String(a[key] ?? '') === String(b[key] ?? '');
  }

  function changedFields(before, after) {
    return FIELDS.filter((key) => !same(before, after, key));
  }

  function resolveId(id) {
    let cur = id;
    for (let i = 0; i < 20 && state.idMap[cur]; i += 1) cur = state.idMap[cur];
    return cur;
  }

  // ── запись истории ──
  function record(entry) {
    state = loadState(); // другая вкладка могла дописать историю
    const last = state.entries[state.entries.length - 1];
    const now = Date.now();
    if (entry.type === 'update' && last && last.type === 'update' && last.taskId === entry.taskId &&
        now - last.ts < MERGE_MS) {
      last.after = entry.after;
      last.ts = now;
      if (changedFields(last.before, last.after).length === 0) state.entries.pop();
    } else {
      if (entry.type === 'update' && changedFields(entry.before, entry.after).length === 0) return;
      state.seq += 1;
      state.entries.push({ id: state.seq, ts: now, ...entry });
      state.entries = state.entries.slice(-MAX_ENTRIES);
    }
    saveState();
    if (dialog?.open) renderList();
  }

  function observe(method, seg, sub, options, result) {
    if (method === 'GET' && !seg) {
      const list = Array.isArray(result) ? result : result?.tasks;
      if (Array.isArray(list)) list.forEach((row) => cache.set(row.id, snap(row)));
      return;
    }
    if (method === 'POST' && !seg && result?.id) {
      cache.set(result.id, snap(result));
      record({ type: 'create', taskId: result.id, after: snap(result) });
    } else if (method === 'POST' && sub === 'copy' && result?.id) {
      cache.set(result.id, snap(result));
      record({ type: 'create', taskId: result.id, after: snap(result) });
    } else if (method === 'PUT' && seg === 'reorder') {
      const ids = JSON.parse(options.body || '{}').ordered_ids?.map(Number) || [];
      const sortKey = (id) => [Number(cache.get(id)?.sort_order) || 0, id];
      const prior = [...ids].sort((a, b) => {
        const [sa, ia] = sortKey(a);
        const [sb, ib] = sortKey(b);
        return sa - sb || ia - ib;
      });
      ids.forEach((id, index) => {
        const row = cache.get(id);
        if (row) row.sort_order = index;
      });
      if (prior.join() !== ids.join()) {
        const ref = cache.get(ids[0]) || {};
        record({ type: 'reorder', taskId: ids[0], ids: prior, after: { fio: ref.fio, week_start: ref.week_start } });
      }
    } else if (method === 'PUT' && seg) {
      const id = Number(seg);
      const before = cache.get(id);
      const after = snap(result || {});
      if (result?.id) cache.set(id, after);
      if (before && result?.id) record({ type: 'update', taskId: id, before, after });
    } else if (method === 'DELETE' && seg) {
      const id = Number(seg);
      const before = cache.get(id);
      cache.delete(id);
      if (before) record({ type: 'delete', taskId: id, before });
    }
  }

  const originalApi = api;
  api = async function (path, options = {}) { // eslint-disable-line no-global-assign
    const match = /^\/api\/tasks(?:\/(\d+|reorder))?(?:\/(copy))?(?:\?.*)?$/.exec(path);
    if (!match) return originalApi(path, options);
    const result = await originalApi(path, options);
    try {
      observe(String(options.method || 'GET').toUpperCase(), match[1], match[2], options, result);
    } catch (error) {
      console.warn('history:', error);
    }
    return result;
  };

  // ── откат ──
  async function undoEntry(entry) {
    const id = resolveId(entry.taskId);
    if (entry.type === 'create') {
      try { await originalApi(`/api/tasks/${id}`, { method: 'DELETE' }); } catch (error) {
        if (!/not found/i.test(error.message)) throw error;
      }
      cache.delete(id);
    } else if (entry.type === 'delete') {
      const created = await originalApi(`/api/tasks?week=${encodeURIComponent(entry.before.week_start || '')}`, {
        method: 'POST',
        body: JSON.stringify(taskPayload(entry.before)),
      });
      state.idMap[entry.taskId] = created.id;
      cache.set(created.id, snap(created));
    } else if (entry.type === 'update') {
      const updated = await originalApi(`/api/tasks/${id}`, {
        method: 'PUT',
        body: JSON.stringify(taskPayload(entry.before)),
      });
      cache.set(id, snap(updated));
    } else if (entry.type === 'reorder') {
      const ids = entry.ids.map(resolveId);
      await originalApi('/api/tasks/reorder', { method: 'PUT', body: JSON.stringify({ ordered_ids: ids }) });
      ids.forEach((tid, index) => { const row = cache.get(tid); if (row) row.sort_order = index; });
    }
  }

  async function rollbackFrom(entryId) {
    setStatus('Откатываю…');
    setBusy(true);
    await new Promise((resolve) => setTimeout(resolve, 450)); // дать досохраниться набираемому
    state = loadState();
    const visible = visibleEntries();
    const index = visible.findIndex((e) => e.id === entryId);
    if (index < 0) { setBusy(false); renderList(); return; }
    const toUndo = visible.slice(index).reverse();
    let done = 0;
    let failed = 0;
    const handled = new Set();
    for (const entry of toUndo) {
      try {
        await undoEntry(entry);
        done += 1;
      } catch (error) {
        failed += 1;
        console.warn('history rollback:', error);
      }
      handled.add(entry.id);
    }
    state.entries = state.entries.filter((e) => !handled.has(e.id));
    saveState();
    try {
      await loadTasks();
      weekPicker?.refreshWeeksList?.();
    } catch (error) {
      console.warn(error);
    }
    setBusy(false);
    renderList();
    setStatus(failed ? `Отменено: ${done}, не удалось: ${failed} (задача могла быть удалена).` : `Готово, отменено изменений: ${done}.`);
  }

  // ── интерфейс ──
  let dialog;
  let listEl;
  let statusEl;
  let allCheckbox;
  let busy = false;

  function setStatus(text) { if (statusEl) statusEl.textContent = text || ''; }
  function setBusy(value) {
    busy = value;
    dialog?.querySelectorAll('button, input').forEach((el) => { el.disabled = value; });
  }

  function currentScope() {
    return {
      fio: typeof getSelectedPerson === 'function' ? getSelectedPerson() : '',
      week: typeof weekPicker !== 'undefined' && weekPicker ? weekPicker.getWeek() : '',
    };
  }

  function visibleEntries() {
    if (allCheckbox?.checked) return state.entries;
    const scope = currentScope();
    const hit = (row) => row && row.fio === scope.fio && row.week_start === scope.week;
    return state.entries.filter((e) => hit(e.before) || hit(e.after));
  }

  function fmtTime(ts) {
    const d = new Date(ts);
    const hm = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(new Date()) - day(d)) / 86400000);
    if (diff === 0) return `сегодня ${hm}`;
    if (diff === 1) return `вчера ${hm}`;
    return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')} ${hm}`;
  }

  function fmtNum(value) {
    const n = Number(value || 0);
    return Number.isInteger(n) ? String(n) : String(n).replace('.', ',');
  }

  function fmtWeek(iso) {
    const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(iso || '');
    return m ? `${m[2]}.${m[1]}` : iso || '';
  }

  function titleOf(row) {
    return String(row?.task || row?.category || '').trim() || 'без названия';
  }

  function describe(entry) {
    if (entry.type === 'create') return `Добавлена задача «${titleOf(entry.after)}»`;
    if (entry.type === 'delete') return `Удалена задача «${titleOf(entry.before)}»`;
    if (entry.type === 'reorder') return 'Изменён порядок строк';
    const parts = changedFields(entry.before, entry.after).map((key) => {
      if (DAY_LABEL[key]) return `${DAY_LABEL[key]} ${fmtNum(entry.before[key])}→${fmtNum(entry.after[key])}`;
      return TEXT_LABEL[key] || key;
    });
    const shown = parts.length > 4 ? `${parts.slice(0, 4).join(', ')}…` : parts.join(', ');
    return `«${titleOf(entry.after)}»: ${shown}`;
  }

  function renderList() {
    if (!listEl) return;
    const entries = visibleEntries().slice().reverse(); // новые сверху
    listEl.replaceChildren();
    if (!entries.length) {
      const li = document.createElement('li');
      li.className = 'history-list__empty';
      li.textContent = allCheckbox?.checked
        ? 'Изменений пока нет.'
        : 'Для этой таблицы изменений нет. Можно включить «Показать всё».';
      listEl.appendChild(li);
      return;
    }
    entries.forEach((entry) => {
      const li = document.createElement('li');
      li.className = 'history-list__item';
      const text = document.createElement('div');
      text.className = 'history-list__text';
      const time = document.createElement('strong');
      time.textContent = fmtTime(entry.ts);
      const what = document.createElement('span');
      what.textContent = describe(entry);
      text.append(time, what);
      if (allCheckbox?.checked) {
        const ref = entry.after || entry.before || {};
        const where = document.createElement('small');
        where.textContent = `${ref.fio || ''} · неделя с ${fmtWeek(ref.week_start)}`;
        text.appendChild(where);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn--ghost btn--small';
      btn.textContent = '↶ Откатить';
      btn.title = 'Отменить это изменение и все более новые (расположены выше)';
      btn.addEventListener('click', () => {
        const count = entries.findIndex((e) => e.id === entry.id) + 1;
        if (!confirm(`Отменить изменений: ${count}? Таблица вернётся к состоянию до «${fmtTime(entry.ts)}».`)) return;
        rollbackFrom(entry.id);
      });
      const highlight = (on) => {
        const items = [...listEl.children];
        const at = items.indexOf(li);
        items.forEach((item, i) => item.classList.toggle('history-list__item--undo', on && i <= at));
      };
      btn.addEventListener('mouseenter', () => highlight(true));
      btn.addEventListener('focus', () => highlight(true));
      btn.addEventListener('mouseleave', () => highlight(false));
      btn.addEventListener('blur', () => highlight(false));
      li.append(text, btn);
      listEl.appendChild(li);
    });
  }

  function openDialog() {
    state = loadState();
    setStatus('');
    renderList();
    if (!dialog.open) dialog.showModal();
  }

  function init() {
    dialog = document.getElementById('history-dialog');
    if (!dialog) return;
    listEl = document.getElementById('history-list');
    statusEl = document.getElementById('history-status');
    allCheckbox = document.getElementById('history-all');
    document.getElementById('btn-history')?.addEventListener('click', openDialog);
    document.getElementById('history-close')?.addEventListener('click', () => dialog.close());
    document.getElementById('history-undo-last')?.addEventListener('click', () => {
      if (busy) return;
      const last = visibleEntries().slice(-1)[0];
      if (!last) { setStatus('Нечего отменять.'); return; }
      rollbackFrom(last.id);
    });
    allCheckbox?.addEventListener('change', renderList);
  }

  window.TaskHistory = { rollbackFrom, entries: () => visibleEntries() };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
