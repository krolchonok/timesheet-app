const PERSON_STORAGE_KEY = 'timesheet-selected-person';

const projectBody = document.getElementById('project-body');
const tbody = document.getElementById('task-body');
const rowTemplate = document.getElementById('row-template');
const emptyHint = document.getElementById('empty-hint');
const tasksLayout = document.getElementById('tasks-layout');
const personSelect = document.getElementById('person-select');
const personHint = document.getElementById('person-hint');
const grandTotalEl = document.getElementById('grand-total');
const userBadge = document.getElementById('user-badge');
const btnAdd = document.getElementById('btn-add');
const btnExport = document.getElementById('btn-export');
const btnAddDowntime = document.getElementById('btn-add-downtime');
const btnVacation = document.getElementById('btn-vacation');
const vacationPopover = document.getElementById('vacation-popover');
const taskPopover = document.getElementById('task-popover');
const taskTypeSelect = document.getElementById('task-type-select');

const ADMIN_TASK_CATEGORY = 'Административные задачи';
const VACATION_CATEGORY = 'Отпуск';
const fillIndicator = document.getElementById('fill-indicator');
const fillLabel = document.getElementById('fill-label');
const fillBar = document.getElementById('fill-bar');
const fillPercent = document.getElementById('fill-percent');

let rows = [];
let progress = buildProgress(0);
let weekPicker = null;
let people = [];
let categories = [];

const fillElements = {
  wrap: fillIndicator,
  bar: fillBar,
  label: fillLabel,
};

