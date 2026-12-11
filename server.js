'use strict';

const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const net = require('net');
const express = require('express');
const cookieSession = require('cookie-session');
const Database = require('better-sqlite3');

const BASE_DIR = __dirname;
const DB_PATH = path.join(BASE_DIR, 'data', 'timesheet.db');

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri'];
const WEEKLY_HOURS_NORM = 40;
const TASK_STATUSES = ['new', 'editing', 'transferred'];
const DEFAULT_TASK_STATUS = 'new';
const DEV_SECRET_KEY = 'timesheet-dev-secret-change-me';
const ADMIN_TASK_CATEGORY = 'Административные задачи';

function isProduction() {
  return (process.env.TIMESHEET_ENV || 'development').toLowerCase() === 'production';
}

function seedDemoEnabled() {
  const fallback = isProduction() ? '0' : '1';
  return (process.env.TIMESHEET_SEED_DEMO || fallback).trim() === '1';
}

const htmlPageCache = new Map();

function sendHtml(res, filename) {
  let template = htmlPageCache.get(filename);
  if (template === undefined) {
    template = fs.readFileSync(path.join(BASE_DIR, filename), 'utf8');
    if (isProduction()) {
      htmlPageCache.set(filename, template);
    }
  }
  res.type('html').send(template);
}

// --- password hashing (pbkdf2, self-contained format: pbkdf2$iterations$salt$hash) ---
const PBKDF2_ITERATIONS = 260000;

function generatePasswordHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 32, 'sha256').toString('hex');
  return `pbkdf2$${PBKDF2_ITERATIONS}$${salt}$${hash}`;
}

function checkPasswordHash(storedHash, password) {
  const parts = String(storedHash || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = parseInt(parts[1], 10);
  const salt = parts[2];
  const expected = Buffer.from(parts[3], 'hex');
  const actual = crypto.pbkdf2Sync(password, salt, iterations, expected.length, 'sha256');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

// --- date helpers ---
// Локальная дата сервера: toISOString() давал UTC, и с 00:00 до 03:00 по Москве
// понедельник недели превращался в воскресенье.
function isoDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function mondayOf(d) {
  const day = d.getDay(); // 0 = Sunday .. 6 = Saturday
  const diff = (day + 6) % 7; // days since Monday
  const monday = new Date(d);
  monday.setDate(d.getDate() - diff);
  return monday;
}

function weekStartFor(day) {
  const current = day || new Date();
  return isoDate(mondayOf(current));
}

function parseWeekStart(value) {
  if (!value) return weekStartFor();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value).trim());
  if (!match) return weekStartFor();
  const [, y, m, d] = match.map(Number);
  const day = new Date(y, m - 1, d, 12); // полдень — без сдвигов из-за перевода часов
  if (Number.isNaN(day.getTime()) || day.getMonth() !== m - 1) return weekStartFor();
  return weekStartFor(day);
}

function utcNow() {
  return new Date().toISOString().replace(/\.\d+Z$/, '');
}

// --- db setup ---
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

function tableExists(name) {
  return !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(name);
}

function columnExists(table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column);
}

function migrateDb() {
  if (!columnExists('tasks', 'week_start')) {
    db.exec("ALTER TABLE tasks ADD COLUMN week_start TEXT NOT NULL DEFAULT ''");
    db.prepare("UPDATE tasks SET week_start = ? WHERE week_start = ''").run(weekStartFor());
  }

  if (!tableExists('people')) {
    db.exec(`
      CREATE TABLE people (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT UNIQUE NOT NULL,
          active INTEGER NOT NULL DEFAULT 1
      );
    `);
  }

  if (!tableExists('task_name_templates') && tableExists('project_task_templates')) {
    // repurpose the old (retired) project-template table for the generic
    // "typical task name" suggestion list — same shape, new job.
    db.exec('ALTER TABLE project_task_templates RENAME TO task_name_templates');
  }

  if (!tableExists('task_name_templates')) {
    db.exec(`
      CREATE TABLE task_name_templates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT UNIQUE NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          active INTEGER NOT NULL DEFAULT 1
      );
    `);
  }

  if (!columnExists('tasks', 'is_project')) {
    db.exec('ALTER TABLE tasks ADD COLUMN is_project INTEGER NOT NULL DEFAULT 0');
  }

  if (!columnExists('tasks', 'project_editable')) {
    db.exec('ALTER TABLE tasks ADD COLUMN project_editable INTEGER NOT NULL DEFAULT 0');
  }

  if (!tableExists('task_categories')) {
    db.exec(`
      CREATE TABLE task_categories (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT UNIQUE NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          active INTEGER NOT NULL DEFAULT 1
      );
    `);
  }

  if (!columnExists('tasks', 'category')) {
    db.exec("ALTER TABLE tasks ADD COLUMN category TEXT NOT NULL DEFAULT ''");
  }
  if (!columnExists('tasks', 'final_task')) {
    db.exec("ALTER TABLE tasks ADD COLUMN final_task TEXT NOT NULL DEFAULT ''");
  }
  if (!columnExists('tasks', 'status')) {
    db.exec(`ALTER TABLE tasks ADD COLUMN status TEXT NOT NULL DEFAULT '${DEFAULT_TASK_STATUS}'`);
  }

  if (!columnExists('tasks', 'sort_order')) {
    db.exec('ALTER TABLE tasks ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0');
    const groups = db.prepare(`
      SELECT week_start, fio, is_project
      FROM tasks
      GROUP BY week_start, fio, is_project
    `).all();
    const listStmt = db.prepare(`
      SELECT id FROM tasks
      WHERE week_start = ? AND fio = ? AND is_project = ?
      ORDER BY task COLLATE NOCASE, updated_at DESC, id DESC
    `);
    const updateStmt = db.prepare('UPDATE tasks SET sort_order = ? WHERE id = ?');
    const backfill = db.transaction(() => {
      for (const group of groups) {
        const ids = listStmt.all(group.week_start, group.fio, group.is_project);
        ids.forEach((row, index) => updateStmt.run(index, row.id));
      }
    });
    backfill();
  }

  if (!tableExists('problem_reports')) {
    db.exec(`
      CREATE TABLE problem_reports (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          comment TEXT NOT NULL,
          element_json TEXT NOT NULL DEFAULT '',
          element_label TEXT NOT NULL DEFAULT '',
          page_url TEXT NOT NULL DEFAULT '',
          user_agent TEXT NOT NULL DEFAULT '',
          fio TEXT NOT NULL DEFAULT '',
          week_start TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
      );
    `);
  }

  if (!tableExists('thanks')) {
    db.exec(`
      CREATE TABLE thanks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          from_fio TEXT NOT NULL,
          to_fio TEXT NOT NULL,
          message TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS thanks_to_fio ON thanks(to_fio);
      CREATE INDEX IF NOT EXISTS thanks_from_created ON thanks(from_fio, created_at);
    `);
  }
  if (!columnExists('thanks', 'is_anonymous')) {
    db.exec('ALTER TABLE thanks ADD COLUMN is_anonymous INTEGER NOT NULL DEFAULT 0');
  }

  if (!tableExists('api_audit_logs')) {
    db.exec(`
      CREATE TABLE api_audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        category TEXT NOT NULL,
        action TEXT NOT NULL,
        ip TEXT NOT NULL,
        actor TEXT NOT NULL DEFAULT '',
        target TEXT NOT NULL DEFAULT '',
        week_start TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX api_audit_logs_category_id ON api_audit_logs(category, id DESC);
    `);
  }

  if (!tableExists('snowballs')) {
    db.exec(`
      CREATE TABLE snowballs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          from_fio TEXT NOT NULL,
          to_fio TEXT NOT NULL,
          is_anonymous INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          delivered_at TEXT
      );
      CREATE INDEX IF NOT EXISTS snowballs_pending ON snowballs(to_fio, delivered_at);
    `);
  }
}

