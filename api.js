const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri'];
const WEEKLY_HOURS_NORM = 40;

const TASK_STATUSES = [
  { value: 'new', label: 'Новая' },
  { value: 'editing', label: 'Редактируется' },
  { value: 'transferred', label: 'Перенесено' },
];

function autoGrowTextarea(el) {
  if (!el || el.tagName !== 'TEXTAREA') return;
  // Collapse first so scrollHeight reflects the real content height even
  // after value was set programmatically (import / re-render).
  el.style.height = '0px';
  const next = Math.max(el.scrollHeight, 40);
  el.style.height = `${next}px`;
}

function refreshTextareaHeights(root = document) {
  const run = () => {
    root.querySelectorAll('textarea.cell-input').forEach(autoGrowTextarea);
  };
  run();
  requestAnimationFrame(() => {
    run();
    requestAnimationFrame(run);
  });
}

function unwrapTasksResponse(data) {
  if (Array.isArray(data)) {
    const total = data.reduce((sum, row) => sum + rowTotal(row), 0);
    return { tasks: data, progress: buildProgress(total) };
  }
  return data;
}

function buildProgress(totalHours) {
  const norm = WEEKLY_HOURS_NORM;
  const percent = norm ? Math.min(100, Math.round((totalHours / norm) * 100)) : 0;
  return {
    total_hours: totalHours,
    hours_norm: norm,
    hours_percent: percent,
    hours_complete: totalHours >= norm,
  };
}

function updateFillIndicator(progress, elements) {
  if (!elements || !progress) return;
  const { bar, label, wrap } = elements;
  const filled = formatHours(progress.total_hours);
  const norm = progress.hours_norm;
  const percent = progress.hours_percent;
  const project = formatHours(progress.project_hours ?? 0);
  const report = formatHours(progress.report_hours ?? 0);

  if (label) {
    label.textContent = progress.project_hours != null
      ? `Проекты ${project} ч · задачи ${report} ч · итого ${filled} из ${norm}`
      : `${filled} / ${norm} ч`;
  }
  if (bar) {
    bar.style.width = `${percent}%`;
    bar.classList.toggle('fill-indicator__bar--complete', progress.hours_complete);
  }
  if (wrap) {
    wrap.setAttribute('aria-valuenow', String(percent));
    wrap.title = progress.project_hours != null
      ? `Проект ${project} ч + задачи ${report} ч = ${filled} из ${norm} (${percent}%)`
      : `Заполнено ${filled} из ${norm} часов (${percent}%)`;
  }
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });

  let data = null;
  const text = await response.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = { error: text };
    }
  }

  if (!response.ok) {
    const message = data?.error || `HTTP ${response.status}`;
    throw new Error(message);
  }

  return data;
}

function parseHours(value) {
  const n = parseFloat(String(value).replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

const MAX_DAY_HOURS = 24;

function clampHours(n) {
  return Math.min(MAX_DAY_HOURS, Math.max(0, Number(n) || 0));
}

// Подсвечивает поле часов, если введено не число или больше 24: значение
// уже поправлено, а человек видит, что именно произошло.
function flagHoursInput(input, raw) {
  const text = String(raw ?? '').trim();
  const num = Number(text.replace(',', '.'));
  let message = '';
  if (text && !/^\d*(?:[.,]\d*)?$/.test(text)) message = 'Нужно число часов, например 2.5';
  else if (Number.isFinite(num) && num > MAX_DAY_HOURS) message = `Не больше ${MAX_DAY_HOURS} ч за день`;
  window.clearTimeout(input._flagTimer);
  input.classList.toggle('cell-input--invalid', Boolean(message));
  if (message) {
    input.title = message;
    input._flagTimer = window.setTimeout(() => {
      input.classList.remove('cell-input--invalid');
      input.removeAttribute('title');
    }, 2600);
  } else {
    input.removeAttribute('title');
  }
}

// Клик по ячейке часов выделяет значение: «0» сразу заменяется набранным числом.
document.addEventListener('focusin', (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !input.classList.contains('cell-input--hours')) return;
  window.setTimeout(() => {
    if (document.activeElement === input) input.select();
  }, 0);
});

function rowTotal(row) {
  return DAYS.reduce((sum, day) => sum + parseHours(row[day]), 0);
}

function formatHours(n) {
  const value = Number(n) || 0;
  return String(Math.round(value * 100) / 100);
}

function emptyTask(defaultFio = '', weekStart = getCurrentWeekStart()) {
  return {
    fio: defaultFio,
    task: '',
    category: '',
    final_task: '',
    status: 'new',
    mon: 0,
    tue: 0,
    wed: 0,
    thu: 0,
    fri: 0,
    comment: '',
    week_start: weekStart,
  };
}

function statusLabel(value) {
  return TASK_STATUSES.find((item) => item.value === value)?.label || 'Новая';
}

function applyRowStatusClass(tr, status) {
  if (!tr) return;
  tr.classList.toggle('task-row--transferred', status === 'transferred');
  tr.classList.toggle('task-row--editing', status === 'editing');
}

function populateCategorySelect(select, categories, selectedValue = '') {
  if (!select) return;
  select.replaceChildren();
  const empty = document.createElement('option');
  empty.value = '';
  empty.textContent = '— Категория —';
  select.appendChild(empty);
  categories.forEach((item) => {
    const option = document.createElement('option');
    option.value = item.name;
    option.textContent = item.name;
    if (item.name === selectedValue) option.selected = true;
    select.appendChild(option);
  });
}

function populateStatusSelect(select, selectedValue = 'new') {
  if (!select) return;
  select.replaceChildren();
  TASK_STATUSES.forEach((item) => {
    const option = document.createElement('option');
    option.value = item.value;
    option.textContent = item.label;
    if (item.value === selectedValue) option.selected = true;
    select.appendChild(option);
  });
}

function taskPayload(row) {
  return {
    fio: row.fio || '',
    task: row.task || '',
    category: row.category || '',
    final_task: row.final_task || '',
    status: row.status || 'new',
    mon: parseHours(row.mon),
    tue: parseHours(row.tue),
    wed: parseHours(row.wed),
    thu: parseHours(row.thu),
    fri: parseHours(row.fri),
    comment: row.comment || '',
    week_start: row.week_start || getCurrentWeekStart(),
    is_project: Boolean(row.is_project),
  };
}

function isProjectRow(row) {
  return Boolean(row.is_project);
}

function preferredAdminCategory(currentCategory, categoryList, fallbackName) {
  const names = (categoryList || []).map((item) => item.name);
  const current = String(currentCategory || '').trim();
  if (current && names.includes(current)) return current;
  if (fallbackName && names.includes(fallbackName)) return fallbackName;
  return names[0] || current || fallbackName || '';
}

function buildTypeConversionPayload(row, toProject, categoryList, adminCategoryName) {
  const payload = taskPayload(row);
  payload.is_project = Boolean(toProject);
  if (toProject) {
    // category field becomes project name — keep whatever was there for editing
    payload.category = String(row.category || '').trim();
  } else {
    payload.category = preferredAdminCategory(row.category, categoryList, adminCategoryName);
  }
  return payload;
}

function normHoursBreakdown(rows) {
  let project = 0;
  let report = 0;
  rows.forEach((row) => {
    const hours = rowTotal(row);
    if (isProjectRow(row)) project += hours;
    else report += hours;
  });
  return { project_hours: project, report_hours: report, total_hours: project + report };
}

function buildProgressFromRows(rows) {
  const breakdown = normHoursBreakdown(rows);
  return {
    ...buildProgress(breakdown.total_hours),
    project_hours: breakdown.project_hours,
    report_hours: breakdown.report_hours,
  };
}
function normHoursFromRows(rows) {
  return normHoursBreakdown(rows).total_hours;
}

async function requireAdminAuth() {
  try {
    const user = await api('/api/me');
    if (user.role !== 'admin') {
      window.location.href = '/';
      return null;
    }
    return user;
  } catch (_) {
    window.location.href = '/login';
    return null;
  }
}

async function logout() {
  await api('/api/logout', { method: 'POST' });
  window.location.href = '/login';
}

function setupCsvExport(button, getRows, filenamePrefix, getWeek) {
  const dialog = document.getElementById('csv-export-dialog');
  const includeProjects = document.getElementById('csv-include-projects');
  const form = dialog.querySelector('form');

  button.addEventListener('click', () => {
    includeProjects.checked = true;
    dialog.showModal();
  });

  dialog.querySelector('.csv-export-dialog__cancel').addEventListener('click', () => dialog.close());

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const rows = getRows();
    exportCsv(includeProjects.checked ? rows : rows.filter((row) => !isProjectRow(row)), filenamePrefix, getWeek());
    dialog.close();
  });
}