const saveTaskDebounced = debounceByKey(async (taskId, payload) => {
  try {
    await api(`/api/tasks/${taskId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    weekPicker?.refreshWeeksList();
  } catch (error) {
    alert(`Ошибка сохранения: ${error.message}`);
  }
}, 400);

function getSelectedPerson() {
  return personSelect.value.trim();
}

function storePerson(name) {
  try {
    if (name) localStorage.setItem(PERSON_STORAGE_KEY, name);
    else localStorage.removeItem(PERSON_STORAGE_KEY);
  } catch (_) {}
}

function projectRows() {
  return rows.filter(isProjectRow);
}

function customRows() {
  return rows.filter((row) => !isProjectRow(row));
}

function projectHoursSum() {
  return normHoursFromRows(rows);
}

function updatePersonUi() {
  const selected = getSelectedPerson();
  const hasPerson = Boolean(selected);

  btnAdd.disabled = !hasPerson;
  btnExport.disabled = !hasPerson;
  if (btnAddDowntime) btnAddDowntime.disabled = !hasPerson;
  if (btnVacation) btnVacation.disabled = !hasPerson;
  const btnImportSchedule = document.getElementById('btn-import-schedule');
  if (btnImportSchedule) btnImportSchedule.disabled = !hasPerson;
  if (!hasPerson) {
    vacationPopover?.classList.add('hidden');
    taskPopover?.classList.add('hidden');
  }
  tasksLayout.classList.toggle('hidden', !hasPerson);
  fillIndicator.classList.toggle('hidden', !hasPerson);
  emptyHint.classList.toggle('hidden', hasPerson);

  if (!hasPerson) {
    emptyHint.textContent = 'Выберите ФИО, чтобы открыть таблицу задач';
    personHint.textContent = 'Сначала выберите ФИО из списка';
    return;
  }

  personHint.textContent = `Задачи для: ${selected}`;
}

function bindRowInputs(row, tr, allowDelete) {
  tr.querySelector('.row-total').textContent = formatHours(rowTotal(row));

  if (allowDelete) {
    tr.querySelector('.btn-delete')?.addEventListener('click', async () => {
      if (!confirm('Удалить задачу?')) return;
      saveTaskDebounced.cancel(row.id);
      try {
        await api(`/api/tasks/${row.id}`, { method: 'DELETE' });
        rows = rows.filter((item) => item.id !== row.id);
        render();
        weekPicker?.refreshWeeksList();
      } catch (error) {
        alert(`Ошибка удаления: ${error.message}`);
      }
    });
  }

  tr.querySelector('.btn-convert-type')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    await convertTaskType(row);
  });

  tr.querySelectorAll('.cell-input').forEach((input) => {
    if (input.tagName === 'TEXTAREA') {
      autoGrowTextarea(input);
      input.addEventListener('input', () => autoGrowTextarea(input));
    }
    input.addEventListener('input', () => onCellChange(row.id, input, tr, false));
    input.addEventListener('change', () => onCellChange(row.id, input, tr, true));
  });

  tr.querySelectorAll('.cell-select').forEach((select) => {
    select.addEventListener('change', () => onCellChange(row.id, select, tr));
  });
}

function makeConvertTypeButton(row) {
  const toProject = !isProjectRow(row);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn-icon btn-convert-type';
  btn.dataset.target = toProject ? 'project' : 'admin';
  btn.title = toProject ? 'Сделать проектной' : 'Сделать административной';
  btn.setAttribute('aria-label', btn.title);
  btn.textContent = toProject ? 'П' : 'А';
  return btn;
}

async function convertTaskType(row) {
  if (row.is_project && !row.project_editable) {
    alert('Эту проектную строку нельзя менять');
    return;
  }
  const toProject = !isProjectRow(row);
  const label = toProject ? 'проектную' : 'административную';
  if (!confirm(`Перевести задачу в ${label}?`)) return;

  saveTaskDebounced.cancel(row.id);
  const payload = buildTypeConversionPayload(row, toProject, categories, ADMIN_TASK_CATEGORY);
  try {
    const updated = await api(`/api/tasks/${row.id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    Object.assign(row, updated);
    progress = buildProgressFromRows(rows);
    render();
    weekPicker?.refreshWeeksList();
  } catch (error) {
    alert(`Ошибка смены типа: ${error.message}`);
  }
}

function applyGroupOrder(orderedIds, isProject) {
  const idSet = new Set(orderedIds);
  const byId = new Map(rows.filter((row) => idSet.has(row.id)).map((row) => [row.id, row]));
  const reordered = orderedIds.map((id) => byId.get(id)).filter(Boolean);
  reordered.forEach((row, index) => {
    row.sort_order = index;
  });
  const rest = rows.filter((row) => Boolean(row.is_project) !== isProject);
  rows = isProject ? [...reordered, ...rest] : [...rest, ...reordered];
}

function bindTaskRowReorder(tr, isProject) {
  bindRowDragReorder(tr, {
    applyLocalOrder: (orderedIds) => applyGroupOrder(orderedIds, isProject),
    persistOrder: persistTaskOrder,
  });
}

function renderTaskRow(row, index, tbodyEl) {
  const tr = rowTemplate.content.cloneNode(true).querySelector('tr');
  tr.dataset.id = row.id;
  fillRowDragAndNum(tr, index);
  applyRowStatusClass(tr, row.status || 'new');

  const project = isProjectRow(row);
  const categoryCell = tr.querySelector('.col-category');
  if (project) {
    const nameArea = document.createElement('textarea');
    nameArea.className = 'cell-input';
    nameArea.dataset.field = 'category';
    nameArea.rows = 1;
    nameArea.placeholder = 'Название проекта';
    nameArea.value = row.category || '';
    categoryCell.replaceChildren(nameArea);
  } else {
    populateCategorySelect(categoryCell.querySelector('[data-field="category"]'), categories, row.category || '');
  }

  const statusBadge = tr.querySelector('.status-badge');
  statusBadge.textContent = statusLabel(row.status || 'new');
  statusBadge.dataset.status = row.status || 'new';

  tr.querySelector('.col-final-task').textContent = row.final_task || '—';

  tr.querySelectorAll('.cell-input').forEach((input) => {
    const field = input.dataset.field;
    if (field === 'task' || field === 'comment') {
      input.value = row[field] || '';
    } else if (DAYS.includes(field)) {
      input.value = formatHours(parseHours(row[field]));
    }
  });

  tbodyEl.appendChild(tr);
  const actions = tr.querySelector('.col-actions');
  const deleteBtn = actions.querySelector('.btn-delete');
  actions.replaceChildren(makeConvertTypeButton(row));
  if (deleteBtn) actions.appendChild(deleteBtn);
  bindRowInputs(row, tr, true);
  bindTaskRowReorder(tr, project);
}

function emptyStateRow(title, hint) {
  const tr = document.createElement('tr');
  tr.className = 'task-row--empty';
  const td = document.createElement('td');
  td.colSpan = 13;
  td.className = 'task-row--empty-cell';
  const strong = document.createElement('span');
  strong.className = 'task-row--empty-title';
  strong.textContent = title;
  const small = document.createElement('span');
  small.className = 'task-row--empty-hint';
  small.textContent = `Добавить: ${hint}`;
  td.append(strong, small);
  tr.appendChild(td);
  return tr;
}

function render() {
  projectBody.replaceChildren();
  tbody.replaceChildren();
  updatePersonUi();

  if (!getSelectedPerson()) return;

  const currentProjectRows = projectRows();
  if (currentProjectRows.length === 0) {
    projectBody.appendChild(emptyStateRow('Проектных задач на этой неделе нет', '«+ Задача» → «Проектная задача»'));
  } else {
    currentProjectRows.forEach((row, index) => renderTaskRow(row, index, projectBody));
  }
  const currentCustomRows = customRows();
  if (currentCustomRows.length === 0) {
    tbody.appendChild(emptyStateRow('Административных задач на этой неделе нет', '«+ Задача» → «Административная задача»'));
  } else {
    currentCustomRows.forEach((row, index) => renderTaskRow(row, index, tbody));
  }

  updateTotals();
  updateFillIndicator(progress, fillElements);
  if (fillPercent) {
    fillPercent.textContent = `${progress.hours_percent}%`;
  }
  refreshTextareaHeights(tasksLayout || document);
}

function onCellChange(taskId, input, tr, commit = true) {
  const row = rows.find((item) => item.id === taskId);
  if (!row) return;

  const field = input.dataset.field;
  if (DAYS.includes(field)) {
    row[field] = clampHours(parseHours(input.value));
    // Переписываем поле только при фиксации (blur/Enter): во время набора
    // это ломало ввод «2.5» и не давало стереть «0».
    if (commit) {
      flagHoursInput(input, input.value);
      input.value = formatHours(row[field]);
    }
  } else {
    row[field] = input.value;
  }

  tr.querySelector('.row-total').textContent = formatHours(rowTotal(row));

  if (!isProjectRow(row) && (field === 'task' || field === 'category')) {
    if (row.status !== 'transferred') {
      row.status = 'editing';
      const badge = tr.querySelector('.status-badge');
      if (badge) {
        badge.textContent = statusLabel('editing');
        badge.dataset.status = 'editing';
      }
      applyRowStatusClass(tr, 'editing');
    }
  }

  saveTaskDebounced(taskId, taskPayload(row));

  progress = buildProgressFromRows(rows);
  updateTotals();
  updateFillIndicator(progress, fillElements);
  if (fillPercent) {
    fillPercent.textContent = `${progress.hours_percent}%`;
  }
}

function sumDayTotals(rowList) {
  const dayTotals = Object.fromEntries(DAYS.map((d) => [d, 0]));
  rowList.forEach((row) => {
    DAYS.forEach((day) => {
      dayTotals[day] += parseHours(row[day]);
    });
  });
  return dayTotals;
}

function applyDayTotals(containerEl, dayTotals, grandTotalEl) {
  if (!containerEl) return;
  DAYS.forEach((day) => {
    const el = containerEl.querySelector(`.day-total[data-day="${day}"]`);
    if (el) el.textContent = formatHours(dayTotals[day]);
  });
  if (grandTotalEl) {
    grandTotalEl.textContent = formatHours(DAYS.reduce((s, d) => s + dayTotals[d], 0));
  }
}

function updateTotals() {
  const adminTotals = sumDayTotals(customRows());
  const projectTotals = sumDayTotals(projectRows());
  const overallTotals = Object.fromEntries(DAYS.map((d) => [d, adminTotals[d] + projectTotals[d]]));

  applyDayTotals(document.getElementById('task-table'), adminTotals, grandTotalEl);
  applyDayTotals(document.getElementById('project-table'), projectTotals, document.getElementById('project-grand-total'));
  applyDayTotals(document.getElementById('summary-section'), overallTotals, document.getElementById('overall-grand-total'));
}

async function addQuickTask(overrides, focusNameField = false) {
  const week = weekPicker.getWeek();
  const fio = getSelectedPerson();
  if (!fio) return;

  const payload = { ...emptyTask(fio, week), ...overrides };
  try {
    const created = await api(`/api/tasks?week=${week}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    rows.push(created);
    progress = buildProgressFromRows(rows);
    render();
    weekPicker.refreshWeeksList();
    if (focusNameField) {
      const container = isProjectRow(created) ? projectBody : tbody;
      const field = isProjectRow(created) ? 'category' : 'task';
      const lastInput = container.querySelector(`tr:last-child .cell-input[data-field="${field}"]`);
      if (lastInput) lastInput.focus();
    }
  } catch (error) {
    alert(`Ошибка создания: ${error.message}`);
  }
}

async function loadTasks() {
  const week = weekPicker.getWeek();
  const fio = getSelectedPerson();
  if (!fio) {
    rows = [];
    progress = buildProgress(0);
    render();
    return;
  }

  const data = unwrapTasksResponse(
    await api(`/api/tasks?week=${encodeURIComponent(week)}&fio=${encodeURIComponent(fio)}`)
  );
  rows = data.tasks;
  progress = data.progress;
  render();
}

async function loadPeople() {
  [people, categories] = await Promise.all([
    api('/api/people'),
    api('/api/categories'),
  ]);
  const stored = localStorage.getItem(PERSON_STORAGE_KEY) || '';
  personSelect.replaceChildren();

  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = '— Выберите сотрудника —';
  personSelect.appendChild(placeholder);

  people.forEach((person) => {
    const option = document.createElement('option');
    option.value = person.name;
    option.textContent = person.name;
    if (person.name === stored) option.selected = true;
    personSelect.appendChild(option);
  });

  populateTaskTypeSelect(taskTypeSelect, ADMIN_TASK_CATEGORY);
}

personSelect.addEventListener('change', async () => {
  storePerson(getSelectedPerson());
  await loadTasks();
});

setupCsvExport(btnExport, () => rows, 'tasks', () => weekPicker.getWeek());

btnAddDowntime?.addEventListener('click', () => {
  addQuickTask({ task: 'Простой', category: ADMIN_TASK_CATEGORY, fri: 1 });
});

function closeVacationPopover() {
  vacationPopover?.classList.add('hidden');
  vacationPopover?.querySelectorAll('input[type="checkbox"]').forEach((cb) => (cb.checked = false));
}

btnVacation?.addEventListener('click', (e) => {
  e.stopPropagation();
  vacationPopover?.classList.toggle('hidden');
});

vacationPopover?.addEventListener('click', (e) => e.stopPropagation());

document.getElementById('btn-vacation-cancel')?.addEventListener('click', closeVacationPopover);

document.getElementById('btn-vacation-apply')?.addEventListener('click', async () => {
  const checked = Array.from(vacationPopover.querySelectorAll('input[type="checkbox"]:checked')).map((cb) => cb.value);
  if (!checked.length) {
    closeVacationPopover();
    return;
  }
  const overrides = { task: 'Отпуск', category: VACATION_CATEGORY };
  DAYS.forEach((day) => {
    overrides[day] = checked.includes(day) ? 8 : 0;
  });
  await addQuickTask(overrides);
  closeVacationPopover();
});

function closeTaskPopover() {
  taskPopover?.classList.add('hidden');
}

document.getElementById('btn-add')?.addEventListener('click', (e) => {
  e.stopPropagation();
  taskPopover?.classList.toggle('hidden');
});

taskPopover?.addEventListener('click', (e) => e.stopPropagation());

document.getElementById('btn-task-cancel')?.addEventListener('click', closeTaskPopover);

async function submitTaskPopover() {
  const type = taskTypeSelect?.value || '';
  const isProject = type === PROJECT_TYPE_VALUE;

  const overrides = isProject
    ? { task: '', category: '', is_project: true }
    : { task: '', category: type };
  await addQuickTask(overrides, true);
  closeTaskPopover();
}

document.getElementById('btn-task-apply')?.addEventListener('click', submitTaskPopover);

document.addEventListener('click', () => {
  vacationPopover?.classList.add('hidden');
  taskPopover?.classList.add('hidden');
});

async function importScheduleFile(file) {
  if (!getSelectedPerson()) {
    alert('Сначала выберите ФИО');
    return;
  }
  if (!weekPicker) {
    alert('Неделя ещё не загружена');
    return;
  }

  let parsed;
  try {
    parsed = await ScheduleImport.parseFile(file);
  } catch (error) {
    alert(`Не удалось прочитать файл: ${error.message}`);
    return;
  }
  if (parsed.error) {
    alert(parsed.error);
    return;
  }

  ScheduleImport.openImportModal(parsed, async (selected) => {
    const week = weekPicker.getWeek();
    const fio = getSelectedPerson();
    const created = [];
    for (const item of selected) {
      const payload = {
        ...emptyTask(fio, week),
        task: item.task,
        category: item.category,
        is_project: item.is_project,
        mon: item.mon,
        tue: item.tue,
        wed: item.wed,
        thu: item.thu,
        fri: item.fri,
        comment: item.note || '',
      };
      const row = await api(`/api/tasks?week=${week}`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      created.push(row);
    }
    rows.push(...created);
    progress = buildProgressFromRows(rows);
    render();
    weekPicker.refreshWeeksList();
  });
}

(async () => {
  initThemeToggle(document.getElementById('theme-toggle'));

  await loadPeople();

  weekPicker = initWeekPicker({
    selectEl: document.getElementById('week-select'),
    labelEl: null,
    prevBtn: document.getElementById('week-prev'),
    nextBtn: document.getElementById('week-next'),
    onChange: loadTasks,
  });

  if (typeof ScheduleImport !== 'undefined') {
    const fileInput = document.getElementById('schedule-file-input');
    ScheduleImport.bindFileButton(
      document.getElementById('btn-import-schedule'),
      fileInput,
      importScheduleFile
    );
    ScheduleImport.bindDropImport({
      enabled: () => Boolean(getSelectedPerson()),
      onFile: importScheduleFile,
    });
  }

  if (document.fonts?.ready) {
    document.fonts.ready.then(() => refreshTextareaHeights()).catch(() => {});
  }
  window.addEventListener('resize', () => refreshTextareaHeights());

  if (getSelectedPerson()) {
    await loadTasks();
  } else {
    render();
  }
})();

// ── Спасибо от сотрудника к сотруднику + случайное поздравление ──
(function () {
  const MAX_LENGTH = 280;
  const QUICK_PHRASES = [
    'Спасибо за помощь!',
    'Выручил(а) в срок',
    'Спасибо за дельный совет',
    'Отличная работа',
    'Спасибо, что объяснил(а)',
  ];

  const els = {
    open: document.getElementById('btn-thanks'),
    dialog: document.getElementById('thanks-dialog'),
    form: document.getElementById('thanks-form'),
    from: document.getElementById('thanks-from'),
    to: document.getElementById('thanks-to'),
    toList: document.getElementById('thanks-to-list'),
    chips: document.getElementById('thanks-chips'),
    message: document.getElementById('thanks-message'),
    counter: document.getElementById('thanks-counter'),
    error: document.getElementById('thanks-error'),
    close: document.getElementById('thanks-close'),
    send: document.getElementById('thanks-send'),
    anon: document.getElementById('thanks-anon'),
    greetingBtn: document.getElementById('btn-greeting'),
    greetingDialog: document.getElementById('greeting-dialog'),
    greetingCard: document.getElementById('greeting-card'),
    greetingText: document.getElementById('greeting-text'),
    greetingTo: document.getElementById('greeting-to'),
    greetingNext: document.getElementById('greeting-next'),
    greetingClose: document.getElementById('greeting-close'),
  };
  if (!els.dialog || !els.greetingDialog) return;


  function me() {
    return document.getElementById('person-select')?.value.trim() || '';
  }

  function showError(text) {
    els.error.textContent = text || '';
    els.error.classList.toggle('hidden', !text);
  }

  function updateCounter() {
    els.counter.textContent = `${els.message.value.length} / ${MAX_LENGTH}`;
  }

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

  function fillRecipientSuggestions() {
    els.toList.replaceChildren();
    (typeof people !== 'undefined' ? people : [])
      .filter((person) => person.name !== els.from.value)
      .forEach((person) => {
        const option = document.createElement('option');
        option.value = person.name;
        els.toList.appendChild(option);
      });
  }

  function fillRecipients() {
    fillSelect(els.from, '— Выберите себя —', me(), '');
    els.to.value = '';
    fillRecipientSuggestions();
  }

  function fillChips() {
    els.chips.replaceChildren();
    QUICK_PHRASES.forEach((phrase) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'thanks-chip';
      chip.textContent = phrase;
      chip.addEventListener('click', () => {
        els.message.value = phrase;
        updateCounter();
        els.message.focus();
      });
      els.chips.appendChild(chip);
    });
  }

  async function openThanks() {
    showError('');
    fillRecipients();
    els.message.value = '';
    els.anon.checked = false;
    updateCounter();
    els.send.textContent = 'Отправить пожалуйста';
    els.send.disabled = false;
    els.dialog.showModal();
  }

  async function submitThanks(event) {
    event.preventDefault();
    showError('');
    els.send.disabled = true;
    try {
      await api('/api/thanks', {
        method: 'POST',
        body: JSON.stringify({ from_fio: els.from.value, to_fio: els.to.value.trim(), message: els.message.value, anonymous: els.anon.checked }),
      });
      els.message.value = '';
      els.to.value = '';
      updateCounter();
      els.send.textContent = 'Отправлено ✓';
      els.send.classList.add('thanks-sent');
      window.setTimeout(() => {
        els.send.textContent = 'Отправить пожалуйста';
        els.send.classList.remove('thanks-sent');
        els.send.disabled = false;
      }, 1600);
    } catch (error) {
      showError(error.message);
      els.send.disabled = false;
    }
  }

  let lastGreetingId = 0;

  function showGreeting(text, to) {
    els.greetingTo.textContent = to ? `Для: ${to}` : 'Для всей команды';
    els.greetingText.textContent = text;
    els.greetingCard.classList.remove('greeting-card--in');
    void els.greetingCard.offsetWidth;
    els.greetingCard.classList.add('greeting-card--in');
  }

  async function nextGreeting() {
    let row = null;
    try {
      row = await api(`/api/thanks/random?exclude=${lastGreetingId}`);
      // единственное сообщение в базе: показываем его же снова
      if (!row && lastGreetingId) row = await api('/api/thanks/random?exclude=0');
    } catch (_) {
      row = null;
    }
    if (row && row.message) {
      lastGreetingId = row.id;
      showGreeting(row.message, row.to_fio || '');
      els.greetingNext.classList.remove('hidden');
      return;
    }
    lastGreetingId = 0;
    showGreeting('Пока никто никого не поблагодарил. Скажите коллеге «пожалуйста» первым — и здесь появятся тёплые слова.', '');
    els.greetingTo.textContent = '';
    els.greetingNext.classList.add('hidden');
  }

  function openGreeting() {
    if (!els.greetingDialog.open) els.greetingDialog.showModal();
    nextGreeting();
  }

  // Состояние кнопки зависит от выбранного сотрудника — вызывается из updatePersonUi.
  fillChips();
  els.open.addEventListener('click', openThanks);
  els.close.addEventListener('click', () => els.dialog.close());
  els.form.addEventListener('submit', submitThanks);
  els.from.addEventListener('change', () => {
    fillRecipientSuggestions();
  });
  els.message.addEventListener('input', updateCounter);
  els.greetingBtn.addEventListener('click', openGreeting);
  els.greetingNext.addEventListener('click', nextGreeting);
  els.greetingClose.addEventListener('click', () => els.greetingDialog.close());
  [els.dialog, els.greetingDialog].forEach((dialog) => {
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });
  });

  // Инструкция при первом заходе: огромная красная стрелка на кнопки.
  // Ключ v2: у тех, кто видел старую подсказку, показывается снова.
  const HINT_KEY = 'timesheet-thanks-hint-v2';
  const ARROW_SVG = `<svg viewBox="0 0 100 140" aria-hidden="true">
    <path d="M50 4 L96 62 H68 V136 H32 V62 H4 Z" fill="#e0243a" stroke="#fff" stroke-width="5" stroke-linejoin="round"/>
  </svg>`;
  const HINT_STEPS = [
    {
      target: () => els.open,
      place: 'below',
      title: 'Скажите коллеге «Пожалуйста»',
      text: 'Нажмите эту кнопку, выберите кому и напишите пару слов. Можно отправить анонимно.',
      button: 'Дальше',
    },
    {
      target: () => document.getElementById('btn-greeting'),
      place: 'above',
      title: 'Читайте тёплые слова',
      text: 'Ёлка показывает случайное пожелание от коллег. Нажимайте «Ещё одно» — каждый раз новое.',
      button: 'Понятно',
    },
  ];

  let hintLayer = null;
  let hintStep = 0;

  function hintDone() {
    try {
      localStorage.setItem(HINT_KEY, '1');
    } catch (_) {
      /* ignore */
    }
    hintLayer?.remove();
    hintLayer = null;
    window.removeEventListener('resize', layoutHint);
    document.removeEventListener('keydown', hintKey);
  }

  function hintKey(event) {
    if (event.key === 'Escape') hintDone();
  }

  function layoutHint() {
    if (!hintLayer) return;
    const step = HINT_STEPS[hintStep];
    const target = step.target();
    if (!target) return hintDone();
    const rect = target.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const spot = hintLayer.querySelector('.thanks-tour__spot');
    const arrow = hintLayer.querySelector('.thanks-tour__arrow');
    const bubble = hintLayer.querySelector('.thanks-tour__bubble');
    const pad = 6;

    spot.style.left = `${rect.left - pad}px`;
    spot.style.top = `${rect.top - pad}px`;
    spot.style.width = `${rect.width + pad * 2}px`;
    spot.style.height = `${rect.height + pad * 2}px`;
    spot.style.borderRadius = `${Math.min(rect.width, rect.height) / 2 + pad}px`;

    const arrowW = Math.min(110, vw * 0.22);
    const arrowH = arrowW * 1.4;
    arrow.style.width = `${arrowW}px`;
    arrow.style.height = `${arrowH}px`;
    const centerX = rect.left + rect.width / 2;
    arrow.style.left = `${Math.min(Math.max(centerX - arrowW / 2, 8), vw - arrowW - 8)}px`;

    const bubbleW = Math.min(320, vw - 24);
    bubble.style.width = `${bubbleW}px`;
    const bubbleLeft = Math.min(Math.max(centerX - bubbleW / 2, 12), vw - bubbleW - 12);
    bubble.style.left = `${bubbleLeft}px`;

    arrow.classList.toggle('thanks-tour__arrow--down', step.place === 'above');
    if (step.place === 'below') {
      const arrowTop = rect.bottom + pad + 4;
      arrow.style.top = `${arrowTop}px`;
      arrow.style.bottom = 'auto';
      bubble.style.top = `${arrowTop + arrowH + 6}px`;
      bubble.style.bottom = 'auto';
    } else {
      const arrowBottom = vh - rect.top + pad + 4;
      arrow.style.bottom = `${arrowBottom}px`;
      arrow.style.top = 'auto';
      bubble.style.bottom = `${arrowBottom + arrowH + 6}px`;
      bubble.style.top = 'auto';
    }
  }

  function renderHintStep() {
    const step = HINT_STEPS[hintStep];
    hintLayer.querySelector('.thanks-tour__title').textContent = step.title;
    hintLayer.querySelector('.thanks-tour__text').textContent = step.text;
    hintLayer.querySelector('.thanks-tour__count').textContent = `${hintStep + 1} из ${HINT_STEPS.length}`;
    hintLayer.querySelector('.thanks-tour__next').textContent = step.button;
    // перезапускаем анимацию появления стрелки
    const arrow = hintLayer.querySelector('.thanks-tour__arrow');
    arrow.classList.remove('thanks-tour__arrow--in');
    void arrow.offsetWidth;
    arrow.classList.add('thanks-tour__arrow--in');
    layoutHint();
  }

  function showThanksHint() {
    try {
      if (localStorage.getItem(HINT_KEY)) return;
    } catch (_) {
      return;
    }
    if (hintLayer || !els.open || !document.getElementById('btn-greeting')) return;
    hintLayer = document.createElement('div');
    hintLayer.className = 'thanks-tour';
    hintLayer.setAttribute('role', 'dialog');
    hintLayer.setAttribute('aria-label', 'Инструкция: как сказать «Пожалуйста»');
    hintLayer.innerHTML = `
      <div class="thanks-tour__spot"></div>
      <div class="thanks-tour__arrow">${ARROW_SVG}</div>
      <div class="thanks-tour__bubble">
        <p class="thanks-dialog__kicker">Новое в табеле · <span class="thanks-tour__count"></span></p>
        <p class="thanks-tour__title"></p>
        <p class="thanks-tour__text"></p>
        <div class="thanks-tour__actions">
          <button type="button" class="btn btn--ghost btn--small thanks-tour__skip">Пропустить</button>
          <button type="button" class="btn btn--primary btn--small thanks-tour__next"></button>
        </div>
      </div>`;
    document.body.appendChild(hintLayer);
    hintStep = 0;
    hintLayer.querySelector('.thanks-tour__skip').addEventListener('click', hintDone);
    hintLayer.querySelector('.thanks-tour__next').addEventListener('click', () => {
      if (hintStep >= HINT_STEPS.length - 1) return hintDone();
      hintStep += 1;
      renderHintStep();
    });
    window.addEventListener('resize', layoutHint);
    document.addEventListener('keydown', hintKey);
    renderHintStep();
  }

  // для подсказки снежка: тур «Пожалуйста» ещё впереди или идёт сейчас
  window.thanksHintPending = () => {
    if (hintLayer) return true;
    try {
      return !localStorage.getItem(HINT_KEY) && Boolean(els.open && document.getElementById('btn-greeting'));
    } catch (_) {
      return false;
    }
  };

  // не перекрываем новогоднее приветствие (оно появляется с задержкой) и открытые окна
  function onboardingBusy() {
    const introPending = typeof window.holidayIntroPending === 'function'
      ? window.holidayIntroPending()
      : Boolean(document.getElementById('holiday-intro'));
    return introPending || Boolean(document.querySelector('dialog[open], .tour-overlay, #holiday-settings'));
  }
  (function waitForIntro() {
    if (onboardingBusy()) {
      window.setTimeout(waitForIntro, 1000);
      return;
    }
    showThanksHint();
  })();
})();
