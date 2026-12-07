const usersListEl = document.getElementById('users-list');
const userSectionTemplate = document.getElementById('user-section-template');
const completionItemTemplate = document.getElementById('completion-item-template');
const managePersonTemplate = document.getElementById('manage-person-template');
const rowViewTemplate = document.getElementById('row-view-template');
const rowProjectViewTemplate = document.getElementById('row-project-view-template');
const adminTitle = document.getElementById('admin-title');
const adminSubtitle = document.getElementById('admin-subtitle');
const panelView = document.getElementById('panel-view');
const panelManage = document.getElementById('panel-manage');
const toolbarView = document.getElementById('toolbar-view');
const emptyHint = document.getElementById('empty-hint');
const userBadge = document.getElementById('user-badge');
const taskCountEl = document.getElementById('task-count');
const searchInput = document.getElementById('search');
const completionListEl = document.getElementById('completion-list');
const completionSummaryEl = document.getElementById('completion-summary');
const managePeopleListEl = document.getElementById('manage-people-list');
const addPersonForm = document.getElementById('add-person-form');
const newPersonNameInput = document.getElementById('new-person-name');
const btnShowAll = document.getElementById('btn-show-all');
const btnHideAll = document.getElementById('btn-hide-all');
const btnExpandAll = document.getElementById('btn-expand-all');
const btnCollapseAll = document.getElementById('btn-collapse-all');
const usersListToolbar = document.getElementById('users-list-toolbar');
const settingAllowProjectTasks = document.getElementById('setting-allow-project-tasks');
const projectModalOverlay = document.getElementById('project-modal-overlay');
const projectNameInput = document.getElementById('project-name-input');
const btnProjectCancel = document.getElementById('btn-project-cancel');
const btnProjectApply = document.getElementById('btn-project-apply');

let rows = [];
let completion = null;
let weekPicker = null;
let categories = [];
let taskNameTemplates = [];
let adminMode = 'view';
let sectionsCollapsed = false;
/** @type {Set<string>} hidden person names — empty set means all visible */
let hiddenPeople = new Set();

const ALLOW_PROJECT_TASKS_KEY = 'admin-allow-project-tasks';
let allowProjectTasks = localStorage.getItem(ALLOW_PROJECT_TASKS_KEY) === '1';
let projectModalPerson = null;

const ADMIN_MODE_COPY = {
  view: {
    title: 'Просмотр',
    subtitle: '40 ч = проект + админ. задачи сотрудника. Вы — итоговое наименование и статус',
  },
  manage: {
    title: 'Управление',
    subtitle: 'Сотрудники и категории отчётных задач',
  },
};

function setAdminMode(mode) {
  adminMode = mode;
  document.querySelectorAll('.admin-tabs__btn').forEach((btn) => {
    btn.classList.toggle('admin-tabs__btn--active', btn.dataset.mode === mode);
  });
  panelView.classList.toggle('hidden', mode !== 'view');
  panelManage.classList.toggle('hidden', mode !== 'manage');
  toolbarView.classList.toggle('hidden', mode !== 'view');
  usersListToolbar.classList.toggle('hidden', mode !== 'view');
  usersListEl.classList.toggle('hidden', mode !== 'view');
  emptyHint.classList.toggle('hidden', mode !== 'view' || rows.length > 0 || hiddenPeople.size > 0);
  adminTitle.textContent = ADMIN_MODE_COPY[mode].title;
  adminSubtitle.textContent = ADMIN_MODE_COPY[mode].subtitle;
  if (mode === 'manage') {
    renderManagePeople();
    api('/api/categories').then((cats) => {
      categories = cats;
      renderCategoryList(categories);
    });
    api('/api/task-name-templates').then((templates) => {
      taskNameTemplates = templates;
      renderTaskNameTemplateList(taskNameTemplates);
    });
    loadProblemReports();
    loadThanks();
  } else {
    renderCompletion();
    render();
  }
}