function seedTaskCategories() {
  const defaults = ['Автоматизация процессов', 'Административные задачи', 'Макетирование', 'Отпуск'];
  const stmt = db.prepare('INSERT OR IGNORE INTO task_categories (name, sort_order) VALUES (?, ?)');
  defaults.forEach((name, index) => stmt.run(name, index));
}

function retireLegacyProjectRow() {
  db.prepare('UPDATE task_name_templates SET active = 0 WHERE name = ?').run(ADMIN_TASK_CATEGORY);
  db.prepare('UPDATE task_name_templates SET active = 0 WHERE name = ?').run('Проектные задачи');
  db.prepare(`
    UPDATE tasks SET is_project = 0, category = ?
    WHERE is_project = 1 AND task = ?
  `).run(ADMIN_TASK_CATEGORY, ADMIN_TASK_CATEGORY);

  // Retired: the hard-coded "Проектные задачи" line is superseded by
  // per-person project rows (project_editable). Wipe out any that remain.
  db.prepare('DELETE FROM tasks WHERE is_project = 1 AND project_editable = 0').run();
}

function seedTaskNameTemplates() {
  const defaults = ['Совещание', 'Планёрка', 'Обучение', 'Больничный'];
  const stmt = db.prepare('INSERT OR IGNORE INTO task_name_templates (name, sort_order) VALUES (?, ?)');
  defaults.forEach((name, index) => stmt.run(name, index));
}

function seedPeople() {
  const demo = ['Иванов И.И.', 'Петров П.П.', 'Сидорова А.А.', 'Козлов Д.В.'];
  const stmt = db.prepare('INSERT OR IGNORE INTO people (name) VALUES (?)');
  demo.forEach((name) => stmt.run(name));
}

function syncOrphanTaskFio() {
  const peopleNames = db.prepare('SELECT name FROM people WHERE active = 1').all().map((r) => r.name);
  if (peopleNames.length === 0) return;

  const tasks = db.prepare('SELECT id, fio FROM tasks').all();
  const update = db.prepare('UPDATE tasks SET fio = ? WHERE id = ?');
  for (const task of tasks) {
    const fio = String(task.fio || '').trim();
    if (!fio || peopleNames.includes(fio)) continue;
    const match = peopleNames.find(
      (name) => name.startsWith(fio) || fio.startsWith(name.split(' ')[0])
    );
    if (match) update.run(match, task.id);
  }
}

function getPublicUserId() {
  let row = db.prepare("SELECT id FROM users WHERE username = '_public'").get();
  if (!row) {
    db.prepare(
      'INSERT OR IGNORE INTO users (username, password_hash, role, default_fio) VALUES (?, ?, ?, ?)'
    ).run('_public', generatePasswordHash(crypto.randomBytes(32).toString('hex')), 'public', '');
    row = db.prepare("SELECT id FROM users WHERE username = '_public'").get();
  }
  return row.id;
}

function hoursProgress(totalHours) {
  const norm = WEEKLY_HOURS_NORM;
  const percent = norm ? Math.min(100, Math.round((totalHours / norm) * 100)) : 0;
  return {
    total_hours: totalHours,
    hours_norm: norm,
    hours_percent: percent,
    hours_complete: totalHours >= norm,
  };
}

function rowsProjectHours(rows) {
  return rows
    .filter((row) => row.is_project)
    .reduce((sum, row) => sum + DAYS.reduce((s, day) => s + Number(row[day] || 0), 0), 0);
}

function rowsReportHours(rows) {
  return rows
    .filter((row) => !row.is_project)
    .reduce((sum, row) => sum + DAYS.reduce((s, day) => s + Number(row[day] || 0), 0), 0);
}

function rowsNormHours(rows) {
  return rowsProjectHours(rows) + rowsReportHours(rows);
}

function projectHoursTotal(tasks) {
  return tasks.filter((t) => t.is_project).reduce((sum, t) => sum + Number(t.total || 0), 0);
}

function reportHoursTotal(tasks) {
  return tasks.filter((t) => !t.is_project).reduce((sum, t) => sum + Number(t.total || 0), 0);
}

function progressWithBreakdown(tasks) {
  const projectHours = projectHoursTotal(tasks);
  const reportHours = reportHoursTotal(tasks);
  const totalHours = projectHours + reportHours;
  const progress = hoursProgress(totalHours);
  progress.project_hours = projectHours;
  progress.report_hours = reportHours;
  return progress;
}

function taskHasContent(row) {
  if (String(row.task || '').trim()) return true;
  return DAYS.reduce((s, day) => s + Number(row[day] || 0), 0) > 0;
}

function getActivePerson(name) {
  if (!name) return null;
  return db.prepare('SELECT * FROM people WHERE name = ? AND active = 1').get(String(name).trim());
}