function exportCsv(rows, filenamePrefix = 'tasks', weekStart = '') {
  const headers = [
    'Неделя',
    'ФИО',
    'Категория',
    'Название задачи',
    'Итоговое наименование',
    'Статус',
    'Пн',
    'Вт',
    'Ср',
    'Чт',
    'Пт',
    'Итого',
    'Комментарии',
  ];
  const lines = [headers.join(';')];

  rows.forEach((row) => {
    const total = rowTotal(row);
    const cells = [
      row.week_start ? formatWeekLabel(row.week_start) : '',
      row.fio,
      row.category || '',
      row.task,
      row.final_task || '',
      statusLabel(row.status),
      ...DAYS.map((d) => formatHours(parseHours(row[d]))),
      formatHours(total),
      row.comment,
    ].map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`);
    lines.push(cells.join(';'));
  });

  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const suffix = weekStart || getCurrentWeekStart();
  a.download = `${filenamePrefix}-${suffix}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// Debounced per key, so editing one row can't clobber (or fire a save
// after deleting) another row's pending save.
function debounceByKey(fn, ms = 400) {
  const timers = new Map();
  const wrapped = (key, ...args) => {
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      fn(key, ...args);
    }, ms));
  };
  wrapped.cancel = (key) => {
    clearTimeout(timers.get(key));
    timers.delete(key);
  };
  return wrapped;
}

// ── Arrow-key cell navigation ──
// ArrowLeft/ArrowRight move focus between adjacent editable cells in the
// same table row (wrapping to the next/previous row within the same
// <tbody> at the row's edge). For text fields (task/comment/etc.) this
// only kicks in once the caret is already at the start/end of the text,
// so normal left/right editing inside a cell is untouched; hour inputs
// and <select> cells (no text caret) switch immediately.
function isAtFieldBoundary(el, direction) {
  let start;
  let end;
  try {
    start = el.selectionStart;
    end = el.selectionEnd;
  } catch (_) {
    return true; // selection API unsupported (e.g. number input) — treat as boundary
  }
  if (typeof start !== 'number' || typeof end !== 'number') return true; // e.g. <select>
  if (start !== end) return false; // an active text selection — let arrows collapse it first
  return direction === 'left' ? start === 0 : start === String(el.value ?? '').length;
}

function focusCell(el, direction) {
  el.focus();
  try {
    const pos = direction === 'left' ? String(el.value ?? '').length : 0;
    el.setSelectionRange(pos, pos);
  } catch (_) {
    /* selection API unsupported — focus alone is enough */
  }
}

function rowNavCells(tr) {
  return Array.from(tr.querySelectorAll('.cell-input, .cell-select')).filter(
    (el) => !el.disabled && el.offsetParent !== null
  );
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;

  const el = e.target;
  if (!el || !el.matches || !el.matches('.cell-input, .cell-select')) return;

  const direction = e.key === 'ArrowLeft' ? 'left' : 'right';
  if (!isAtFieldBoundary(el, direction)) return;

  const tr = el.closest('tr');
  if (!tr) return;
  const cells = rowNavCells(tr);
  const idx = cells.indexOf(el);
  if (idx === -1) return;

  let target = cells[direction === 'right' ? idx + 1 : idx - 1];

  if (!target) {
    let sibling = direction === 'right' ? tr.nextElementSibling : tr.previousElementSibling;
    while (sibling && !target) {
      const siblingCells = rowNavCells(sibling);
      if (siblingCells.length) {
        target = direction === 'right' ? siblingCells[0] : siblingCells[siblingCells.length - 1];
      } else {
        sibling = direction === 'right' ? sibling.nextElementSibling : sibling.previousElementSibling;
      }
    }
  }

  if (!target) return;
  e.preventDefault();
  focusCell(target, direction);
});

// ── UI appearance: soft / grid / New Year ──
const THEME_STORAGE_KEY = 'timesheet-theme';
const THEMES = ['default', 'grid', 'holiday'];
const THEME_LABELS = {
  default: 'Оформление: обычное',
  grid: 'Оформление: с обводкой',
  holiday: 'Оформление: новогоднее',
};

function getTheme() {
  const value = document.documentElement.getAttribute('data-theme') || 'default';
  return THEMES.includes(value) ? value : 'default';
}