const saveTaskDebounced = debounceByKey(async (taskId, payload) => {
  try {
    await api(`/api/tasks/${taskId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    weekPicker?.refreshWeeksList();
    if (weekPicker && adminMode === 'view') {
      completion = await api(`/api/completion?week=${encodeURIComponent(weekPicker.getWeek())}`);
      renderCompletion();
      render();
    }
  } catch (error) {
    alert(`Ошибка сохранения: ${error.message}`);
  }
}, 400);

function isPersonVisible(name) {
  return !hiddenPeople.has(name);
}

function showAllPeople() {
  hiddenPeople.clear();
  renderCompletion();
  render();
}

function hideAllPeople() {
  hiddenPeople.clear();
  (completion?.people || []).forEach((person) => hiddenPeople.add(person.name));
  renderCompletion();
  render();
}

function togglePersonVisibility(name) {
  if (hiddenPeople.has(name)) {
    hiddenPeople.delete(name);
  } else {
    hiddenPeople.add(name);
  }
  renderCompletion();
  render();
}

function scrollToPerson(person) {
  const key = String(person.id || person.name);
  const wasHidden = !isPersonVisible(person.name);
  if (wasHidden) {
    hiddenPeople.delete(person.name);
    renderCompletion();
    render();
  }

  requestAnimationFrame(() => {
    const section = [...usersListEl.querySelectorAll('.user-section')]
      .find((el) => el.dataset.personId === key);
    if (!section) return;

    section.classList.remove('user-section--collapsed');

    // pinned area = sticky chrome + sticky "Кто заполнил" panel (its CSS top is the chrome height)
    let pinnedHeight = 0;
    if (!panelView.classList.contains('hidden')) {
      const panelStyle = getComputedStyle(panelView);
      const panelTop = panelStyle.position === 'sticky' ? parseFloat(panelStyle.top) || 0 : 0;
      pinnedHeight = panelTop + panelView.offsetHeight;
    }
    const targetTop = section.getBoundingClientRect().top + window.scrollY - pinnedHeight - 12;
    window.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });

    section.classList.remove('user-section--flash');
    // restart the animation even if it's still playing from a previous click
    void section.offsetWidth;
    section.classList.add('user-section--flash');
    setTimeout(() => section.classList.remove('user-section--flash'), 1200);
  });
}

function matchesSearch(row, personName, query) {
  if (!query) return true;
  const haystack = [
    personName,
    row.task,
    row.final_task,
    row.category,
    statusLabel(row.status),
    row.comment,
    row.owner_username,
  ].join(' ').toLowerCase();
  return haystack.includes(query.toLowerCase());
}

function buildGroups() {
  const byFio = new Map();

  (completion?.people || []).forEach((person) => {
    byFio.set(person.name, { person, tasks: [] });
  });

  rows.forEach((row) => {
    const key = byFio.has(row.fio)
      ? row.fio
      : [...byFio.keys()].find((name) => name.startsWith(row.fio) || row.fio.startsWith(name.split(' ')[0]));

    if (key && byFio.has(key)) {
      byFio.get(key).tasks.push(row);
    }
  });

  return [...byFio.values()].sort((a, b) => a.person.name.localeCompare(b.person.name, 'ru'));
}

function visiblePeopleCount() {
  const total = completion?.people?.length || 0;
  const hidden = hiddenPeople.size;
  return Math.max(0, total - hidden);
}

function renderCompletion() {
  completionListEl.replaceChildren();
  if (!completion) return;

  const shown = visiblePeopleCount();
  completionSummaryEl.textContent =
    `Заполнили ${completion.filled_count} из ${completion.total} · не заполнили ${completion.missing_count} · показано ${shown} из ${completion.total}`;

  btnShowAll.disabled = hiddenPeople.size === 0;
  btnHideAll.disabled = hiddenPeople.size === completion.people.length;

  completion.people.forEach((person) => {
    const item = completionItemTemplate.content.cloneNode(true).querySelector('.completion-item');
    const checkboxEl = item.querySelector('.completion-item__checkbox');
    const statusEl = item.querySelector('.completion-item__status');
    const nameEl = item.querySelector('.completion-item__name');
    const metaEl = item.querySelector('.completion-item__meta');
    const visible = isPersonVisible(person.name);

    item.classList.toggle('completion-item--filled', person.filled);
    item.classList.toggle('completion-item--missing', !person.filled);
    item.classList.toggle('completion-item--active', visible);
    item.classList.toggle('completion-item--hidden', !visible);
    item.setAttribute('aria-pressed', visible ? 'true' : 'false');

    checkboxEl.checked = visible;
    checkboxEl.title = visible ? 'Скрыть из списка' : 'Показать в списке';

    statusEl.textContent = person.filled ? '✓' : '—';
    nameEl.textContent = person.name;
    nameEl.title = person.name;

    const meta = `${formatHours(person.total_hours)} / ${person.hours_norm} ч`;
    metaEl.textContent = visible ? meta : 'Скрыт';
    metaEl.title = metaEl.textContent;

    checkboxEl.addEventListener('click', (e) => e.stopPropagation());
    checkboxEl.addEventListener('change', () => {
      togglePersonVisibility(person.name);
    });

    item.addEventListener('click', () => {
      scrollToPerson(person);
    });

    completionListEl.appendChild(item);
  });
}

function renderManagePeople() {
  managePeopleListEl.replaceChildren();
  if (!completion?.people?.length) {
    managePeopleListEl.textContent = 'Сотрудники не добавлены';
    return;
  }

  completion.people.forEach((person) => {
    const row = managePersonTemplate.content.cloneNode(true).querySelector('.manage-person');
    row.querySelector('.manage-person__name').textContent = person.name;
    row.querySelector('.manage-person__remove').addEventListener('click', async () => {
      if (!confirm(`Удалить «${person.name}» из списка?`)) return;
      try {
        await api(`/api/people/${person.id}`, { method: 'DELETE' });
        hiddenPeople.delete(person.name);
        await loadData();
        renderManagePeople();
      } catch (error) {
        alert(`Ошибка: ${error.message}`);
      }
    });
    managePeopleListEl.appendChild(row);
  });
}

function bindTaskRowInputs(row, tr) {
  tr.querySelectorAll('.cell-input, .cell-select').forEach((input) => {
    if (input.tagName === 'TEXTAREA') {
      autoGrowTextarea(input);
      input.addEventListener('input', () => autoGrowTextarea(input));
    }
    input.addEventListener('input', () => onCellChange(row.id, input, tr));
    input.addEventListener('change', () => onCellChange(row.id, input, tr));
  });
}

function renderProjectRowView(row, index, tbody) {
  const tr = rowProjectViewTemplate.content.cloneNode(true).querySelector('tr');
  tr.dataset.id = row.id;
  fillRowDragAndNum(tr, index);
  tr.querySelector('.project-task-name').textContent = row.task || 'Проектные задачи';

  tr.querySelectorAll('.cell-input[data-field]').forEach((input) => {
    const field = input.dataset.field;
    if (DAYS.includes(field)) {
      input.value = formatHours(parseHours(row[field]));
    }
  });

  tr.querySelector('.row-total').textContent = formatHours(rowTotal(row));
  tbody.appendChild(tr);
  bindTaskRowInputs(row, tr);
  bindAdminRowReorder(tr);
}

function applyAdminSectionOrder(orderedIds) {
  if (!orderedIds.length) return;
  const byId = new Map(rows.map((row) => [row.id, row]));
  const reordered = orderedIds.map((id) => byId.get(id)).filter(Boolean);
  if (!reordered.length) return;
  reordered.forEach((row, index) => {
    row.sort_order = index;
  });

  const personName = reordered[0].fio;
  const isProject = Boolean(reordered[0].is_project);
  const otherPeople = rows.filter((row) => row.fio !== personName);
  const samePersonOtherType = rows.filter(
    (row) => row.fio === personName && Boolean(row.is_project) !== isProject
  );
  rows = [
    ...otherPeople,
    ...(isProject ? reordered : samePersonOtherType),
    ...(isProject ? samePersonOtherType : reordered),
  ];
}

function bindAdminRowReorder(tr) {
  bindRowDragReorder(tr, {
    canDropOn: (dragging, target) => {
      const dragTask = rows.find((row) => String(row.id) === dragging.dataset.id);
      const targetTask = rows.find((row) => String(row.id) === target.dataset.id);
      return (
        Boolean(dragTask?.is_project) === Boolean(targetTask?.is_project) &&
        dragTask?.fio === targetTask?.fio
      );
    },
    getOrderedIds: (body, dragging) => {
      const dragTask = rows.find((row) => String(row.id) === dragging.dataset.id);
      const wantProject = Boolean(dragTask?.is_project);
      return [...body.querySelectorAll('tr[data-id]')]
        .map((row) => Number(row.dataset.id))
        .filter((id) => {
          const task = rows.find((item) => item.id === id);
          return task && Boolean(task.is_project) === wantProject;
        });
    },
    applyLocalOrder: (orderedIds) => applyAdminSectionOrder(orderedIds),
    persistOrder: persistTaskOrder,
  });
}

function renderTaskRowView(row, index, tbody) {
  const tr = rowViewTemplate.content.cloneNode(true).querySelector('tr');
  tr.dataset.id = row.id;
  fillRowDragAndNum(tr, index);
  applyRowStatusClass(tr, row.status || 'new');

  const categoryTd = tr.querySelector('.col-category');
  categoryTd.classList.remove('cell-text');
  if (row.is_project) {
    const nameArea = document.createElement('textarea');
    nameArea.className = 'cell-input';
    nameArea.dataset.field = 'category';
    nameArea.rows = 1;
    nameArea.placeholder = 'Название проекта';
    nameArea.value = row.category || '';
    categoryTd.replaceChildren(nameArea);
  } else {
    const categorySelect = document.createElement('select');
    categorySelect.className = 'cell-select';
    categorySelect.dataset.field = 'category';
    populateCategorySelect(categorySelect, categories, row.category || '');
    categoryTd.replaceChildren(categorySelect);
  }

  const finalInput = tr.querySelector('[data-field="final_task"]');
  finalInput.value = row.final_task || '';

  const statusSelect = tr.querySelector('[data-field="status"]');
  populateStatusSelect(statusSelect, row.status || 'new');

  tr.querySelectorAll('.cell-input[data-field]').forEach((input) => {
    const field = input.dataset.field;
    if (field === 'task' || field === 'comment' || field === 'final_task') {
      input.value = row[field] || '';
    } else if (DAYS.includes(field)) {
      input.value = formatHours(parseHours(row[field]));
    }
  });

  tr.querySelector('.row-total').textContent = formatHours(rowTotal(row));

  tr.querySelector('.btn-transfer').addEventListener('click', async () => {
    try {
      const updated = await api(`/api/tasks/${row.id}/transfer`, { method: 'POST' });
      Object.assign(row, updated);
      finalInput.value = row.final_task || '';
      autoGrowTextarea(finalInput);
      populateStatusSelect(statusSelect, row.status);
      applyRowStatusClass(tr, row.status);
    } catch (error) {
      alert(`Ошибка переноса: ${error.message}`);
    }
  });

  const actions = tr.querySelector('.col-actions');
  const deleteBtn = tr.querySelector('.btn-delete');
  const convertBtn = document.createElement('button');
  convertBtn.type = 'button';
  convertBtn.className = 'btn-icon btn-convert-type';
  const toProject = !isProjectRow(row);
  convertBtn.dataset.target = toProject ? 'project' : 'admin';
  convertBtn.title = toProject ? 'Сделать проектной' : 'Сделать административной';
  convertBtn.setAttribute('aria-label', convertBtn.title);
  convertBtn.textContent = toProject ? 'П' : 'А';
  convertBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (row.is_project && !row.project_editable) {
      alert('Эту проектную строку нельзя менять');
      return;
    }
    const nextProject = !isProjectRow(row);
    const label = nextProject ? 'проектную' : 'административную';
    if (!confirm(`Перевести задачу в ${label}?`)) return;
    saveTaskDebounced.cancel(row.id);
    const payload = buildTypeConversionPayload(row, nextProject, categories, 'Административные задачи');
    try {
      const updated = await api(`/api/tasks/${row.id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      Object.assign(row, updated);
      completion = await api(`/api/completion?week=${encodeURIComponent(weekPicker.getWeek())}`);
      renderCompletion();
      render();
    } catch (error) {
      alert(`Ошибка смены типа: ${error.message}`);
    }
  });

  if (actions) {
    const keep = [];
    if (deleteBtn) keep.push(deleteBtn);
    actions.replaceChildren(convertBtn, ...keep);
  }

  if (deleteBtn) {
    deleteBtn.addEventListener('click', async () => {
      if (!confirm('Удалить задачу?')) return;
      saveTaskDebounced.cancel(row.id);
      try {
        await api(`/api/tasks/${row.id}`, { method: 'DELETE' });
        rows = rows.filter((item) => item.id !== row.id);
        completion = await api(`/api/completion?week=${encodeURIComponent(weekPicker.getWeek())}`);
        renderCompletion();
        render();
      } catch (error) {
        alert(`Ошибка удаления: ${error.message}`);
      }
    });
  }

  tbody.appendChild(tr);
  bindTaskRowInputs(row, tr);
  bindAdminRowReorder(tr);
}

function sumPersonDayTotals(tasks) {
  const dayTotals = Object.fromEntries(DAYS.map((d) => [d, 0]));
  tasks.forEach((row) => {
    DAYS.forEach((day) => {
      dayTotals[day] += parseHours(row[day]);
    });
  });
  return dayTotals;
}

function applyPersonSectionTotals(section, tasks) {
  if (!section) return;
  const dayTotals = sumPersonDayTotals(tasks);
  const table = section.querySelector('.task-table');
  if (!table) return;
  DAYS.forEach((day) => {
    const el = table.querySelector(`tfoot .day-total[data-day="${day}"]`);
    if (el) el.textContent = formatHours(dayTotals[day]);
  });
  const grand = table.querySelector('tfoot .user-section__grand-total');
  if (grand) {
    grand.textContent = formatHours(DAYS.reduce((sum, day) => sum + dayTotals[day], 0));
  }
}

function renderUserSection(group, query) {
  const section = userSectionTemplate.content.cloneNode(true).querySelector('.user-section');
  const visibleTasks = group.tasks.filter((row) => matchesSearch(row, group.person.name, query));
  const projectTasks = visibleTasks.filter(isProjectRow);
  const customTasks = visibleTasks.filter((row) => !isProjectRow(row));
  const customHours = customTasks.reduce((sum, row) => sum + rowTotal(row), 0);
  const person = group.person;
  const tableTasks = [...projectTasks, ...customTasks];

  section.dataset.personId = person.id || person.name;
  section.dataset.personName = person.name;
  section.querySelector('.user-section__name').textContent = person.name;

  const normParts = [
    `Проект ${formatHours(person.project_hours || 0)} ч`,
    `задачи ${formatHours(person.report_hours || 0)} ч`,
    `${formatHours(person.total_hours || 0)} / ${person.hours_norm || 40} ч`,
  ];
  const metaParts = [normParts.join(' · '), `${customTasks.length} задач`, `${formatHours(customHours)} ч`];
  if (person.filled === false) metaParts.push('не заполнено');
  section.querySelector('.user-section__meta').textContent = metaParts.join(' · ');

  const tbody = section.querySelector('.user-task-body');
  const emptyEl = section.querySelector('.user-section__empty');
  const tableWrap = section.querySelector('.table-wrap');

  if (tableTasks.length === 0) {
    tableWrap.classList.add('hidden');
    emptyEl.classList.remove('hidden');
  } else {
    const lockedProjectTasks = projectTasks.filter((row) => !row.project_editable);
    const editableProjectTasks = projectTasks.filter((row) => row.project_editable);
    let index = 0;
    lockedProjectTasks.forEach((row) => {
      renderProjectRowView(row, index, tbody);
      index += 1;
    });
    editableProjectTasks.forEach((row) => {
      renderTaskRowView(row, index, tbody);
      index += 1;
    });
    customTasks.forEach((row) => {
      renderTaskRowView(row, index, tbody);
      index += 1;
    });
    applyPersonSectionTotals(section, tableTasks);
  }

  const headerEl = section.querySelector('.user-section__header');
  const toggleCollapse = () => {
    section.classList.toggle('user-section--collapsed');
    if (!section.classList.contains('user-section--collapsed')) {
      // the section was laid out with display:none while collapsed, so
      // scrollHeight read as 0 back when rows were bound — recompute now
      // that it's actually visible.
      section.querySelectorAll('textarea.cell-input').forEach((el) => autoGrowTextarea(el));
      refreshTextareaHeights(section);
    }
  };
  headerEl.addEventListener('click', (e) => {
    if (e.target.closest('.user-section__add-task')) return;
    toggleCollapse();
  });
  headerEl.addEventListener('keydown', (e) => {
    if (e.target.closest('.user-section__add-task')) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleCollapse();
    }
  });

  section.querySelector('.user-section__add-task').addEventListener('click', async (e) => {
    e.stopPropagation();
    const week = weekPicker.getWeek();
    try {
      const created = await api(`/api/tasks?week=${week}`, {
        method: 'POST',
        body: JSON.stringify(emptyTask(person.name, week)),
      });
      rows.push(created);
      render();
      weekPicker.refreshWeeksList();
      const newRow = usersListEl.querySelector(`tr[data-id="${created.id}"] [data-field="task"]`);
      if (newRow) newRow.focus();
    } catch (error) {
      alert(`Ошибка создания: ${error.message}`);
    }
  });

  const addProjectBtn = section.querySelector('.user-section__add-project');
  addProjectBtn.classList.toggle('hidden', !allowProjectTasks);
  addProjectBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openProjectModal(person.name);
  });

  if (sectionsCollapsed) {
    section.classList.add('user-section--collapsed');
  }

  return section;
}