function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        default_fio TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        fio TEXT NOT NULL DEFAULT '',
        task TEXT NOT NULL DEFAULT '',
        mon REAL NOT NULL DEFAULT 0,
        tue REAL NOT NULL DEFAULT 0,
        wed REAL NOT NULL DEFAULT 0,
        thu REAL NOT NULL DEFAULT 0,
        fri REAL NOT NULL DEFAULT 0,
        comment TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS people (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT UNIQUE NOT NULL,
        active INTEGER NOT NULL DEFAULT 1
    );
  `);

  migrateDb();
  seedPeople();
  retireLegacyProjectRow();
  seedTaskNameTemplates();
  seedTaskCategories();
  syncOrphanTaskFio();

  const admin = db.prepare('SELECT id FROM users WHERE username = ?').get('admin');
  if (seedDemoEnabled()) {
    db.prepare(
      'INSERT OR IGNORE INTO users (username, password_hash, role, default_fio) VALUES (?, ?, ?, ?)'
    ).run('admin', generatePasswordHash('admin'), 'admin', 'Администратор');
    db.prepare(
      'INSERT OR IGNORE INTO users (username, password_hash, role, default_fio) VALUES (?, ?, ?, ?)'
    ).run('user', generatePasswordHash('user'), 'user', '');
  } else if (!admin) {
    const adminUsername = (process.env.ADMIN_USERNAME || 'admin').trim() || 'admin';
    const adminPassword = (process.env.ADMIN_PASSWORD || '').trim();
    if (adminPassword) {
      db.prepare(
        'INSERT OR IGNORE INTO users (username, password_hash, role, default_fio) VALUES (?, ?, ?, ?)'
      ).run(adminUsername, generatePasswordHash(adminPassword), 'admin', 'Администратор');
    }
  }
}

// --- app setup ---
const SECRET_KEY = process.env.SECRET_KEY || DEV_SECRET_KEY;

if (isProduction() && (SECRET_KEY === DEV_SECRET_KEY || !SECRET_KEY)) {
  throw new Error('Set a strong SECRET_KEY when TIMESHEET_ENV=production');
}

initDb();

const app = express();
// Локальному nginx доверяем по умолчанию; удалённый прокси — только по явному IP.
// Express берёт ближайший к приложению адрес из X-Forwarded-For, не доверяя
// добавленным клиентом адресам слева в заголовке.
const trustedProxyIp = (process.env.TIMESHEET_TRUSTED_PROXY_IP || '').trim();
const isTrustedProxy = (ip) => ip === '127.0.0.1' || ip === '::1' ||
  ip === '::ffff:127.0.0.1' || (trustedProxyIp !== '' && ip === trustedProxyIp);
app.set('trust proxy', isTrustedProxy);

function clientIp(req) {
  const peer = req.socket.remoteAddress || '';
  if (!isTrustedProxy(peer)) return peer;
  // X-Real-IP должен быть ПЕРЕЗАПИСАН nginx через $remote_addr, а не принят от клиента.
  // Отдаём ему приоритет: X-Forwarded-For мог быть прислан самим посетителем.
  const realIp = (req.get('X-Real-IP') || '').trim();
  if (net.isIP(realIp)) return realIp;
  return req.ip;
}
app.use(express.json());
app.use(
  cookieSession({
    name: 'session',
    keys: [SECRET_KEY],
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction() && process.env.SESSION_COOKIE_SECURE === '1',
    maxAge: 30 * 24 * 60 * 60 * 1000,
  })
);

// Журналируем только успешные изменения нужных API, без текстов сообщений и задач.
app.use((req, res, next) => {
  const method = req.method;
  const route = req.path;
  let category;
  let action;
  if (method === 'POST' && route === '/api/snowballs') {
    category = 'snowballs'; action = 'Отправлен снежок';
  } else if (method === 'POST' && route === '/api/thanks') {
    category = 'thanks'; action = 'Отправлено «Пожалуйста»';
  } else if (['POST', 'PUT', 'DELETE'].includes(method) &&
      (/^\/api\/tasks(?:\/\d+(?:\/copy|\/transfer)?)?$/.test(route) || route === '/api/tasks/reorder')) {
    category = 'tasks';
    action = `${method} ${route.replace(/\/\d+/, '/:id')}`;
  } else {
    return next();
  }
  const taskId = category === 'tasks' ? route.match(/^\/api\/tasks\/(\d+)/)?.[1] : null;
  const previousTask = taskId ? getTask(Number(taskId)) : null;
  res.on('finish', () => {
    if (res.statusCode < 200 || res.statusCode >= 300) return;
    const body = req.body || {};
    const task = (taskId ? getTask(Number(taskId)) : null) || previousTask;
    const actor = category === 'tasks' ? (body.fio || task?.fio || '') : (body.from_fio || '');
    const target = category === 'tasks' ? (taskId || '') : (body.to_fio || '');
    const week = category === 'tasks' ? (body.week_start || req.query.week || task?.week_start || '') : '';
    try {
      db.prepare(`INSERT INTO api_audit_logs (created_at, category, action, ip, actor, target, week_start)
                  VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
        utcNow(), category, action, clientIp(req), String(actor).slice(0, 100),
        String(target).slice(0, 100), String(week).slice(0, 10)
      );
    } catch (error) {
      console.error('Не удалось записать API-лог:', error);
    }
  });
  next();
});

function currentUser(req) {
  const userId = req.session && req.session.user_id;
  if (!userId) return null;
  return db.prepare('SELECT * FROM users WHERE id = ?').get(userId) || null;
}

function loginRequired(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  req.user = user;
  next();
}