function setTheme(theme) {
  const value = THEMES.includes(theme) ? theme : 'default';
  try {
    localStorage.setItem(THEME_STORAGE_KEY, value);
  } catch (_) {
    /* ignore */
  }
  if (value === 'default') {
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.setAttribute('data-theme', value);
  }
}

function initThemeToggle(button) {
  if (!button) return;
  const render = () => {
    const theme = getTheme();
    button.textContent = THEME_LABELS[theme];
    button.setAttribute('aria-label', `${THEME_LABELS[theme]}. Переключить оформление`);
    button.setAttribute('aria-pressed', String(theme !== 'default'));
    button.title = 'Обычное → с обводкой → новогоднее';
  };
  render();
  button.addEventListener('click', () => {
    setTheme(THEMES[(THEMES.indexOf(getTheme()) + 1) % THEMES.length]);
    render();
    refreshTextareaHeights();
  });
}

// ── Тёмная тема: ☾/☀, независимо от оформления. Пока не выбрана вручную — как в системе ──
(function () {
  const SCHEME_KEY = 'timesheet-scheme';
  const root = document.documentElement;
  const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  const stored = () => {
    try {
      const value = localStorage.getItem(SCHEME_KEY);
      return value === 'dark' || value === 'light' ? value : null;
    } catch (_) {
      return null;
    }
  };
  const isDark = () => root.getAttribute('data-scheme') === 'dark';

  function apply(dark, animate) {
    if (animate) {
      root.classList.add('scheme-switching');
      window.setTimeout(() => root.classList.remove('scheme-switching'), 320);
    }
    if (dark) root.setAttribute('data-scheme', 'dark');
    else root.removeAttribute('data-scheme');
    render();
    if (typeof refreshTextareaHeights === 'function') refreshTextareaHeights();
  }

  const button = document.getElementById('scheme-toggle');
  function render() {
    if (!button) return;
    const dark = isDark();
    button.textContent = dark ? '☀' : '☾';
    const label = dark ? 'Включить светлую тему' : 'Включить тёмную тему';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(dark));
  }

  function choose(dark) {
    try {
      localStorage.setItem(SCHEME_KEY, dark ? 'dark' : 'light');
    } catch (_) {
      /* ignore */
    }
    apply(dark, true);
  }

  button?.addEventListener('click', () => {
    choose(!isDark());
    hideOffer();
    rememberOffer({ auto: false }); // выбрал сам — утром не предлагаем вернуть
  });

  // система сменила тему (например, вечером) — следуем, пока пользователь не выбрал сам
  media?.addEventListener?.('change', (event) => {
    if (!stored()) apply(event.matches, true);
  });

  // выбор в соседней вкладке
  window.addEventListener('storage', (event) => {
    if (event.key !== SCHEME_KEY) return;
    const value = stored();
    apply(value ? value === 'dark' : Boolean(media?.matches), false);
  });

  // ── Предложение по времени суток ──
  // Вечером (18:00–6:00) в светлой теме — «Включить тёмную?». Если включили по предложению,
  // утром предложим вернуть светлую. Один раз за вечер/утро; «Не предлагать» — навсегда.
  const OFFER_KEY = 'timesheet-scheme-offer';
  const EVENING_FROM = 18;
  const MORNING_FROM = 6;
  let offerEl = null;

  const readOffer = () => {
    try {
      return JSON.parse(localStorage.getItem(OFFER_KEY) || '{}') || {};
    } catch (_) {
      return {};
    }
  };
  function rememberOffer(patch) {
    try {
      localStorage.setItem(OFFER_KEY, JSON.stringify({ ...readOffer(), ...patch }));
    } catch (_) {
      /* ignore */
    }
  }

  const pad = (n) => String(n).padStart(2, '0');
  const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  // ночь после полуночи относится к вчерашнему вечеру
  function period(now = new Date()) {
    const h = now.getHours();
    if (h >= EVENING_FROM) return { kind: 'evening', key: `e:${dayKey(now)}` };
    if (h < MORNING_FROM) {
      const prev = new Date(now);
      prev.setDate(prev.getDate() - 1);
      return { kind: 'evening', key: `e:${dayKey(prev)}` };
    }
    return { kind: 'morning', key: `m:${dayKey(now)}` };
  }

  function hideOffer() {
    if (!offerEl) return;
    const el = offerEl;
    offerEl = null;
    el.classList.add('scheme-offer--out');
    window.setTimeout(() => el.remove(), 220);
  }

  function showOffer(kind, key) {
    const evening = kind === 'evening';
    const el = document.createElement('div');
    el.className = 'scheme-offer';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('aria-label', evening ? 'Предложение включить тёмную тему' : 'Предложение вернуть светлую тему');
    el.innerHTML = `
      <span class="scheme-offer__icon" aria-hidden="true">${evening ? '☾' : '☀'}</span>
      <div class="scheme-offer__body">
        <p class="scheme-offer__title"></p>
        <p class="scheme-offer__text"></p>
        <div class="scheme-offer__actions">
          <button type="button" class="btn btn--primary btn--small" data-act="yes"></button>
          <button type="button" class="btn btn--ghost btn--small" data-act="later">Не сейчас</button>
          <button type="button" class="scheme-offer__never" data-act="never">Не предлагать</button>
        </div>
      </div>`;
    el.querySelector('.scheme-offer__title').textContent = evening ? 'Уже вечер' : 'Доброе утро';
    el.querySelector('.scheme-offer__text').textContent = evening
      ? 'Включить тёмную тему? Глазам будет спокойнее.'
      : 'Вечером включали тёмную тему. Вернуть светлую?';
    el.querySelector('[data-act="yes"]').textContent = evening ? 'Включить тёмную' : 'Вернуть светлую';
    el.addEventListener('click', (event) => {
      const act = event.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      if (act === 'yes') {
        choose(evening);
        rememberOffer({ shown: key, auto: evening });
      } else if (act === 'never') {
        rememberOffer({ shown: key, never: true, auto: false });
      } else {
        rememberOffer({ shown: key });
      }
      hideOffer();
    });
    el.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        rememberOffer({ shown: key });
        hideOffer();
      }
    });
    document.body.appendChild(el);
    offerEl = el;
  }

  // не перебиваем открытые окна и новогоднее знакомство
  const busy = () => Boolean(document.querySelector('dialog[open], .modal-overlay:not(.hidden), #holiday-intro, .thanks-tour, .tour-overlay'));

  function checkOffer() {
    if (offerEl || !button || document.body.classList.contains('auth-page')) return;
    const state = readOffer();
    if (state.never) return;
    const { kind, key } = period();
    if (state.shown === key) return;
    if (kind === 'evening' && isDark()) return;
    if (kind === 'morning' && (!isDark() || !state.auto)) return;
    if (busy()) return;
    showOffer(kind, key);
  }

  window.setTimeout(checkOffer, 2500);
  window.setInterval(checkOffer, 60 * 1000); // страница открыта весь день — поймаем 18:00
  window.timesheetSchemeOffer = { check: checkOffer, period };

  render();
})();