function render() {
  if (adminMode !== 'view') return;

  const query = searchInput.value.trim();
  const groups = buildGroups().filter((group) => {
    if (!isPersonVisible(group.person.name)) return false;

    if (!query) {
      return group.tasks.length > 0 || completion?.people?.some((p) => p.name === group.person.name);
    }

    return matchesSearch({ task: '', comment: '', owner_username: '' }, group.person.name, query)
      || group.tasks.some((row) => matchesSearch(row, group.person.name, query));
  });

  usersListEl.replaceChildren();

  let visibleTasks = 0;
  groups.forEach((group) => {
    const visible = group.tasks.filter((row) => matchesSearch(row, group.person.name, query));
    if (query && visible.length === 0 && !group.person.name.toLowerCase().includes(query.toLowerCase())) return;
    visibleTasks += visible.length;
    usersListEl.appendChild(renderUserSection(group, query));
  });

  // rows above were bound while still detached from the document, so any
  // auto-grow computed off scrollHeight there always read 0 — recompute
  // now that everything is actually laid out (skips collapsed sections,
  // which stay display:none until toggleCollapse expands them).
  refreshTextareaHeights(usersListEl);

  emptyHint.classList.toggle('hidden', groups.length > 0);
  emptyHint.textContent = rows.length > 0 || hiddenPeople.size > 0
    ? 'Никого не показано — нажмите «Показать все»'
    : 'Задач пока нет';

  const shownPeople = visiblePeopleCount();
  taskCountEl.textContent = query
    ? `Найдено: ${visibleTasks} задач · ${groups.length} сотрудников`
    : `${rows.length} задач · показано ${shownPeople} из ${completion?.total || 0}`;
}

