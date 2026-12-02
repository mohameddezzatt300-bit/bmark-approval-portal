'use strict';
// Single source of truth: one SQLite file (node:sqlite, built into Node 22+).
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'portal.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

const ROLES = ['owner', 'admin', 'head_social', 'account_manager', 'creator', 'designer'];
const ROLE_SQL = ROLES.map((r) => `'${r}'`).join(',');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT NOT NULL CHECK (role IN (${ROLE_SQL})),
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  must_change_pw INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  password_set_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  account_manager_id INTEGER REFERENCES users(id),
  internal_notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_types (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  client_label TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'single' CHECK (kind IN ('single','plan')),
  layout TEXT NOT NULL,
  fields TEXT NOT NULL DEFAULT '[]',
  show_caption INTEGER NOT NULL DEFAULT 1,
  show_date INTEGER NOT NULL DEFAULT 1,
  show_platform INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  type_id INTEGER NOT NULL REFERENCES task_types(id),
  title TEXT NOT NULL,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL,
  due_date TEXT,
  draft TEXT NOT NULL DEFAULT '{}',
  current_version INTEGER NOT NULL DEFAULT 0,
  published_version INTEGER,
  parent_task_id INTEGER REFERENCES tasks(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_client ON tasks(client_id);
CREATE TABLE IF NOT EXISTS task_versions (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES tasks(id),
  version_no INTEGER NOT NULL,
  title TEXT NOT NULL,
  data TEXT NOT NULL,
  type_snapshot TEXT NOT NULL,
  submitted_by INTEGER REFERENCES users(id),
  submitted_at TEXT NOT NULL,
  UNIQUE (task_id, version_no)
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  task_id INTEGER REFERENCES tasks(id),
  version_no INTEGER,
  item_id TEXT,
  actor_type TEXT NOT NULL,
  actor_id INTEGER,
  actor_name TEXT,
  action TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  feedback TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_task ON audit_log(task_id);
CREATE TABLE IF NOT EXISTS item_reviews (
  task_id INTEGER NOT NULL REFERENCES tasks(id),
  version_no INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  note TEXT,
  decided_at TEXT NOT NULL,
  PRIMARY KEY (task_id, version_no, item_id)
);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES tasks(id),
  version_no INTEGER,
  author_type TEXT NOT NULL,
  author_id INTEGER,
  author_name TEXT,
  body TEXT NOT NULL,
  internal INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  client_id INTEGER REFERENCES clients(id),
  task_id INTEGER REFERENCES tasks(id),
  event TEXT NOT NULL,
  message TEXT NOT NULL,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notif_user ON notifications(user_id, read_at);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  path TEXT NOT NULL,
  uploaded_by INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('staff','client')),
  subject_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
`);

// ---- migrations for databases created by earlier versions ----
(function migrate() {
  const usersSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get().sql;
  const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (ROLES.some((r) => !usersSql.includes(`'${r}'`))) {
    // SQLite cannot alter a CHECK constraint: rebuild the table, keeping every row and id.
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE users_new (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        role TEXT NOT NULL CHECK (role IN (${ROLE_SQL})),
        password_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
        must_change_pw INTEGER NOT NULL DEFAULT 0);
        INSERT INTO users_new (id, name, email, role, password_hash, active, created_at, must_change_pw)
          SELECT id, name, email, role, password_hash, active, created_at, ${userCols.includes('must_change_pw') ? 'must_change_pw' : '0'} FROM users;
        DROP TABLE users;
        ALTER TABLE users_new RENAME TO users;`);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    finally { db.exec('PRAGMA foreign_keys = ON'); }
  } else if (!userCols.includes('must_change_pw')) db.exec('ALTER TABLE users ADD COLUMN must_change_pw INTEGER NOT NULL DEFAULT 0');
  const clientCols = db.prepare('PRAGMA table_info(clients)').all().map((c) => c.name);
  if (!clientCols.includes('caption_rules')) db.exec("ALTER TABLE clients ADD COLUMN caption_rules TEXT NOT NULL DEFAULT '{}'");
  const taskCols = db.prepare('PRAGMA table_info(tasks)').all().map((c) => c.name);
  if (!taskCols.includes('designer_id')) db.exec('ALTER TABLE tasks ADD COLUMN designer_id INTEGER REFERENCES users(id)');
})();

const now = () => new Date().toISOString();
const one = (sql, ...p) => db.prepare(sql).get(...p);
const all = (sql, ...p) => db.prepare(sql).all(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

function nextTaskCode() {
  const row = one("SELECT value FROM settings WHERE key = 'next_task_no'");
  const n = row ? Number(row.value) : 1001;
  run("INSERT INTO settings(key, value) VALUES ('next_task_no', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", String(n + 1));
  return 'BM-' + n;
}

module.exports = { ROLES, db, one, all, run, tx, now, nextTaskCode, DATA_DIR, UPLOAD_DIR };