// ── Row drag reorder (pointer-driven) ──
function fillRowDragAndNum(tr, index) {
  if (!tr) return;
  const numCell = tr.querySelector('.col-num');
  if (!numCell) return;

  numCell.replaceChildren();

  const handle = document.createElement('button');
  handle.type = 'button';
  handle.className = 'row-drag-handle';
  handle.title = 'Перетащить';
  handle.setAttribute('aria-label', 'Перетащить строку');
  handle.innerHTML = '<span></span><span></span>';

  const num = document.createElement('span');
  num.className = 'row-num';
  num.textContent = String(index + 1);

  numCell.append(handle, num);
}

function renumberTaskRows(tbody) {
  if (!tbody) return;
  [...tbody.querySelectorAll('tr[data-id]')].forEach((tr, index) => {
    const num = tr.querySelector('.row-num');
    if (num) num.textContent = String(index + 1);
  });
}

function rowDragLabel(tr) {
  const taskInput = tr.querySelector('.cell-input[data-field="task"]');
  if (taskInput?.value?.trim()) return taskInput.value.trim();
  const categoryInput = tr.querySelector('.cell-input[data-field="category"]');
  if (categoryInput?.value?.trim()) return categoryInput.value.trim();
  const projectName = tr.querySelector('.project-task-name')?.textContent?.trim();
  if (projectName) return projectName;
  const select = tr.querySelector('select[data-field="category"]');
  if (select?.value) return select.value;
  return 'Задача';
}

function clearRowDragUi(tbody, { keepGhost = false } = {}) {
  document.body.classList.remove('is-row-dragging');
  if (!keepGhost) {
    document.querySelectorAll('.row-drag-ghost').forEach((el) => el.remove());
  }
  document.querySelectorAll('.row-drop-line').forEach((el) => el.remove());
  tbody?.querySelectorAll('.task-row--dragging, .task-row--drop-target').forEach((el) => {
    el.classList.remove('task-row--dragging', 'task-row--drop-target');
  });
}

function placeDropLine(tbody, dragging, beforeEl) {
  let line = document.querySelector('.row-drop-line');
  if (!line) {
    line = document.createElement('div');
    line.className = 'row-drop-line';
    document.body.appendChild(line);
  }

  const table = tbody.closest('table') || tbody;
  const tableRect = table.getBoundingClientRect();
  let y;
  if (beforeEl) {
    y = beforeEl.getBoundingClientRect().top;
  } else {
    const rows = [...tbody.querySelectorAll('tr[data-id]')].filter((row) => row !== dragging);
    const last = rows[rows.length - 1];
    y = last ? last.getBoundingClientRect().bottom : tableRect.bottom;
  }
  line.style.left = `${tableRect.left + 8}px`;
  line.style.width = `${Math.max(80, tableRect.width - 16)}px`;
  line.style.top = `${y - 1}px`;
  line.hidden = false;
}

function moveRowDragGhost(ghost, clientX, clientY) {
  if (!ghost) return;
  ghost.style.transform = `translate(${clientX - ghost._offsetX}px, ${clientY - ghost._offsetY}px)`;
}

function createRowDragGhost(tr, clientX, clientY) {
  const rect = tr.getBoundingClientRect();
  const ghost = document.createElement('div');
  ghost.className = 'row-drag-ghost';
  ghost.innerHTML = `
    <span class="row-drag-ghost__grip" aria-hidden="true"><span></span><span></span><span></span></span>
    <span class="row-drag-ghost__text"></span>
    <span class="row-drag-ghost__hint">Отпустите, чтобы поставить</span>
  `;
  ghost.querySelector('.row-drag-ghost__text').textContent = rowDragLabel(tr);
  ghost.style.width = `${Math.min(Math.max(rect.width * 0.55, 220), 420)}px`;
  ghost._offsetX = 28;
  ghost._offsetY = Math.min(24, rect.height / 2);
  document.body.appendChild(ghost);
  moveRowDragGhost(ghost, clientX, clientY);
  requestAnimationFrame(() => ghost.classList.add('row-drag-ghost--visible'));
  return ghost;
}

function bindRowDragReorder(tr, {
  getOrderedIds,
  applyLocalOrder,
  persistOrder,
  canDropOn,
}) {
  const handle = tr.querySelector('.row-drag-handle');
  if (!handle || handle.dataset.dragBound === '1') return;
  handle.dataset.dragBound = '1';

  const DRAG_THRESHOLD = 5;

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (handle.disabled) return;
    e.preventDefault();
    e.stopPropagation();

    const tbody = tr.parentElement;
    if (!tbody) return;

    const state = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
      ghost: null,
      moved: false,
      originNext: tr.nextSibling,
      originParent: tbody,
    };

    const eligibleTargets = () =>
      [...tbody.querySelectorAll('tr[data-id]')].filter(
        (row) => row !== tr && (!canDropOn || canDropOn(tr, row))
      );

    const updateInsert = (clientY) => {
      const targets = eligibleTargets();
      tbody.querySelectorAll('.task-row--drop-target').forEach((row) => {
        row.classList.remove('task-row--drop-target');
      });
      if (targets.length === 0) {
        placeDropLine(tbody, tr, null);
        return;
      }

      let before = null;
      for (const row of targets) {
        const rect = row.getBoundingClientRect();
        if (clientY < rect.top + rect.height / 2) {
          before = row;
          break;
        }
      }

      const last = targets[targets.length - 1];
      if (before) {
        if (tr.nextSibling !== before) tbody.insertBefore(tr, before);
      } else if (last.nextSibling !== tr) {
        if (last.nextSibling) tbody.insertBefore(tr, last.nextSibling);
        else tbody.appendChild(tr);
      }

      placeDropLine(tbody, tr, before);
      renumberTaskRows(tbody);
      const highlight = before || last;
      if (highlight) highlight.classList.add('task-row--drop-target');
    };

    const onMove = (ev) => {
      if (ev.pointerId !== state.pointerId) return;
      const dx = ev.clientX - state.startX;
      const dy = ev.clientY - state.startY;
      if (!state.active) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        state.active = true;
        state.moved = true;
        document.body.classList.add('is-row-dragging');
        tr.classList.add('task-row--dragging');
        state.ghost = createRowDragGhost(tr, ev.clientX, ev.clientY);
        try {
          handle.setPointerCapture(state.pointerId);
        } catch (_) {
          /* ignore */
        }
      }
      moveRowDragGhost(state.ghost, ev.clientX, ev.clientY);
      updateInsert(ev.clientY);
    };

    const finish = async (ev) => {
      if (ev && ev.pointerId !== state.pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);

      const wasActive = state.active;
      const ghost = state.ghost;
      clearRowDragUi(tbody, { keepGhost: Boolean(ghost) });
      if (ghost) {
        ghost.classList.add('row-drag-ghost--exit');
        setTimeout(() => ghost.remove(), 160);
      }

      if (!wasActive) return;

      tr.classList.add('task-row--dropped');
      setTimeout(() => tr.classList.remove('task-row--dropped'), 420);
      renumberTaskRows(tbody);

      const orderedIds = getOrderedIds
        ? getOrderedIds(tbody, tr)
        : [...tbody.querySelectorAll('tr[data-id]')].map((row) => Number(row.dataset.id));
      applyLocalOrder?.(orderedIds);
      try {
        await persistOrder?.(orderedIds);
      } catch (error) {
        alert(`Ошибка сохранения порядка: ${error.message}`);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  });
}