function onCellChange(taskId, input, tr) {
  const row = rows.find((item) => item.id === taskId);
  if (!row) return;

  const field = input.dataset.field;
  if (DAYS.includes(field)) {
    row[field] = parseHours(input.value);
    input.value = formatHours(row[field]);
    tr.querySelector('.row-total').textContent = formatHours(rowTotal(row));
    const section = tr.closest('.user-section');
    if (section) {
      const personTasks = rows.filter((item) => item.fio === row.fio);
      applyPersonSectionTotals(section, personTasks);
    }
  } else {
    row[field] = input.value;
  }

  if (field === 'status') {
    applyRowStatusClass(tr, row.status);
  }

  saveTaskDebounced(taskId, taskPayload(row));
}

async function loadData(refreshCompletion = true) {
  const week = weekPicker.getWeek();
  const requests = [
    api(`/api/tasks?week=${encodeURIComponent(week)}`).then(unwrapTasksResponse),
    api(`/api/completion?week=${encodeURIComponent(week)}`),
    api('/api/categories'),
  ];

  const results = await Promise.all(requests);
  rows = results[0].tasks;
  completion = results[1];
  categories = results[2];
  hiddenPeople = new Set(
    [...hiddenPeople].filter((name) => completion.people.some((p) => p.name === name))
  );

  if (refreshCompletion) {
    renderCompletion();
    if (adminMode === 'manage') {
      renderManagePeople();
    }
  }
  render();
}