function adminRequired(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  if (user.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
  req.user = user;
  next();
}

function taskRowToDict(row) {
  const data = { ...row };
  data.total = DAYS.reduce((sum, day) => sum + Number(data[day] || 0), 0);
  return data;
}

function normalizeTaskStatus(value) {
  const status = String(value || DEFAULT_TASK_STATUS).trim().toLowerCase();
  return TASK_STATUSES.includes(status) ? status : DEFAULT_TASK_STATUS;
}

function parseTaskPayload(payload, { admin = false } = {}) {
  const result = {
    fio: String(payload.fio || '').trim(),
    task: String(payload.task || '').trim(),
    category: String(payload.category || '').trim(),
    comment: String(payload.comment || '').trim(),
    week_start: parseWeekStart(payload.week_start),
  };
  if (admin) {
    result.final_task = String(payload.final_task || '').trim();
    result.status = normalizeTaskStatus(payload.status);
  }
  for (const day of DAYS) {
    let value = parseFloat(String(payload[day] ?? 0).replace(',', '.'));
    if (!Number.isFinite(value)) value = 0;
    result[day] = Math.min(24, Math.max(0, value));
  }
  return result;
}

function getTask(taskId) {
  return db.prepare(`
    SELECT tasks.*, users.username AS owner_username
    FROM tasks
    JOIN users ON users.id = tasks.user_id
    WHERE tasks.id = ?
  `).get(taskId);
}

function nextTaskSortOrder(weekStart, fio, isProject) {
  const row = db.prepare(`
    SELECT COALESCE(MAX(sort_order), -1) AS max_order
    FROM tasks
    WHERE week_start = ? AND fio = ? AND is_project = ?
  `).get(weekStart, fio, isProject ? 1 : 0);
  return Number(row.max_order) + 1;
}

function canAccessTask(user, taskRow) {
  if (user && user.role === 'admin') return true;
  if (user && user.role !== 'public' && taskRow.user_id === user.id) return true;
  return getActivePerson(taskRow.fio) != null;
}

// --- static pages ---
// --- static pages ---
app.get('/', (req, res) => sendHtml(res, 'index.html'));
app.get('/new', (req, res) => res.redirect(301, '/'));
app.get('/old', (req, res) => res.redirect(301, '/'));
app.get('/login', (req, res) => sendHtml(res, 'login.html'));
app.get('/admin', (req, res) => sendHtml(res, 'admin.html'));
app.get('/admin-old', (req, res) => res.redirect(301, '/admin'));

// --- auth ---
app.post('/api/login', (req, res) => {
  const payload = req.body || {};
  const username = String(payload.username || '').trim();
  const password = String(payload.password || '');

  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !checkPasswordHash(user.password_hash, password)) {
    return res.status(401).json({ error: 'Неверный логин или пароль' });
  }

  req.session = { user_id: user.id };
  res.json({ id: user.id, username: user.username, role: user.role, default_fio: user.default_fio });
});