async function persistTaskOrder(orderedIds) {
  if (!orderedIds || orderedIds.length === 0) return;
  await api('/api/tasks/reorder', {
    method: 'PUT',
    body: JSON.stringify({ ordered_ids: orderedIds }),
  });
}

(function () {
  const FX_KEY = 'timesheet-holiday-fx';
  const INTRO_KEY = 'timesheet-holiday-intro-seen';
  const root = document.documentElement;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const DEFAULT_FX = { theme: false, tree: false, garland: false, snow: false };

  function readFx() {
    try {
      const parsed = JSON.parse(localStorage.getItem(FX_KEY) || 'null');
      if (parsed && typeof parsed === 'object') return { ...DEFAULT_FX, ...parsed };
    } catch (_) {
      /* ignore */
    }
    return { ...DEFAULT_FX };
  }

  function writeFx(fx) {
    try {
      localStorage.setItem(FX_KEY, JSON.stringify(fx));
    } catch (_) {
      /* ignore */
    }
  }

  function markIntroSeen() {
    try {
      localStorage.setItem(INTRO_KEY, '1');
    } catch (_) {
      /* ignore */
    }
  }

  function introSeen() {
    try {
      return localStorage.getItem(INTRO_KEY) === '1';
    } catch (_) {
      return true;
    }
  }

  function setFlag(name, on) {
    if (on) root.setAttribute(`data-holiday-${name}`, '1');
    else root.removeAttribute(`data-holiday-${name}`);
  }

  function playBurst(kind) {
    const burst = document.createElement('div');
    burst.className = `holiday-burst holiday-burst--${kind}`;
    burst.setAttribute('aria-hidden', 'true');
    document.body.appendChild(burst);
    window.setTimeout(() => burst.remove(), 1200);
  }

  let snow = null;

  function stopSnow() {
    if (!snow) return;
    snow.stop = true;
    snow.canvas.remove();
    snow = null;
  }

  function startSnow() {
    if (snow || reduceMotion) {
      if (reduceMotion) setFlag('snow', true);
      return;
    }
    // Снег на CSS-анимации transform: идёт на композиторе (GPU),
    // главный поток страницы не нагружается, в отличие от canvas.
    const layer = document.createElement('div');
    layer.className = 'holiday-snow';
    layer.setAttribute('aria-hidden', 'true');
    const count = window.innerWidth < 700 ? 18 : 34;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i += 1) {
      const flake = document.createElement('i');
      const size = 3 + Math.random() * 6;
      flake.style.cssText = [
        `left:${(Math.random() * 100).toFixed(1)}%`,
        `width:${size.toFixed(1)}px`,
        `height:${size.toFixed(1)}px`,
        `opacity:${(0.35 + Math.random() * 0.55).toFixed(2)}`,
        `--sway:${(-40 + Math.random() * 80).toFixed(0)}px`,
        `animation-duration:${(9 + Math.random() * 11).toFixed(1)}s`,
        `animation-delay:-${(Math.random() * 20).toFixed(1)}s`,
      ].join(';');
      frag.appendChild(flake);
    }
    layer.appendChild(frag);
    document.body.appendChild(layer);
    snow = { canvas: layer, stop: false };
    layer.classList.add('holiday-snow--in');
  }

  function applyFx(fx, animatedName) {
    if (fx.theme) {
      if (typeof setTheme === 'function') setTheme('holiday');
      else root.setAttribute('data-theme', 'holiday');
    } else if (typeof getTheme === 'function' && getTheme() === 'holiday') {
      setTheme('default');
    } else if (!fx.theme && root.getAttribute('data-theme') === 'holiday') {
      root.removeAttribute('data-theme');
    }
    setFlag('tree', fx.tree);
    setFlag('garland', fx.garland);
    setFlag('snow', fx.snow);
    if (fx.snow) startSnow();
    else stopSnow();

    if (animatedName && !reduceMotion) {
      root.classList.remove(`holiday-anim-${animatedName}`);
      void root.offsetWidth;
      root.classList.add(`holiday-anim-${animatedName}`);
      playBurst(animatedName);
      window.setTimeout(() => root.classList.remove(`holiday-anim-${animatedName}`), 1600);
    }

    const toggle = document.getElementById('theme-toggle');
    if (toggle && typeof THEME_LABELS !== 'undefined') {
      const theme = typeof getTheme === 'function' ? getTheme() : (root.getAttribute('data-theme') || 'default');
      toggle.textContent = THEME_LABELS[theme] || toggle.textContent;
    }
  }

  function migrateExistingHoliday() {
    if (localStorage.getItem(FX_KEY)) return readFx();
    const theme = root.getAttribute('data-theme');
    if (theme === 'holiday') {
      const fx = { theme: true, tree: true, garland: true, snow: false };
      writeFx(fx);
      return fx;
    }
    return { ...DEFAULT_FX };
  }

  const STEPS = [
    {
      key: 'theme',
      kicker: 'Шаг 1 из 4',
      title: 'Включить новогоднюю тему?',
      text: 'Шапка и таблицы станут хвойно-золотыми — как праздничная бумага, а не как обычный табель.',
      yes: 'Включить тему',
    },
    {
      key: 'tree',
      kicker: 'Шаг 2 из 4',
      title: 'Поставить ёлку у логотипа?',
      text: 'Маленькая ёлка появится рядом с Timesheet — с игрушками и лёгким покачиванием.',
      yes: 'Поставить ёлку',
    },
    {
      key: 'garland',
      kicker: 'Шаг 3 из 4',
      title: 'Повесить гирлянду?',
      text: 'Над шапкой спустится нитка с жёлтыми, красными и зелёными лампочками.',
      yes: 'Повесить гирлянду',
    },
    {
      key: 'snow',
      kicker: 'Шаг 4 из 4',
      title: 'Включить снежинки?',
      text: 'По экрану пойдёт лёгкий снег. Он не мешает нажимать кнопки и заполнять таблицу.',
      yes: 'Включить снег',
    },
  ];

  function buildIntro() {
    const wrap = document.createElement('div');
    wrap.className = 'holiday-intro';
    wrap.id = 'holiday-intro';
    wrap.innerHTML = `
      <div class="holiday-intro__card" role="dialog" aria-modal="false" aria-labelledby="holiday-intro-title">
        <p class="holiday-intro__kicker"></p>
        <p class="holiday-intro__title" id="holiday-intro-title"></p>
        <p class="holiday-intro__text"></p>
        <div class="holiday-intro__dots" aria-hidden="true"></div>
        <div class="holiday-intro__actions">
          <button type="button" class="btn btn--ghost btn--small" data-holiday-skip>Не сейчас</button>
          <button type="button" class="btn btn--primary btn--small" data-holiday-yes>Включить</button>
        </div>
        <button type="button" class="holiday-intro__dismiss" data-holiday-dismiss>Пропустить всё</button>
      </div>
    `;
    document.body.appendChild(wrap);
    return wrap;
  }

  function startIntro(fx) {
    const wrap = buildIntro();
    const kicker = wrap.querySelector('.holiday-intro__kicker');
    const title = wrap.querySelector('.holiday-intro__title');
    const text = wrap.querySelector('.holiday-intro__text');
    const yesBtn = wrap.querySelector('[data-holiday-yes]');
    const dots = wrap.querySelector('.holiday-intro__dots');
    let step = 0;

    function renderStep() {
      const current = STEPS[step];
      kicker.textContent = current.kicker;
      title.textContent = current.title;
      text.textContent = current.text;
      yesBtn.textContent = current.yes;
      dots.replaceChildren();
      STEPS.forEach((_, index) => {
        const dot = document.createElement('span');
        dot.className = `holiday-intro__dot${index === step ? ' is-active' : ''}${index < step ? ' is-done' : ''}`;
        dots.appendChild(dot);
      });
      wrap.classList.remove('holiday-intro--swap');
      void wrap.offsetWidth;
      wrap.classList.add('holiday-intro--swap');
    }

    function finish() {
      markIntroSeen();
      writeFx(fx);
      wrap.classList.add('holiday-intro--out');
      window.setTimeout(() => wrap.remove(), 280);
    }

    function next() {
      step += 1;
      if (step >= STEPS.length) finish();
      else renderStep();
    }

    wrap.querySelector('[data-holiday-yes]').addEventListener('click', () => {
      const key = STEPS[step].key;
      fx[key] = true;
      writeFx(fx);
      applyFx(fx, key);
      next();
    });
    wrap.querySelector('[data-holiday-skip]').addEventListener('click', next);
    wrap.querySelector('[data-holiday-dismiss]').addEventListener('click', finish);
    renderStep();
  }

  let settingsPanel = null;

  function closeHolidaySettings() {
    if (!settingsPanel) return;
    settingsPanel.classList.add('holiday-intro--out');
    const panel = settingsPanel;
    settingsPanel = null;
    window.setTimeout(() => panel.remove(), 280);
  }

  function openHolidaySettings() {
    document.getElementById('holiday-intro')?.remove();
    if (settingsPanel) {
      closeHolidaySettings();
      return;
    }
    const fx = readFx();
    const wrap = document.createElement('div');
    wrap.className = 'holiday-intro holiday-settings';
    wrap.id = 'holiday-settings';
    wrap.innerHTML = `
      <div class="holiday-intro__card" role="dialog" aria-labelledby="holiday-settings-title">
        <p class="holiday-intro__kicker">Оформление</p>
        <p class="holiday-intro__title" id="holiday-settings-title">Новогодние настройки</p>
        <label class="settings-check"><input type="checkbox" data-holiday-flag="theme" ${fx.theme ? 'checked' : ''}><span>Новогодняя тема</span></label>
        <label class="settings-check"><input type="checkbox" data-holiday-flag="tree" ${fx.tree ? 'checked' : ''}><span>Ёлка</span></label>
        <label class="settings-check"><input type="checkbox" data-holiday-flag="garland" ${fx.garland ? 'checked' : ''}><span>Гирлянда</span></label>
        <label class="settings-check"><input type="checkbox" data-holiday-flag="snow" ${fx.snow ? 'checked' : ''}><span>Снежинки</span></label>
        <div class="holiday-intro__actions">
          <button type="button" class="btn btn--primary btn--small" data-holiday-settings-close>Готово</button>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);
    settingsPanel = wrap;
    wrap.querySelectorAll('[data-holiday-flag]').forEach((input) => {
      input.addEventListener('change', () => {
        const next = readFx();
        next[input.dataset.holidayFlag] = input.checked;
        writeFx(next);
        applyFx(next, input.checked ? input.dataset.holidayFlag : null);
      });
    });
    wrap.querySelector('[data-holiday-settings-close]').addEventListener('click', closeHolidaySettings);
  }

  // Приветствие появляется с задержкой, поэтому «ещё не видел» = «скоро покажем».
  // Подсказки «Пожалуйста» и снежка ждут по этому признаку, чтобы не накладываться.
  window.holidayIntroPending = () => !introSeen() || Boolean(document.getElementById('holiday-intro'));

  function boot() {
    // на странице входа нет стилей праздника — приветствие там выводилось голым текстом
    if (document.body.classList.contains('auth-page')) return;
    const fx = migrateExistingHoliday();
    applyFx(fx);
    document.getElementById('btn-holiday-settings')?.addEventListener('click', openHolidaySettings);
    if (!introSeen()) {
      window.setTimeout(() => startIntro(fx), 500);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

// ── Анонимный топ сотрудников ──
(function () {
  const dialog = document.getElementById('top-dialog');
  if (!dialog) return;
  const openBtn = document.getElementById('btn-top');
  const weekLabel = document.getElementById('top-week-label');
  const hoursChart = document.getElementById('top-hours-chart');
  const punctualChart = document.getElementById('top-punctual-chart');
  const thanksChart = document.getElementById('top-thanks-chart');
  const thanksNote = document.getElementById('top-thanks-note');
  const kicker = document.getElementById('top-kicker');
  const weekBar = dialog.querySelector('.top-week');
  const foot = document.getElementById('top-foot');
  const DAY_NAMES = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
  const MEDALS = ['🥇', '🥈', '🥉'];

  let week = '';

  function fmt(n) {
    return String(Math.round(n * 10) / 10).replace('.', ',');
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function emptyState(container, text) {
    container.replaceChildren(el('p', 'top-empty', text));
  }

  function renderHours(data) {
    if (!data.hours.length) return emptyState(hoursChart, 'За эту неделю пока никто не заполнил часы.');
    // запас справа, чтобы линия нормы не прижималась к краю
    const scaleMax = Math.max(data.hours_norm, ...data.hours.map((row) => row.total)) * 1.12;
    hoursChart.replaceChildren();
    data.hours.forEach((row, index) => {
      const line = el('div', 'top-row');
      line.style.setProperty('--delay', `${Math.min(index, 14) * 45}ms`);
      const track = el('div', 'top-track');
      [['project', row.project], ['admin', row.admin], ['other', row.other]].forEach(([kind, value]) => {
        if (value <= 0) return;
        const seg = el('span', `top-seg top-seg--${kind}`);
        seg.style.width = `${(value / scaleMax) * 100}%`;
        seg.title = `${{ project: 'Проектные', admin: 'Административные', other: 'Остальное' }[kind]}: ${fmt(value)} ч`;
        track.appendChild(seg);
      });
      const norm = el('i', 'top-norm');
      norm.style.left = `${(data.hours_norm / scaleMax) * 100}%`;
      track.appendChild(norm);
      line.append(el('span', 'top-label', row.label), track, el('span', 'top-value', `${fmt(row.total)} ч`));
      hoursChart.appendChild(line);
    });
  }

  function renderPunctual(data) {
    if (!data.punctual.length) return emptyState(punctualChart, 'Пока никто не набрал норму часов на этой неделе.');
    const start = new Date(`${data.week_start}T00:00:00`).getTime();
    const span = 5 * 24 * 3600 * 1000;
    punctualChart.replaceChildren();
    data.punctual.forEach((row, index) => {
      const when = new Date(row.completed_at);
      const frac = Math.min(1, Math.max(0, (when.getTime() - start) / span));
      const line = el('div', 'top-row');
      line.style.setProperty('--delay', `${Math.min(index, 14) * 45}ms`);
      const track = el('div', 'top-track');
      const seg = el('span', 'top-seg top-seg--fast');
      seg.style.width = `${Math.max(6, (1 - frac) * 100)}%`;
      track.appendChild(seg);
      const time = `${DAY_NAMES[when.getDay()]} ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
      line.append(
        el('span', 'top-label', `${MEDALS[index] || ''} ${row.label}`.trim()),
        track,
        el('span', 'top-value', time)
      );
      punctualChart.appendChild(line);
    });
  }

  async function loadThanks() {
    emptyState(thanksChart, 'Загрузка…');
    try {
      const data = await api('/api/thanks/top');
      thanksNote.textContent = `Кому коллеги чаще всего говорили «Пожалуйста» в ${data.year} году. Всего благодарностей: ${data.total}.`;
      if (!data.items.length) return emptyState(thanksChart, 'Пока никто никого не поблагодарил.');
      const max = Math.max(...data.items.map((row) => row.count));
      thanksChart.replaceChildren();
      data.items.forEach((row, index) => {
        const line = el('div', 'top-row top-row--wide');
        line.style.setProperty('--delay', `${index * 45}ms`);
        const track = el('div', 'top-track');
        const seg = el('span', 'top-seg top-seg--thanks');
        seg.style.width = `${Math.max(6, (row.count / max) * 100)}%`;
        track.appendChild(seg);
        const label = el('span', 'top-label', `${MEDALS[index] || `${index + 1}.`} ${row.name}`);
        label.title = row.name;
        line.append(label, track, el('span', 'top-value', String(row.count)));
        thanksChart.appendChild(line);
      });
    } catch (error) {
      emptyState(thanksChart, `Не удалось загрузить: ${error.message}`);
    }
  }

  async function load() {
    weekLabel.textContent = typeof formatWeekLabel === 'function' ? formatWeekLabel(week) : week;
    emptyState(hoursChart, 'Загрузка…');
    emptyState(punctualChart, 'Загрузка…');
    try {
      const data = await api(`/api/top?week=${encodeURIComponent(week)}`);
      renderHours(data);
      renderPunctual(data);
      foot.textContent = data.not_filled
        ? `Ещё не набрали норму: ${data.not_filled} из ${data.people_count}`
        : `Норму набрали все: ${data.people_count} из ${data.people_count}`;
    } catch (error) {
      emptyState(hoursChart, `Не удалось загрузить: ${error.message}`);
      emptyState(punctualChart, '');
    }
  }

  function showTab(name) {
    dialog.querySelectorAll('.top-tabs__btn').forEach((btn) => {
      btn.classList.toggle('top-tabs__btn--active', btn.dataset.topTab === name);
    });
    document.getElementById('top-hours').classList.toggle('hidden', name !== 'hours');
    document.getElementById('top-punctual').classList.toggle('hidden', name !== 'punctual');
    document.getElementById('top-thanks').classList.toggle('hidden', name !== 'thanks');
    const named = name === 'thanks';
    weekBar.classList.toggle('hidden', named);
    foot.classList.toggle('hidden', named);
    kicker.textContent = named ? 'С именами · за весь год' : 'Анонимно · без имён';
    if (named) loadThanks();
  }

  openBtn.addEventListener('click', () => {
    week = (typeof weekPicker !== 'undefined' && weekPicker && weekPicker.getWeek()) || getCurrentWeekStart();
    showTab('hours');
    dialog.showModal();
    load();
  });
  document.getElementById('top-close').addEventListener('click', () => dialog.close());
  document.getElementById('top-prev').addEventListener('click', () => {
    week = addWeeks(week, -1);
    load();
  });
  document.getElementById('top-next').addEventListener('click', () => {
    week = addWeeks(week, 1);
    load();
  });
  dialog.querySelectorAll('.top-tabs__btn').forEach((btn) => {
    btn.addEventListener('click', () => showTab(btn.dataset.topTab));
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
})();