function renderCategoryList(items) {
  const el = document.getElementById('category-list');
  if (!el) return;
  el.replaceChildren();
  if (!items.length) {
    el.textContent = 'Категории не заданы';
    return;
  }
  items.forEach((item) => {
    const chip = document.createElement('span');
    chip.className = 'project-chip project-chip--category';
    chip.textContent = item.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.addEventListener('click', async () => {
      if (!confirm(`Удалить категорию «${item.name}»?`)) return;
      await api(`/api/categories/${item.id}`, { method: 'DELETE' });
      categories = await api('/api/categories');
      renderCategoryList(categories);
    });
    chip.appendChild(remove);
    el.appendChild(chip);
  });
}

addPersonForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = newPersonNameInput.value.trim();
  if (!name) return;
  try {
    await api('/api/people', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    newPersonNameInput.value = '';
    await loadData();
    if (adminMode === 'manage') renderManagePeople();
  } catch (error) {
    alert(`Ошибка: ${error.message}`);
  }
});

document.getElementById('add-category-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = document.getElementById('new-category-name').value.trim();
  if (!name) return;
  try {
    await api('/api/categories', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    document.getElementById('new-category-name').value = '';
    categories = await api('/api/categories');
    renderCategoryList(categories);
  } catch (error) {
    alert(`Ошибка: ${error.message}`);
  }
});