app.post('/api/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

app.get('/api/me', loginRequired, (req, res) => {
  const user = req.user;
  res.json({ id: user.id, username: user.username, role: user.role, default_fio: user.default_fio });
});

app.put('/api/me', loginRequired, (req, res) => {
  const user = req.user;
  const payload = req.body || {};
  const defaultFio = String(payload.default_fio ?? user.default_fio).trim();
  db.prepare('UPDATE users SET default_fio = ? WHERE id = ?').run(defaultFio, user.id);
  res.json({ default_fio: defaultFio });
});

// --- tasks ---
app.get('/api/tasks', (req, res) => {
  const user = currentUser(req);
  const week = parseWeekStart(req.query.week);
  let fio = String(req.query.fio || '').trim();

  let rows;
  if (user && user.role === 'admin') {
    let query = `
      SELECT tasks.*, users.username AS owner_username
      FROM tasks
      JOIN users ON users.id = tasks.user_id
      WHERE tasks.week_start = ?
    `;
    const params = [week];
    if (fio) {
      query += ' AND tasks.fio = ?';
      params.push(fio);
    }
    query += ' ORDER BY tasks.is_project DESC, tasks.sort_order ASC, tasks.id ASC';
    rows = db.prepare(query).all(...params);
  } else {
    if (!fio) return res.json({ tasks: [], progress: hoursProgress(0) });
    const person = getActivePerson(fio);
    if (!person) return res.json({ tasks: [], progress: hoursProgress(0) });
    fio = person.name;
    rows = db.prepare(`
      SELECT tasks.*, users.username AS owner_username
      FROM tasks
      JOIN users ON users.id = tasks.user_id
      WHERE tasks.week_start = ? AND tasks.fio = ?
      ORDER BY tasks.is_project DESC, tasks.sort_order ASC, tasks.id ASC
    `).all(week, fio);
  }
  const tasks = rows.map(taskRowToDict);
  res.json({ tasks, progress: progressWithBreakdown(tasks) });
});

app.put('/api/tasks/reorder', (req, res) => {
  const user = currentUser(req);
  const orderedIds = Array.isArray(req.body?.ordered_ids)
    ? req.body.ordered_ids.map((id) => parseInt(id, 10)).filter((id) => Number.isFinite(id))
    : [];
  if (orderedIds.length === 0) {
    return res.status(400).json({ error: 'Укажите ordered_ids' });
  }

  const tasks = orderedIds.map((id) => getTask(id));
  if (tasks.some((task) => !task)) {
    return res.status(404).json({ error: 'Задача не найдена' });
  }

  const weekStart = tasks[0].week_start;
  const fio = tasks[0].fio;
  const isProject = tasks[0].is_project ? 1 : 0;
  const sameGroup = tasks.every(
    (task) =>
      task.week_start === weekStart &&
      task.fio === fio &&
      (task.is_project ? 1 : 0) === isProject
  );
  if (!sameGroup) {
    return res.status(400).json({ error: 'Можно менять порядок только внутри одной группы задач' });
  }

  for (const task of tasks) {
    if (!canAccessTask(user, task)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
  }

  const update = db.prepare('UPDATE tasks SET sort_order = ?, updated_at = ? WHERE id = ?');
  const now = utcNow();
  const apply = db.transaction((ids) => {
    ids.forEach((id, index) => update.run(index, now, id));
  });
  apply(orderedIds);
  res.json({ ok: true });
});

app.get('/api/weeks', (req, res) => {
  const rows = db.prepare(`
    SELECT week_start, COUNT(*) AS task_count
    FROM tasks
    GROUP BY week_start
    ORDER BY week_start DESC
  `).all();
  res.json(rows.map((row) => ({ week_start: row.week_start, task_count: row.task_count })));
});

app.post('/api/tasks', (req, res) => {
  const user = currentUser(req);
  const body = req.body || {};
  const payload = parseTaskPayload(body);
  payload.week_start = parseWeekStart(req.query.week || body.week_start);
  const now = utcNow();

  let targetUserId = user && user.role !== 'public' ? user.id : getPublicUserId();
  if (user && user.role === 'admin' && req.query.user_id) {
    targetUserId = parseInt(req.query.user_id, 10);
  }

  if (payload.fio === '' && user && user.default_fio) {
    payload.fio = user.default_fio;
  }

  if (!user || user.role !== 'admin') {
    const person = getActivePerson(payload.fio);
    if (!person) return res.status(400).json({ error: 'Выберите ФИО из списка' });
    payload.fio = person.name;
  }

  const isProjectFlag = body.is_project ? 1 : 0;
  const sortOrder = nextTaskSortOrder(payload.week_start, payload.fio, isProjectFlag);

  const cur = db.prepare(`
    INSERT INTO tasks (
        user_id, week_start, fio, task, is_project, project_editable, category, final_task, status,
        mon, tue, wed, thu, fri, comment, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    targetUserId,
    payload.week_start,
    payload.fio,
    payload.task,
    isProjectFlag,
    isProjectFlag,
    payload.category,
    DEFAULT_TASK_STATUS,
    payload.mon,
    payload.tue,
    payload.wed,
    payload.thu,
    payload.fri,
    payload.comment,
    sortOrder,
    now,
    now
  );
  const row = getTask(cur.lastInsertRowid);
  res.status(201).json(taskRowToDict(row));
});

app.put('/api/tasks/:taskId', (req, res) => {
  const taskId = parseInt(req.params.taskId, 10);
  const user = currentUser(req);
  const row = getTask(taskId);
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTask(user, row)) return res.status(403).json({ error: 'Forbidden' });

  const payload = req.body || {};
  const isAdmin = !!(user && user.role === 'admin');
  const parsed = parseTaskPayload(payload, { admin: isAdmin });
  const now = utcNow();

  const weekStart = payload.week_start ? parsed.week_start : row.week_start;
  let fio = payload.fio ? parsed.fio : row.fio;
  if (!('category' in payload)) parsed.category = String(row.category || '');
  if (!('task' in payload)) parsed.task = String(row.task || '');
  if (!('comment' in payload)) parsed.comment = String(row.comment || '');
  let finalTask = isAdmin && 'final_task' in payload ? parsed.final_task : String(row.final_task || '');
  let status = isAdmin && 'status' in payload ? parsed.status : normalizeTaskStatus(row.status);

  if (row.is_project && !row.project_editable) {
    // system/template-managed project row — name & metadata locked
    parsed.task = row.task;
    parsed.category = '';
    parsed.comment = String(row.comment || '');
    finalTask = '';
    status = DEFAULT_TASK_STATUS;
  } else if (!isAdmin) {
    // ad hoc project row (created by admin or employee) — editable like a
    // regular task; "category" doubles as the project name here
    const person = getActivePerson(fio);
    if (!person) return res.status(400).json({ error: 'Выберите ФИО из списка' });
    fio = person.name;
    if (status !== 'transferred') {
      const taskChanged = parsed.task !== String(row.task || '');
      const categoryChanged = parsed.category !== String(row.category || '');
      if (taskChanged || categoryChanged) status = 'editing';
    }
  }

  let isProject = row.is_project ? 1 : 0;
  let projectEditable = row.project_editable ? 1 : 0;
  let sortOrder = Number(row.sort_order) || 0;
  if ('is_project' in payload && !(row.is_project && !row.project_editable)) {
    isProject = payload.is_project ? 1 : 0;
    // Converted / toggled project rows are always employee-editable.
    projectEditable = isProject ? 1 : 0;
    if (isProject !== (row.is_project ? 1 : 0)) {
      sortOrder = nextTaskSortOrder(weekStart, fio, isProject);
    }
  }

  db.prepare(`
    UPDATE tasks
    SET fio = ?, task = ?, is_project = ?, project_editable = ?, category = ?, final_task = ?, status = ?,
        mon = ?, tue = ?, wed = ?, thu = ?, fri = ?, comment = ?, week_start = ?, sort_order = ?, updated_at = ?
    WHERE id = ?
  `).run(
    fio,
    parsed.task,
    isProject,
    projectEditable,
    parsed.category,
    finalTask,
    status,
    parsed.mon,
    parsed.tue,
    parsed.wed,
    parsed.thu,
    parsed.fri,
    parsed.comment,
    weekStart,
    sortOrder,
    now,
    taskId
  );
  res.json(taskRowToDict(getTask(taskId)));
});

app.delete('/api/tasks/:taskId', (req, res) => {
  const taskId = parseInt(req.params.taskId, 10);
  const user = currentUser(req);
  const row = getTask(taskId);
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTask(user, row)) return res.status(403).json({ error: 'Forbidden' });
  if (row.is_project && !row.project_editable && (!user || user.role !== 'admin')) {
    return res.status(403).json({ error: 'Проектные задачи нельзя удалять' });
  }

  db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
  res.json({ ok: true });
});

app.post('/api/tasks/:taskId/copy', (req, res) => {
  const taskId = parseInt(req.params.taskId, 10);
  const user = currentUser(req);
  const row = getTask(taskId);
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTask(user, row)) return res.status(403).json({ error: 'Forbidden' });

  const payload = req.body || {};
  let targetUserId = row.user_id;
  if (user && user.role === 'admin' && payload.user_id) {
    targetUserId = parseInt(payload.user_id, 10);
  } else if (!user || user.role !== 'admin') {
    targetUserId = getPublicUserId();
  }

  const weekStart = parseWeekStart(payload.week_start || row.week_start);
  const now = utcNow();
  const sortOrder = nextTaskSortOrder(weekStart, row.fio, row.is_project ? 1 : 0);
  const cur = db.prepare(`
    INSERT INTO tasks (
        user_id, week_start, fio, task, is_project, project_editable, category, final_task, status,
        mon, tue, wed, thu, fri, comment, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    targetUserId,
    weekStart,
    row.fio,
    row.task,
    row.is_project,
    row.project_editable,
    row.category,
    DEFAULT_TASK_STATUS,
    row.mon,
    row.tue,
    row.wed,
    row.thu,
    row.fri,
    row.comment,
    sortOrder,
    now,
    now
  );
  res.status(201).json(taskRowToDict(getTask(cur.lastInsertRowid)));
});

app.post('/api/tasks/:taskId/transfer', adminRequired, (req, res) => {
  const taskId = parseInt(req.params.taskId, 10);
  const row = getTask(taskId);
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (row.is_project && !row.project_editable) {
    return res.status(400).json({ error: 'Проектные задачи — только индикатор, перенос недоступен' });
  }

  const now = utcNow();
  const finalTask = String(row.task || '').trim();
  db.prepare(`
    UPDATE tasks
    SET final_task = ?, status = 'transferred', updated_at = ?
    WHERE id = ?
  `).run(finalTask, now, taskId);
  res.json(taskRowToDict(getTask(taskId)));
});

// --- users ---
app.get('/api/users', adminRequired, (req, res) => {
  const rows = db.prepare('SELECT id, username, role, default_fio FROM users ORDER BY username').all();
  res.json(rows);
});

// --- people ---
app.get('/api/people', (req, res) => {
  const rows = db.prepare('SELECT id, name FROM people WHERE active = 1 ORDER BY name COLLATE NOCASE').all();
  res.json(rows);
});

app.post('/api/people', adminRequired, (req, res) => {
  const payload = req.body || {};
  const name = String(payload.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Укажите ФИО' });
  const exists = db.prepare('SELECT id FROM people WHERE name = ?').get(name);
  if (exists) {
    db.prepare('UPDATE people SET active = 1 WHERE id = ?').run(exists.id);
    return res.json(db.prepare('SELECT id, name FROM people WHERE id = ?').get(exists.id));
  }
  const cur = db.prepare('INSERT INTO people (name) VALUES (?)').run(name);
  res.status(201).json(db.prepare('SELECT id, name FROM people WHERE id = ?').get(cur.lastInsertRowid));
});

app.delete('/api/people/:personId', adminRequired, (req, res) => {
  const personId = parseInt(req.params.personId, 10);
  const row = db.prepare('SELECT id FROM people WHERE id = ?').get(personId);
  if (!row) return res.status(404).json({ error: 'Not found' });
  db.prepare('UPDATE people SET active = 0 WHERE id = ?').run(personId);
  res.json({ ok: true });
});

// --- completion ---
app.get('/api/completion', adminRequired, (req, res) => {
  const week = parseWeekStart(req.query.week);
  const people = db.prepare('SELECT id, name FROM people WHERE active = 1 ORDER BY name COLLATE NOCASE').all();

  const result = [];
  let filledCount = 0;
  for (const person of people) {
    const tasks = db.prepare('SELECT * FROM tasks WHERE week_start = ? AND fio = ?').all(week, person.name);
    const meaningful = tasks.filter((task) => !task.is_project && taskHasContent(task));
    const projectHours = rowsProjectHours(tasks);
    const reportHours = rowsReportHours(tasks);
    const totalHours = rowsNormHours(tasks);
    const progress = hoursProgress(totalHours);
    const filled = progress.hours_complete;
    if (filled) filledCount += 1;
    const editors = db.prepare(`
      SELECT DISTINCT users.username
      FROM tasks
      JOIN users ON users.id = tasks.user_id
      WHERE tasks.week_start = ? AND tasks.fio = ? AND tasks.is_project = 0
      ORDER BY users.username
    `).all(week, person.name);
    result.push({
      id: person.id,
      name: person.name,
      filled,
      task_count: meaningful.length,
      filled_tasks: meaningful.length,
      project_hours: projectHours,
      report_hours: reportHours,
      total_hours: totalHours,
      hours_norm: progress.hours_norm,
      hours_percent: progress.hours_percent,
      hours_complete: progress.hours_complete,
      editors: editors.map((row) => row.username),
    });
  }

  res.json({
    week_start: week,
    total: result.length,
    filled_count: filledCount,
    missing_count: result.length - filledCount,
    people: result,
  });
});

// --- task name templates (typical task-name suggestions, e.g. "Совещание") ---
app.get('/api/task-name-templates', (req, res) => {
  const rows = db.prepare(`
    SELECT id, name, sort_order
    FROM task_name_templates
    WHERE active = 1
    ORDER BY sort_order, name COLLATE NOCASE
  `).all();
  res.json(rows);
});

app.post('/api/task-name-templates', adminRequired, (req, res) => {
  const payload = req.body || {};
  const name = String(payload.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Укажите название' });
  const exists = db.prepare('SELECT id FROM task_name_templates WHERE name = ?').get(name);
  if (exists) {
    db.prepare('UPDATE task_name_templates SET active = 1 WHERE id = ?').run(exists.id);
    return res.json(db.prepare('SELECT id, name, sort_order FROM task_name_templates WHERE id = ?').get(exists.id));
  }
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM task_name_templates').get().max_order;
  const cur = db.prepare('INSERT INTO task_name_templates (name, sort_order) VALUES (?, ?)').run(name, maxOrder + 1);
  res.status(201).json(db.prepare('SELECT id, name, sort_order FROM task_name_templates WHERE id = ?').get(cur.lastInsertRowid));
});

app.delete('/api/task-name-templates/:templateId', adminRequired, (req, res) => {
  const templateId = parseInt(req.params.templateId, 10);
  const row = db.prepare('SELECT id FROM task_name_templates WHERE id = ?').get(templateId);
  if (!row) return res.status(404).json({ error: 'Not found' });
  db.prepare('UPDATE task_name_templates SET active = 0 WHERE id = ?').run(templateId);
  res.json({ ok: true });
});

// --- categories ---
app.get('/api/categories', (req, res) => {
  const rows = db.prepare(`
    SELECT id, name, sort_order
    FROM task_categories
    WHERE active = 1
    ORDER BY sort_order, name COLLATE NOCASE
  `).all();
  res.json(rows);
});

app.post('/api/categories', adminRequired, (req, res) => {
  const payload = req.body || {};
  const name = String(payload.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Укажите название категории' });
  const exists = db.prepare('SELECT id FROM task_categories WHERE name = ?').get(name);
  if (exists) {
    db.prepare('UPDATE task_categories SET active = 1 WHERE id = ?').run(exists.id);
    return res.json(db.prepare('SELECT id, name, sort_order FROM task_categories WHERE id = ?').get(exists.id));
  }
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM task_categories').get().max_order;
  const cur = db.prepare('INSERT INTO task_categories (name, sort_order) VALUES (?, ?)').run(name, maxOrder + 1);
  res.status(201).json(db.prepare('SELECT id, name, sort_order FROM task_categories WHERE id = ?').get(cur.lastInsertRowid));
});

app.delete('/api/categories/:categoryId', adminRequired, (req, res) => {
  const categoryId = parseInt(req.params.categoryId, 10);
  const row = db.prepare('SELECT id FROM task_categories WHERE id = ?').get(categoryId);
  if (!row) return res.status(404).json({ error: 'Not found' });
  db.prepare('UPDATE task_categories SET active = 0 WHERE id = ?').run(categoryId);
  res.json({ ok: true });
});

app.post('/api/problem-reports', (req, res) => {
  const payload = req.body || {};
  const comment = String(payload.comment || '').trim();
  if (!comment) return res.status(400).json({ error: 'Опишите проблему' });
  if (comment.length > 4000) return res.status(400).json({ error: 'Слишком длинный комментарий' });

  let elementJson = '';
  let elementLabel = '';
  if (payload.element && typeof payload.element === 'object') {
    try {
      elementJson = JSON.stringify(payload.element).slice(0, 8000);
    } catch (_) {
      elementJson = '';
    }
    elementLabel = String(payload.element.label || payload.element.selector || '').trim().slice(0, 500);
  } else {
    elementLabel = String(payload.element_label || '').trim().slice(0, 500);
  }

  const now = utcNow();
  const cur = db.prepare(`
    INSERT INTO problem_reports (
      comment, element_json, element_label, page_url, user_agent, fio, week_start, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    comment,
    elementJson,
    elementLabel,
    String(payload.page_url || '').trim().slice(0, 1000),
    String(payload.user_agent || '').trim().slice(0, 500),
    String(payload.fio || '').trim().slice(0, 200),
    String(payload.week_start || '').trim().slice(0, 32),
    now
  );

  const report = db.prepare('SELECT * FROM problem_reports WHERE id = ?').get(cur.lastInsertRowid);
  res.status(201).json({ ok: true, id: report.id });
});

app.get('/api/problem-reports', adminRequired, (req, res) => {
  const rows = db.prepare(`
    SELECT id, comment, element_label, element_json, page_url, fio, week_start, created_at
    FROM problem_reports
    ORDER BY id DESC
    LIMIT 200
  `).all();
  res.json(rows);
});

app.delete('/api/problem-reports/:reportId', adminRequired, (req, res) => {
  const reportId = parseInt(req.params.reportId, 10);
  const row = db.prepare('SELECT id FROM problem_reports WHERE id = ?').get(reportId);
  if (!row) return res.status(404).json({ error: 'Not found' });
  db.prepare('DELETE FROM problem_reports WHERE id = ?').run(reportId);
  res.json({ ok: true });
});

// Последние события API — только администратору, без текстов задач и сообщений.
app.get('/api/admin/logs', adminRequired, (req, res) => {
  const category = String(req.query.category || 'all');
  if (!['all', 'snowballs', 'thanks', 'tasks'].includes(category)) {
    return res.status(400).json({ error: 'Неизвестный тип событий' });
  }
  const before = Number(req.query.before);
  if (req.query.before && (!Number.isSafeInteger(before) || before < 1)) {
    return res.status(400).json({ error: 'Некорректная страница' });
  }
  const rows = db.prepare(`SELECT id, created_at, category, action, ip, actor, target, week_start
    FROM api_audit_logs WHERE (@category = 'all' OR category = @category)
      AND (@before = 0 OR id < @before) ORDER BY id DESC LIMIT 51`).all({ category, before: req.query.before ? before : 0 });
  res.set('Cache-Control', 'no-store');
  res.json({ items: rows.slice(0, 50), next_before: rows.length > 50 ? rows[49].id : null });
});

// --- thanks (спасибо от сотрудника к сотруднику) ---
const THANKS_MAX_LENGTH = 280;

app.post('/api/thanks', (req, res) => {
  const payload = req.body || {};
  const fromFio = String(payload.from_fio || '').trim();
  const toFio = String(payload.to_fio || '').trim();
  const message = String(payload.message || '').trim();

  if (!fromFio) return res.status(400).json({ error: 'Сначала выберите своё ФИО' });
  if (!toFio) return res.status(400).json({ error: 'Выберите, кого поблагодарить' });
  if (toFio.length > 100) return res.status(400).json({ error: 'Имя получателя длиннее 100 символов' });
  if (fromFio.toLowerCase() === toFio.toLowerCase()) return res.status(400).json({ error: 'Себя благодарить не нужно — укажите другого получателя' });
  if (message.length > THANKS_MAX_LENGTH) {
    return res.status(400).json({ error: `Сообщение длиннее ${THANKS_MAX_LENGTH} символов` });
  }

  const from = getActivePerson(fromFio);
  // получатель — любой текст: коллега из списка, отдел, «весь отдел», кто угодно
  const toName = (getActivePerson(toFio) || {}).name || toFio;
  if (!from) return res.status(404).json({ error: 'Сотрудник не найден' });

  const anonymous = payload.anonymous ? 1 : 0;
  const cur = db.prepare(
    'INSERT INTO thanks (from_fio, to_fio, message, created_at, is_anonymous) VALUES (?, ?, ?, ?, ?)'
  ).run(from.name, toName, message, utcNow(), anonymous);
  res.status(201).json({ ok: true, id: cur.lastInsertRowid });
});

// случайное поздравление: кому и текст, отправитель не отдаётся
app.get('/api/thanks/random', (req, res) => {
  const exclude = parseInt(req.query.exclude, 10) || 0;
  const row = db.prepare(`
    SELECT id, to_fio, message FROM thanks
    WHERE message != '' AND id != ?
    ORDER BY RANDOM() LIMIT 1
  `).get(exclude);
  res.json(row || null);
});

// полная лента с авторами — только для админа
// кому за год сказали «пожалуйста» чаще всего (только получатели и числа, без отправителей)
app.get('/api/thanks/top', (req, res) => {
  const year = String(new Date().getFullYear());
  const rows = db.prepare(`
    SELECT MIN(to_fio) AS name, COUNT(*) AS count
    FROM thanks
    WHERE substr(created_at, 1, 4) = ?
    GROUP BY LOWER(to_fio)
    ORDER BY count DESC, name COLLATE NOCASE
    LIMIT 10
  `).all(year);
  const total = db.prepare('SELECT COUNT(*) AS n FROM thanks WHERE substr(created_at, 1, 4) = ?').get(year).n;
  res.json({ year: Number(year), total, items: rows });
});

app.get('/api/thanks/feed', adminRequired, (req, res) => {
  const rows = db.prepare(`
    SELECT id, from_fio, to_fio, message, created_at, is_anonymous
    FROM thanks ORDER BY id DESC LIMIT 100
  `).all();
  res.json(rows);
});

app.delete('/api/thanks/:thanksId', adminRequired, (req, res) => {
  const id = parseInt(req.params.thanksId, 10);
  const row = db.prepare('SELECT id FROM thanks WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  db.prepare('DELETE FROM thanks WHERE id = ?').run(id);
  res.json({ ok: true });
});

// --- снежки: бросаем без лимита, получатель решает, когда их показать ---
// За один просмотр показываем до 60; остальные остаются на следующий раз.
// Доставленные хранятся неделю и чистятся.
const SNOWBALL_SHOW_LIMIT = 60;
const SNOWBALL_KEEP_DAYS = 7;

app.post('/api/snowballs', (req, res) => {
  const payload = req.body || {};
  const from = getActivePerson(String(payload.from_fio || '').trim());
  const to = getActivePerson(String(payload.to_fio || '').trim());
  if (!from) return res.status(400).json({ error: 'Сначала выберите своё ФИО' });
  if (!to) return res.status(400).json({ error: 'Выберите коллегу из списка' });
  if (from.name === to.name) return res.status(400).json({ error: 'Снежок в себя — это уже слишком. Выберите коллегу' });

  const createdAt = utcNow();
  const result = db.prepare(
    'INSERT INTO snowballs (from_fio, to_fio, is_anonymous, created_at) VALUES (?, ?, ?, ?)'
  ).run(from.name, to.name, payload.anonymous ? 1 : 0, createdAt);
  console.info(JSON.stringify({ event: 'snowball_thrown', id: result.lastInsertRowid.toString(), ip: clientIp(req), at: createdAt }));
  res.status(201).json({ ok: true, thrown: 1 });
});

// Предпросмотр ничего не списывает: отмена оставляет снежки до следующего открытия.
app.get('/api/snowballs/pending', (req, res) => {
  const person = getActivePerson(String(req.query.fio || '').trim());
  res.set('Cache-Control', 'no-store');
  if (!person) return res.json({ total: 0 });
  const total = db.prepare(
    'SELECT COUNT(*) AS n FROM snowballs WHERE to_fio = ? AND delivered_at IS NULL'
  ).get(person.name).n;
  res.json({ total });
});

// Списываем только запрошенную порцию после согласия на показ.
app.post('/api/snowballs/claim', (req, res) => {
  const person = getActivePerson(String(req.body?.fio || '').trim());
  res.set('Cache-Control', 'no-store');
  if (!person) return res.status(400).json({ error: 'Выберите своё ФИО' });
  const result = db.transaction(() => {
    const total = db.prepare(
      'SELECT COUNT(*) AS n FROM snowballs WHERE to_fio = ? AND delivered_at IS NULL'
    ).get(person.name).n;
    const items = db.prepare(`
      SELECT id, CASE WHEN is_anonymous = 1 THEN '' ELSE from_fio END AS from_fio
      FROM snowballs WHERE to_fio = ? AND delivered_at IS NULL
      ORDER BY id LIMIT ?
    `).all(person.name, SNOWBALL_SHOW_LIMIT);
    const mark = db.prepare('UPDATE snowballs SET delivered_at = ? WHERE id = ?');
    const now = utcNow();
    items.forEach((item) => mark.run(now, item.id));
    return { total, items };
  })();

  const cutoff = new Date(Date.now() - SNOWBALL_KEEP_DAYS * 86400000).toISOString().replace(/\.\d+Z$/, '');
  db.prepare('DELETE FROM snowballs WHERE delivered_at IS NOT NULL AND delivered_at < ?').run(cutoff);
  res.json(result);
});

// --- анонимный топ сотрудников: ни имён, ни ФИО в ответе ---
app.get('/api/top', (req, res) => {
  const week = parseWeekStart(req.query.week);
  const people = db.prepare('SELECT name FROM people WHERE active = 1').all();
  const stmt = db.prepare('SELECT * FROM tasks WHERE week_start = ? AND fio = ?');

  const hours = [];
  const punctual = [];
  let notFilled = 0;
  for (const person of people) {
    const tasks = stmt.all(week, person.name);
    const total = rowsNormHours(tasks);
    if (total <= 0) {
      notFilled += 1;
      continue;
    }
    const sumDays = (t) => DAYS.reduce((acc, day) => acc + Number(t[day] || 0), 0);
    const project = rowsProjectHours(tasks);
    const admin = tasks
      .filter((t) => !t.is_project && t.category === ADMIN_TASK_CATEGORY)
      .reduce((acc, t) => acc + sumDays(t), 0);
    hours.push({ total, project, admin, other: Math.max(0, total - project - admin) });

    if (hoursProgress(total).hours_complete) {
      const last = tasks
        .filter((t) => sumDays(t) > 0)
        .map((t) => t.updated_at)
        .sort()
        .pop();
      if (last) punctual.push({ completed_at: `${last}Z`, total });
    } else {
      notFilled += 1;
    }
  }

  hours.sort((a, b) => b.total - a.total);
  punctual.sort((a, b) => a.completed_at.localeCompare(b.completed_at));
  res.json({
    week_start: week,
    hours_norm: WEEKLY_HOURS_NORM,
    people_count: people.length,
    hours: hours.map((row, index) => ({ label: `Сотрудник ${index + 1}`, ...row })),
    punctual: punctual.map((row, index) => ({ label: `Сотрудник ${index + 1}`, ...row })),
    not_filled: notFilled,
  });
});

// static assets: explicit allowlist only — never blanket-serve BASE_DIR
// (that would also expose .env, data/timesheet.db, server.js, node_modules, etc.)
const STATIC_FILES = ['styles.css', 'new.css', 'dark.css', 'app.js', 'admin.js', 'login.js', 'api.js', 'history.js', 'week.js', 'table-resize.js', 'tour.js', 'new.js', 'schedule-import.js', 'feedback.js', 'snowball.js', 'holiday-garland.svg', 'holiday-tree.svg'];
for (const file of STATIC_FILES) {
  app.get(`/${file}`, (req, res) => res.sendFile(path.join(BASE_DIR, file)));
}

const FONT_FILES = new Set(['golos-text-cyrillic.woff2', 'golos-text-cyrillic-ext.woff2', 'golos-text-latin.woff2', 'golos-text-latin-ext.woff2']);
app.get('/fonts/:file', (req, res) => {
  if (!FONT_FILES.has(req.params.file)) return res.status(404).end();
  res.type('font/woff2');
  // файлы шрифта не меняются — кэшируем надолго
  res.sendFile(path.join(BASE_DIR, 'fonts', req.params.file), { maxAge: '365d', immutable: true });
});

app.get('/vendor/xlsx.full.min.js', (req, res) => {
  const localVendor = path.join(BASE_DIR, 'vendor', 'xlsx.full.min.js');
  const npmVendor = path.join(BASE_DIR, 'node_modules', 'xlsx', 'dist', 'xlsx.full.min.js');
  const filePath = fs.existsSync(localVendor) ? localVendor : npmVendor;
  if (!fs.existsSync(filePath)) {
    return res.status(404).type('text').send('xlsx.full.min.js not found — run npm install or ship vendor/xlsx.full.min.js');
  }
  res.type('application/javascript');
  res.sendFile(filePath);
});

if (require.main === module) {
  const host = process.env.HOST || '0.0.0.0';
  const port = parseInt(process.env.PORT || '8888', 10);
  app.listen(port, host, () => {
    console.log(`Timesheet listening on http://${host}:${port}`);
  });
}

module.exports = { app, db, initDb, generatePasswordHash };