// ── Праздничное меню под ёлкой: «Пожалуйста», снежки, поздравления, итоги, настройки ──
(function () {
  const wrap = document.getElementById('fun-menu');
  const fab = document.getElementById('fun-fab');
  const panel = document.getElementById('fun-menu-panel');
  if (!wrap || !fab || !panel) return;

  const items = () => [...panel.querySelectorAll('.fun-menu__item:not([disabled])')];
  const isOpen = () => !panel.classList.contains('hidden');

  // меню раскрывается в сторону свободного места: ёлку можно утащить в любой угол
  function orientPanel() {
    const rect = fab.getBoundingClientRect();
    const root = document.documentElement;
    panel.style.maxHeight = '';
    wrap.classList.remove('fun-menu--tight');
    const need = panel.offsetHeight + 16;
    const above = rect.top;
    const below = root.clientHeight - rect.bottom;
    // вниз — если сверху не помещается, а снизу места больше
    const down = above < need && below > above;
    wrap.classList.toggle('fun-menu--below', down);
    const space = (down ? below : above) - 20;
    if (need > space + 4) {
      // не влезает ни туда, ни туда — меню с прокруткой
      wrap.classList.add('fun-menu--tight');
      panel.style.maxHeight = `${Math.max(160, space)}px`;
    }
    wrap.classList.toggle('fun-menu--start', rect.left + rect.width / 2 < root.clientWidth / 2);
  }

  function open(focusFirst) {
    panel.classList.remove('hidden');
    orientPanel();
    wrap.classList.add('fun-menu--open');
    fab.setAttribute('aria-expanded', 'true');
    if (focusFirst) items()[0]?.focus();
  }

  function close(returnFocus) {
    if (!isOpen()) return;
    panel.classList.add('hidden');
    wrap.classList.remove('fun-menu--open');
    fab.setAttribute('aria-expanded', 'false');
    if (returnFocus) fab.focus();
  }

  window.funMenu = { open, close };

  // ── Перетаскивание ёлки ──
  // Позиция хранится долями свободного места: на другом экране ёлка окажется в том же углу.
  const POS_KEY = 'timesheet-tree-pos';
  const MARGIN = 8;
  const DRAG_THRESHOLD = 5;
  let drag = null;
  let suppressClick = false;

  function readPos() {
    try {
      const pos = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
      return pos && Number.isFinite(pos.x) && Number.isFinite(pos.y) ? pos : null;
    } catch (_) {
      return null;
    }
  }

  function freeSpace() {
    return {
      // clientWidth — без полосы прокрутки, иначе ёлка заезжает под неё
      w: Math.max(0, document.documentElement.clientWidth - wrap.offsetWidth - MARGIN * 2),
      h: Math.max(0, document.documentElement.clientHeight - wrap.offsetHeight - MARGIN * 2),
    };
  }

  function placeAt(left, top) {
    const free = freeSpace();
    const x = Math.min(Math.max(left - MARGIN, 0), free.w);
    const y = Math.min(Math.max(top - MARGIN, 0), free.h);
    wrap.style.left = `${x + MARGIN}px`;
    wrap.style.top = `${y + MARGIN}px`;
    wrap.style.right = 'auto';
    wrap.style.bottom = 'auto';
    return { x: free.w ? x / free.w : 1, y: free.h ? y / free.h : 1 };
  }

  function applySavedPos() {
    const pos = readPos();
    resetItem.hidden = !pos;
    if (!pos) {
      wrap.style.left = wrap.style.top = wrap.style.right = wrap.style.bottom = '';
      return;
    }
    const free = freeSpace();
    placeAt(MARGIN + pos.x * free.w, MARGIN + pos.y * free.h);
  }

  // пункт «Вернуть ёлку на место» — виден, только если её двигали
  const resetItem = document.createElement('button');
  resetItem.type = 'button';
  resetItem.className = 'fun-menu__item fun-menu__item--quiet';
  resetItem.setAttribute('role', 'menuitem');
  resetItem.innerHTML = '<span class="fun-menu__icon" aria-hidden="true">↘</span>'
    + '<span class="fun-menu__text"><b>Вернуть ёлку на место</b><small>В правый нижний угол</small></span>';
  resetItem.addEventListener('click', () => {
    try { localStorage.removeItem(POS_KEY); } catch (_) { /* ignore */ }
    applySavedPos();
  });
  panel.appendChild(resetItem);

  fab.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const rect = wrap.getBoundingClientRect();
    drag = { id: event.pointerId, sx: event.clientX, sy: event.clientY, dx: event.clientX - rect.left, dy: event.clientY - rect.top, moved: false };
  });

  // слушаем всё окно: быстрый рывок мышью уводит курсор с ёлки раньше, чем она сдвинется
  window.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.sx, event.clientY - drag.sy) < DRAG_THRESHOLD) return;
      drag.moved = true;
      wrap.classList.add('fun-menu--dragging');
      close(false);
    }
    event.preventDefault();
    placeAt(event.clientX - drag.dx, event.clientY - drag.dy);
  });

  function endDrag(event) {
    if (!drag || event.pointerId !== drag.id) return;
    if (drag.moved) {
      const rect = wrap.getBoundingClientRect();
      const pos = placeAt(rect.left, rect.top);
      try { localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch (_) { /* ignore */ }
      resetItem.hidden = false;
      wrap.classList.remove('fun-menu--dragging');
      suppressClick = true; // это было перетаскивание, а не клик
      window.setTimeout(() => { suppressClick = false; }, 0);
    }
    drag = null;
  }
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
  fab.addEventListener('dragstart', (event) => event.preventDefault());

  window.addEventListener('resize', () => {
    applySavedPos();
    if (isOpen()) orientPanel();
  });
  applySavedPos();

  fab.addEventListener('click', (event) => {
    event.stopPropagation();
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    if (isOpen()) close(false);
    else open(event.detail === 0); // с клавиатуры — сразу фокус на первый пункт
  });

  // пункт сработал (его обработчик открывает своё окно) — меню закрываем
  panel.addEventListener('click', (event) => {
    if (event.target.closest('.fun-menu__item')) close(false);
  });

  // pointerdown в фазе захвата: закрываемся, даже если чужая кнопка гасит click
  document.addEventListener('pointerdown', (event) => {
    if (isOpen() && !wrap.contains(event.target)) close(false);
  }, true);
  document.addEventListener('focusin', (event) => {
    if (isOpen() && !wrap.contains(event.target)) close(false);
  });

  panel.addEventListener('keydown', (event) => {
    const list = items();
    const index = list.indexOf(document.activeElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      list[(index + step + list.length) % list.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      (event.key === 'Home' ? list[0] : list[list.length - 1])?.focus();
    } else if (event.key === 'Tab') {
      close(false);
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) close(true);
  });
})();