function renderTaskNameTemplateList(items) {
  const el = document.getElementById('task-name-template-list');
  if (!el) return;
  el.replaceChildren();
  if (!items.length) {
    el.textContent = 'Типовые названия не заданы';
    return;
  }
  items.forEach((item) => {
    const chip = document.createElement('span');
    chip.className = 'project-chip project-chip--category';
    chip.textContent = item.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.addEventListener('click', async () => {
      if (!confirm(`Удалить «${item.name}» из списка типовых названий?`)) return;
      await api(`/api/task-name-templates/${item.id}`, { method: 'DELETE' });
      taskNameTemplates = await api('/api/task-name-templates');
      renderTaskNameTemplateList(taskNameTemplates);
    });
    chip.appendChild(remove);
    el.appendChild(chip);
  });
}

async function loadThanks() {
  const el = document.getElementById('thanks-list');
  if (!el) return;
  el.textContent = 'Загрузка…';
  try {
    const items = await api('/api/thanks/feed');
    el.replaceChildren();
    if (!items.length) {
      el.textContent = 'Пока нет благодарностей';
      return;
    }
    items.forEach((item) => {
      const card = document.createElement('article');
      card.className = 'problem-report-card';

      const meta = document.createElement('div');
      meta.className = 'problem-report-card__meta';
      const when = item.created_at ? new Date(`${item.created_at}Z`).toLocaleString('ru-RU') : '';
      meta.textContent = [when, `${item.from_fio} → ${item.to_fio}`, item.is_anonymous ? 'анонимно' : '']
        .filter(Boolean)
        .join(' · ');

      const text = document.createElement('p');
      text.className = 'problem-report-card__comment';
      text.textContent = item.message || '(без текста)';

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn--ghost btn--small';
      remove.textContent = 'Удалить';
      remove.addEventListener('click', async () => {
        if (!confirm('Удалить благодарность?')) return;
        try {
          await api(`/api/thanks/${item.id}`, { method: 'DELETE' });
          await loadThanks();
        } catch (error) {
          alert(error.message);
        }
      });
      card.append(meta, text, remove);
      el.appendChild(card);
    });
  } catch (error) {
    el.textContent = `Не удалось загрузить: ${error.message}`;
  }
}

async function loadProblemReports() {
  const el = document.getElementById('problem-reports-list');
  if (!el) return;
  el.textContent = 'Загрузка…';
  try {
    const items = await api('/api/problem-reports');
    renderProblemReports(items);
  } catch (error) {
    el.textContent = `Не удалось загрузить: ${error.message}`;
  }
}

function renderProblemReports(items) {
  const el = document.getElementById('problem-reports-list');
  if (!el) return;
  el.replaceChildren();
  if (!items.length) {
    el.textContent = 'Пока нет сообщений';
    return;
  }
  items.forEach((item) => {
    const card = document.createElement('article');
    card.className = 'problem-report-card';

    const meta = document.createElement('div');
    meta.className = 'problem-report-card__meta';
    const when = item.created_at ? new Date(item.created_at).toLocaleString('ru-RU') : '';
    meta.textContent = [when, item.fio, item.week_start].filter(Boolean).join(' · ');

    const comment = document.createElement('p');
    comment.className = 'problem-report-card__comment';
    comment.textContent = item.comment;
    card.append(meta, comment);

    if (item.element_label) {
      const element = document.createElement('code');
      element.className = 'problem-report-card__element';
      element.textContent = item.element_label;
      card.appendChild(element);
    }

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn--ghost btn--small';
    remove.textContent = 'Удалить';
    remove.addEventListener('click', async () => {
      if (!confirm('Удалить сообщение?')) return;
      try {
        await api(`/api/problem-reports/${item.id}`, { method: 'DELETE' });
        await loadProblemReports();
      } catch (error) {
        alert(error.message);
      }
    });
    card.appendChild(remove);
    el.appendChild(card);
  });
}

document.getElementById('add-task-name-template-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = document.getElementById('new-task-name-template');
  const name = input.value.trim();
  if (!name) return;
  try {
    await api('/api/task-name-templates', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    input.value = '';
    taskNameTemplates = await api('/api/task-name-templates');
    renderTaskNameTemplateList(taskNameTemplates);
  } catch (error) {
    alert(`Ошибка: ${error.message}`);
  }
});

btnShowAll.addEventListener('click', showAllPeople);
btnHideAll.addEventListener('click', hideAllPeople);

btnExpandAll.addEventListener('click', () => {
  sectionsCollapsed = false;
  render();
});

btnCollapseAll.addEventListener('click', () => {
  sectionsCollapsed = true;
  render();
});

setupCsvExport(document.getElementById('btn-export'), () => rows, 'all-tasks', () => weekPicker.getWeek());
document.getElementById('btn-logout').addEventListener('click', logout);
searchInput.addEventListener('input', render);

function openProjectModal(personName) {
  projectModalPerson = personName;
  projectNameInput.value = '';
  projectModalOverlay.classList.remove('hidden');
  projectNameInput.focus();
}

function closeProjectModal() {
  projectModalOverlay.classList.add('hidden');
  projectModalPerson = null;
}

btnProjectCancel.addEventListener('click', closeProjectModal);
projectModalOverlay.addEventListener('click', (e) => {
  if (e.target === projectModalOverlay) closeProjectModal();
});

async function submitProjectModal() {
  const name = projectNameInput.value.trim();
  if (!name || !projectModalPerson) return;
  const week = weekPicker.getWeek();
  const payload = { ...emptyTask(projectModalPerson, week), category: name, is_project: true };
  try {
    const created = await api(`/api/tasks?week=${week}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    rows.push(created);
    closeProjectModal();
    render();
    weekPicker.refreshWeeksList();
  } catch (error) {
    alert(`Ошибка создания: ${error.message}`);
  }
}

btnProjectApply.addEventListener('click', submitProjectModal);
projectNameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    submitProjectModal();
  } else if (e.key === 'Escape') {
    closeProjectModal();
  }
});

settingAllowProjectTasks.addEventListener('change', () => {
  allowProjectTasks = settingAllowProjectTasks.checked;
  localStorage.setItem(ALLOW_PROJECT_TASKS_KEY, allowProjectTasks ? '1' : '0');
  if (adminMode === 'view') render();
});

document.querySelectorAll('.admin-tabs__btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.mode;
    if (mode === adminMode) return;
    setAdminMode(mode);
  });
});

(async () => {
  initThemeToggle(document.getElementById('theme-toggle'));
  settingAllowProjectTasks.checked = allowProjectTasks;

  const user = await requireAdminAuth();
  if (!user) return;

  userBadge.textContent = `${user.username} (админ)`;

  weekPicker = initWeekPicker({
    selectEl: document.getElementById('week-select'),
    labelEl: null,
    prevBtn: document.getElementById('week-prev'),
    nextBtn: document.getElementById('week-next'),
    onChange: () => {
      hiddenPeople.clear();
      loadData();
    },
  });

  if (document.fonts?.ready) {
    document.fonts.ready.then(() => refreshTextareaHeights()).catch(() => {});
  }
  window.addEventListener('resize', () => refreshTextareaHeights());

  const chrome = document.querySelector('.v2-chrome');
  if (chrome && typeof ResizeObserver !== 'undefined') {
    const syncChromeHeight = () => {
      const sticky = getComputedStyle(chrome).position === 'sticky';
      document.documentElement.style.setProperty('--v2-chrome-h', sticky ? `${chrome.offsetHeight}px` : '0px');
    };
    new ResizeObserver(syncChromeHeight).observe(chrome);
    window.addEventListener('resize', syncChromeHeight);
  }

  await loadData();
  setAdminMode('view');
})();

// ── Анонимный топ сотрудников (только админка) ──
(function () {
  const dialog = document.getElementById('top-dialog');
  if (!dialog) return;
  const openBtn = document.getElementById('btn-top');
  const weekLabel = document.getElementById('top-week-label');
  const hoursChart = document.getElementById('top-hours-chart');
  const punctualChart = document.getElementById('top-punctual-chart');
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
