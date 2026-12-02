'use strict';
// B-Mark Client Approval Portal — zero-dependency Node 22 server.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { one, all, run, now, UPLOAD_DIR } = require('./lib/db');
const sec = require('./lib/security');
const wf = require('./lib/workflow');
const settings = require('./lib/settings');
const { normalizeAsset, checkDriveAccess, fileIdsIn, AssetError, UPLOAD_MIME } = require('./lib/assets');

const PORT = Number(process.env.PORT || 4400);
const SECURE_COOKIES = process.env.SECURE_COOKIES === '1';
const TRUST_PROXY = process.env.TRUST_PROXY === '1'; // behind Fly/Render/nginx: real client IP is in X-Forwarded-For
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
const PUBLIC = path.join(__dirname, 'public');

// ---------------- helpers ----------------
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const deny = (msg = 'Not allowed.') => { throw new HttpError(403, msg); };
const notFound = (msg = 'Not found.') => { throw new HttpError(404, msg); };

function send(res, code, body, headers = {}) {
  const json = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(json);
}
async function readBody(req, limit = 2 * 1024 * 1024) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw new HttpError(413, 'Request too large.'); chunks.push(c); }
  return Buffer.concat(chunks);
}
async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, 'Invalid JSON.'); }
}
const clientIp = (req) => (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || 'unknown';

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  ...(SECURE_COOKIES ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
};
const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' https:",
  "frame-src 'self' https://drive.google.com https://docs.google.com",
  "connect-src 'self'",
  "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

// ---------------- auth context ----------------
function staffFrom(req) {
  const s = sec.readSession('staff', sec.parseCookies(req.headers.cookie)[sec.COOKIE.staff]);
  if (!s) return null;
  const u = one('SELECT id, name, email, role, active, must_change_pw FROM users WHERE id = ?', s.subject_id);
  return u && u.active ? u : null;
}
function clientFrom(req) {
  const s = sec.readSession('client', sec.parseCookies(req.headers.cookie)[sec.COOKIE.client]);
  if (!s) return null;
  const c = one('SELECT id, code, name, slug, active FROM clients WHERE id = ?', s.subject_id);
  return c && c.active ? c : null;
}
const requireStaff = (req, roles) => {
  const u = staffFrom(req);
  if (!u) throw new HttpError(401, 'Please sign in.');
  // A temporary password must be replaced before anything else works.
  if (u.must_change_pw && settings.get('staff_password_required') && !req.url.startsWith('/api/auth/')) throw new HttpError(403, 'Please change your temporary password first.');
  if (roles && !roles.includes(u.role) && !(u.role === 'owner' && roles.includes('admin'))) deny();
  return u;
};
const lockMsg = () => `Too many attempts. Try again in ${settings.get('lockout_minutes')} minutes.`;
const requireClient = (req) => {
  if (settings.get('portal_maintenance')) throw new HttpError(503, settings.get('maintenance_message'));
  const c = clientFrom(req);
  if (!c) throw new HttpError(401, 'Please sign in.');
  return c;
};

// ---------------- serialisers ----------------
const userOut = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, roleLabel: wf.ROLE_LABEL[u.role], active: !!u.active, mustChangePw: !!u.must_change_pw && settings.get('staff_password_required') });
const portalUrl = (req, slug) => `${PUBLIC_URL || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`}/c/${slug}`;

function taskRow(t) {
  return {
    id: t.id, code: t.code, title: t.title, status: t.status, statusLabel: wf.STATUS_LABEL[t.status], due_date: t.due_date,
    client_id: t.client_id, client_name: t.client_name, type_id: t.type_id, type_name: t.type_name, owner_id: t.owner_id, owner_name: t.owner_name, designer_id: t.designer_id, designer_name: t.designer_name,
    current_version: t.current_version, published_version: t.published_version, updated_at: t.updated_at, created_at: t.created_at,
  };
}
const TASK_SELECT = `SELECT t.*, c.name AS client_name, ty.name AS type_name, u.name AS owner_name, d.name AS designer_name FROM tasks t
  JOIN clients c ON c.id = t.client_id JOIN task_types ty ON ty.id = t.type_id JOIN users u ON u.id = t.owner_id LEFT JOIN users d ON d.id = t.designer_id`;

function loadTask(id) {
  const t = one(`${TASK_SELECT} WHERE t.id = ?`, Number(id));
  if (!t) notFound('Task not found.');
  return t;
}

function itemReviews(taskId, version) {
  const out = {};
  for (const r of all('SELECT item_id, decision, note, decided_at FROM item_reviews WHERE task_id = ? AND version_no = ?', taskId, version)) out[r.item_id] = r;
  return out;
}

function staffTaskDetail(user, t) {
  const type = wf.getType(t.type_id);
  const draft = JSON.parse(t.draft);
  const versions = all('SELECT v.version_no, v.title, v.submitted_at, u.name AS submitted_by FROM task_versions v LEFT JOIN users u ON u.id = v.submitted_by WHERE v.task_id = ? ORDER BY v.version_no DESC', t.id);
  let previewView;
  try {
    const norm = wf.normalizeData(type, draft, false);
    const snap = { type, itemTypes: {} };
    for (const it of norm.items || []) snap.itemTypes[it.type_id] = wf.getType(it.type_id);
    previewView = wf.buildView(snap, norm, '/api/files/', false);
  } catch { previewView = null; }
  let published = null;
  if (t.published_version) {
    const v = one('SELECT * FROM task_versions WHERE task_id = ? AND version_no = ?', t.id, t.published_version);
    published = { version: v.version_no, view: wf.buildView(JSON.parse(v.type_snapshot), JSON.parse(v.data), '/api/files/', false), reviews: itemReviews(t.id, v.version_no) };
  }
  const itemTypes = {};
  for (const it of draft.items || []) { const ty = wf.getType(it.type_id); if (ty) itemTypes[ty.id] = ty; }
  return {
    task: taskRow(t), type, itemTypes, draft, versions, published, preview: previewView,
    permissions: wf.permissions(user, t),
    parent: t.parent_task_id ? one('SELECT id, code, title FROM tasks WHERE id = ?', t.parent_task_id) : null,
    children: all('SELECT id, code, title, status FROM tasks WHERE parent_task_id = ?', t.id),
    audit: all('SELECT * FROM audit_log WHERE task_id = ? ORDER BY id DESC', t.id),
    comments: all('SELECT * FROM comments WHERE task_id = ? ORDER BY id DESC', t.id),
    client: { ...one('SELECT c.id, c.name, c.account_manager_id, u.name AS account_manager FROM clients c LEFT JOIN users u ON u.id = c.account_manager_id WHERE c.id = ?', t.client_id), rules: settings.get('feature_caption_rules') ? wf.captionRules(t.client_id) : null },
  };
}

// Client view: only published (internally double-approved) version, only client-visible fields.
function clientTaskDetail(client, t) {
  const v = one('SELECT * FROM task_versions WHERE task_id = ? AND version_no = ?', t.id, t.published_version);
  const view = wf.buildView(JSON.parse(v.type_snapshot), JSON.parse(v.data), '/api/portal/files/', false);
  const myComment = one("SELECT body, updated_at FROM comments WHERE task_id = ? AND version_no = ? AND author_type = 'client'", t.id, t.published_version);
  const decision = one("SELECT action, feedback, created_at FROM audit_log WHERE task_id = ? AND version_no = ? AND actor_type = 'client' AND action IN ('client_approved','client_approved_plan','client_rejected','client_requested_changes') ORDER BY id DESC LIMIT 1", t.id, t.published_version);
  return {
    id: t.id, code: t.code, title: v.title, date: t.due_date, status: wf.clientStatus(t), canAct: t.status === 'pending_client',
    view, reviews: itemReviews(t.id, t.published_version), comment: myComment || null, decision: decision || null,
    portal: { allowComments: settings.get('allow_client_comments'), allowApproveAll: settings.get('allow_plan_approve_all') },
  };
}

// ---------------- routes ----------------
const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler });
};

// ---- staff auth ----
route('POST', '/api/auth/login', async (req, res) => {
  const { email, password } = await readJson(req);
  const key = 'staff:' + clientIp(req) + ':' + String(email || '').toLowerCase();
  if (sec.isLocked(key)) throw new HttpError(429, lockMsg());
  const u = one('SELECT * FROM users WHERE email = ? AND active = 1', String(email || ''));
  const needPw = settings.get('staff_password_required');
  if (!u || (needPw && !sec.verifyPassword(password || '', u.password_hash))) { sec.recordFailure(key); throw new HttpError(401, needPw ? 'Wrong email or password.' : 'No active team account with this email.'); }
  sec.clearFailures(key);
  const token = sec.createSession('staff', u.id);
  send(res, 200, { user: userOut(u) }, { 'Set-Cookie': sec.cookieHeader(sec.COOKIE.staff, token, sec.SESSION_TTL.staff, SECURE_COOKIES) });
});
// Public: tells the sign-in screen whether to ask for a password.
route('GET', '/api/auth/config', async (req, res) => send(res, 200, { passwordRequired: settings.get('staff_password_required') }));
route('POST', '/api/auth/logout', async (req, res) => {
  sec.destroySession(sec.parseCookies(req.headers.cookie)[sec.COOKIE.staff]);
  send(res, 200, { ok: true }, { 'Set-Cookie': sec.cookieHeader(sec.COOKIE.staff, '', 0, SECURE_COOKIES) });
});
route('POST', '/api/auth/password', async (req, res) => {
  const u = requireStaff(req);
  const b = await readJson(req);
  const row = one('SELECT password_hash FROM users WHERE id = ?', u.id);
  const key = 'pw:' + u.id;
  if (sec.isLocked(key)) throw new HttpError(429, lockMsg());
  if (!sec.verifyPassword(b.current || '', row.password_hash)) { sec.recordFailure(key); throw new HttpError(400, 'Current password is wrong.'); }
  if (String(b.next || '').length < 10) throw new HttpError(400, 'New password must be at least 10 characters.');
  if (sec.verifyPassword(b.next, row.password_hash)) throw new HttpError(400, 'Choose a password different from the current one.');
  run('UPDATE users SET password_hash = ?, must_change_pw = 0 WHERE id = ?', sec.hashPassword(b.next), u.id);
  sec.destroySubjectSessions('staff', u.id);
  const token = sec.createSession('staff', u.id);
  send(res, 200, { ok: true }, { 'Set-Cookie': sec.cookieHeader(sec.COOKIE.staff, token, sec.SESSION_TTL.staff, SECURE_COOKIES) });
});
route('GET', '/api/auth/me', async (req, res) => {
  const u = staffFrom(req);
  if (!u) return send(res, 401, { error: 'Not signed in.' });
  const unread = one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', u.id).n;
  const v = settings.values();
  send(res, 200, { user: userOut(u), unread, meta: { statuses: wf.STATUS_LABEL, roles: wf.ROLE_LABEL, platforms: wf.PLATFORMS, fieldTypes: wf.FIELD_TYPES, layouts: wf.LAYOUTS,
    settings: { workspace_name: v.workspace_name, require_hsm: v.require_hsm, require_approve_note: v.require_approve_note, feature_reject_tags: v.feature_reject_tags, reject_tags: v.reject_tags,
      feature_caption_rules: v.feature_caption_rules, caption_max_chars: v.caption_max_chars, feature_at_risk: v.feature_at_risk, allowed_upload_types: v.allowed_upload_types, max_upload_mb: v.max_upload_mb, allow_external_links: v.allow_external_links, staff_password_required: v.staff_password_required, client_password_required: v.client_password_required } } });
});

// ---- overview ----
route('GET', '/api/overview', async (req, res) => {
  const u = requireStaff(req);
  const myQueue = {
    head_social: "t.status = 'pending_hsm'",
    account_manager: "t.status = 'pending_am' AND (c.account_manager_id IS NULL OR c.account_manager_id = " + Number(u.id) + ')',
    creator: "t.status IN ('draft','changes_requested') AND t.owner_id = " + Number(u.id),
    designer: "t.status IN ('draft','changes_requested') AND t.designer_id = " + Number(u.id),
    admin: "t.status IN ('pending_hsm','pending_am')",
    owner: "t.status IN ('pending_hsm','pending_am')",
  }[u.role];
  const riskDays = settings.get('at_risk_days');
  const today = settings.localDate();
  const riskTo = settings.localDate(riskDays);
  const since = new Date(Date.now() - 7 * 864e5).toISOString();
  send(res, 200, {
    cards: {
      activeClients: one('SELECT COUNT(*) AS n FROM clients WHERE active = 1').n,
      pendingInternal: one("SELECT COUNT(*) AS n FROM tasks WHERE status IN ('pending_hsm','pending_am')").n,
      pendingClient: one("SELECT COUNT(*) AS n FROM tasks WHERE status = 'pending_client'").n,
      clientFeedback: one("SELECT COUNT(*) AS n FROM audit_log WHERE actor_type = 'client' AND created_at >= ?", since).n,
      changesRequested: one("SELECT COUNT(*) AS n FROM tasks WHERE status = 'changes_requested'").n,
    },
    myQueue: all(`${TASK_SELECT} WHERE ${myQueue} ORDER BY t.updated_at DESC LIMIT 12`).map(taskRow),
    activity: all(`SELECT a.*, t.code, t.title FROM audit_log a JOIN tasks t ON t.id = a.task_id ORDER BY a.id DESC LIMIT 15`),
    atRisk: settings.get('feature_at_risk') ? all(`${TASK_SELECT} WHERE t.status <> 'approved' AND t.due_date IS NOT NULL AND t.due_date <= ? ORDER BY t.due_date LIMIT 20`, riskTo).map((t) => ({ ...taskRow(t), overdue: t.due_date < today })) : null,
    riskDays,
  });
});

// ---- users (admin) ----
route('GET', '/api/users', async (req, res) => {
  const u = requireStaff(req);
  const rows = all('SELECT * FROM users ORDER BY active DESC, name');
  send(res, 200, { users: rows.filter((r) => wf.isAdmin(u) || r.active).map(userOut) });
});
route('POST', '/api/users', async (req, res) => {
  const me = requireStaff(req, ['admin']);
  const b = await readJson(req);
  if (!wf.ROLE_LABEL[b.role]) throw new HttpError(400, 'Choose a role.');
  if (b.role === 'owner' && me.role !== 'owner') deny('Only the System Owner can create another owner.');
  if (!String(b.name || '').trim() || !/^\S+@\S+\.\S+$/.test(b.email || '')) throw new HttpError(400, 'Name and a valid email are required.');
  if (one('SELECT 1 FROM users WHERE email = ?', b.email)) throw new HttpError(409, 'That email already exists.');
  const pw = b.password && String(b.password).length >= 10 ? String(b.password) : sec.generatePassword();
  run('INSERT INTO users(name, email, role, password_hash, active, created_at, must_change_pw) VALUES (?,?,?,?,1,?,1)', b.name.trim(), b.email.trim(), b.role, sec.hashPassword(pw), now());
  auditSystem(me, `Created account ${b.name.trim()} <${b.email.trim()}> as ${wf.ROLE_LABEL[b.role]}`);
  send(res, 201, { ok: true, password: b.password ? undefined : pw });
});
route('PUT', '/api/users/:id', async (req, res, p) => {
  const admin = requireStaff(req, ['admin']);
  const b = await readJson(req);
  const u = one('SELECT * FROM users WHERE id = ?', Number(p.id)) || notFound();
  if (u.id === admin.id && (b.active === false || (b.role && b.role !== u.role))) throw new HttpError(400, 'You cannot change your own role or deactivate yourself.');
  const role = b.role && wf.ROLE_LABEL[b.role] ? b.role : u.role;
  if ((u.role === 'owner' || role === 'owner') && admin.role !== 'owner') deny('Only the System Owner can change owner accounts.');
  if (u.role === 'owner' && (role !== 'owner' || b.active === false) && one("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND active = 1").n <= 1) throw new HttpError(400, 'There must always be at least one active System Owner.');
  run('UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?', String(b.name || u.name).trim(), role, b.active === false ? 0 : 1, u.id);
  if (b.active === false) sec.destroySubjectSessions('staff', u.id);
  let password;
  if (b.resetPassword) { password = sec.generatePassword(); run('UPDATE users SET password_hash = ?, must_change_pw = 1 WHERE id = ?', sec.hashPassword(password), u.id); sec.destroySubjectSessions('staff', u.id); }
  // Every account change is traceable in Settings → Audit log.
  if (role !== u.role) auditSystem(admin, `Role of ${u.name} <${u.email}>: ${wf.ROLE_LABEL[u.role]} → ${wf.ROLE_LABEL[role]}`);
  if ((b.active === false) !== !u.active) auditSystem(admin, `${b.active === false ? 'Disabled' : 'Enabled'} account ${u.name} <${u.email}>`);
  if (b.resetPassword) auditSystem(admin, `Reset password for ${u.name} <${u.email}>`);
  send(res, 200, { ok: true, password });
});

// ---- clients ----
function clientOut(req, c, withSecret) {
  return {
    id: c.id, code: c.code, name: c.name, active: !!c.active, account_manager_id: c.account_manager_id, account_manager: c.account_manager || null,
    internal_notes: c.internal_notes, has_password: !!c.password_hash, password_set_at: c.password_set_at,
    portal_url: withSecret ? portalUrl(req, c.slug) : undefined,
    caption_rules: wf.captionRules(c.id),
    counts: c.counts,
  };
}
route('GET', '/api/clients', async (req, res) => {
  requireStaff(req);
  const rows = all(`SELECT c.*, u.name AS account_manager,
     (SELECT COUNT(*) FROM tasks WHERE client_id = c.id) AS total,
     (SELECT COUNT(*) FROM tasks WHERE client_id = c.id AND status = 'pending_client') AS pending_client,
     (SELECT COUNT(*) FROM tasks WHERE client_id = c.id AND status IN ('pending_hsm','pending_am')) AS pending_internal
     FROM clients c LEFT JOIN users u ON u.id = c.account_manager_id ORDER BY c.active DESC, c.name`);
  send(res, 200, { clients: rows.map((c) => clientOut(req, { ...c, counts: { total: c.total, pending_client: c.pending_client, pending_internal: c.pending_internal } }, true)) });
});
route('GET', '/api/clients/:id', async (req, res, p) => {
  requireStaff(req);
  const c = one('SELECT c.*, u.name AS account_manager FROM clients c LEFT JOIN users u ON u.id = c.account_manager_id WHERE c.id = ?', Number(p.id)) || notFound();
  send(res, 200, { client: clientOut(req, c, true), tasks: all(`${TASK_SELECT} WHERE t.client_id = ? ORDER BY t.id DESC`, c.id).map(taskRow) });
});
const canManageClients = ['admin', 'account_manager'];
function validAM(id) {
  if (!id) return null;
  const u = one("SELECT id FROM users WHERE id = ? AND role = 'account_manager'", Number(id));
  if (!u) throw new HttpError(400, 'Assigned account manager must have the Account Manager role.');
  return u.id;
}
route('POST', '/api/clients', async (req, res) => {
  requireStaff(req, canManageClients);
  const b = await readJson(req);
  const name = String(b.name || '').trim();
  if (!name) throw new HttpError(400, 'Client name is required.');
  const code = String(b.code || name).toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20);
  if (one('SELECT 1 FROM clients WHERE code = ?', code)) throw new HttpError(409, 'Client identifier already exists.');
  const pw = sec.generatePassword();
  run('INSERT INTO clients(code, name, slug, password_hash, password_set_at, active, account_manager_id, internal_notes, created_at) VALUES (?,?,?,?,?,1,?,?,?)',
    code, name, sec.randomSlug(), sec.hashPassword(pw), now(), validAM(b.account_manager_id), String(b.internal_notes || ''), now());
  const c = one('SELECT * FROM clients WHERE code = ?', code);
  send(res, 201, { client: clientOut(req, c, true), password: pw });
});
route('PUT', '/api/clients/:id', async (req, res, p) => {
  requireStaff(req, canManageClients);
  const b = await readJson(req);
  const c = one('SELECT * FROM clients WHERE id = ?', Number(p.id)) || notFound();
  if (b.caption_rules !== undefined) {
    const r = b.caption_rules || {};
    const banned = (Array.isArray(r.banned) ? r.banned : String(r.banned || '').split(/[,\n]/)).map((w) => String(w).trim().slice(0, 60)).filter(Boolean).slice(0, 100);
    const max = r.max_chars ? Math.round(Number(r.max_chars)) : null;
    if (max !== null && (!Number.isFinite(max) || max < 20 || max > 10000)) throw new HttpError(400, 'Max caption length must be between 20 and 10000.');
    run('UPDATE clients SET caption_rules = ? WHERE id = ?', JSON.stringify({ banned: [...new Set(banned)], max_chars: max, notes: String(r.notes || '').slice(0, 1000) }), c.id);
  }
  run('UPDATE clients SET name = ?, active = ?, account_manager_id = ?, internal_notes = ? WHERE id = ?',
    String(b.name ?? c.name).trim() || c.name, b.active === false ? 0 : 1, b.account_manager_id === undefined ? c.account_manager_id : validAM(b.account_manager_id), String(b.internal_notes ?? c.internal_notes), c.id);
  if (b.active === false) sec.destroySubjectSessions('client', c.id);
  send(res, 200, { ok: true });
});
route('POST', '/api/clients/:id/password', async (req, res, p) => {
  requireStaff(req, canManageClients);
  const b = await readJson(req);
  const c = one('SELECT * FROM clients WHERE id = ?', Number(p.id)) || notFound();
  const pw = b.password ? String(b.password) : sec.generatePassword();
  if (pw.length < settings.get('client_password_min')) throw new HttpError(400, `Password must be at least ${settings.get('client_password_min')} characters.`);
  run('UPDATE clients SET password_hash = ?, password_set_at = ? WHERE id = ?', sec.hashPassword(pw), now(), c.id);
  sec.destroySubjectSessions('client', c.id);
  send(res, 200, { password: pw });
});
route('POST', '/api/clients/:id/rotate-link', async (req, res, p) => {
  requireStaff(req, ['admin']);
  const c = one('SELECT * FROM clients WHERE id = ?', Number(p.id)) || notFound();
  const slug = sec.randomSlug();
  run('UPDATE clients SET slug = ? WHERE id = ?', slug, c.id);
  sec.destroySubjectSessions('client', c.id);
  send(res, 200, { portal_url: portalUrl(req, slug) });
});

// ---- task types (builder) ----
route('GET', '/api/task-types', async (req, res) => {
  requireStaff(req);
  send(res, 200, { types: all('SELECT * FROM task_types ORDER BY sort, id').map(wf.parseType) });
});
route('POST', '/api/task-types', async (req, res) => {
  requireStaff(req, ['admin']);
  const cfg = wf.validateTypeConfig(await readJson(req));
  const sort = one('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM task_types').s;
  const r = run('INSERT INTO task_types(name, description, client_label, kind, layout, fields, show_caption, show_date, show_platform, active, sort, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    cfg.name, cfg.description, cfg.client_label, cfg.kind, cfg.layout, JSON.stringify(cfg.fields), +cfg.show_caption, +cfg.show_date, +cfg.show_platform, +cfg.active, sort, now());
  send(res, 201, { type: wf.getType(Number(r.lastInsertRowid)) });
});
route('PUT', '/api/task-types/:id', async (req, res, p) => {
  requireStaff(req, ['admin']);
  const t = wf.getType(Number(p.id)) || notFound();
  const cfg = wf.validateTypeConfig(await readJson(req));
  const used = one('SELECT 1 FROM tasks WHERE type_id = ? LIMIT 1', t.id);
  if (used && cfg.kind !== t.kind) throw new HttpError(400, 'This type is already in use — its kind (single / plan) cannot change.');
  run('UPDATE task_types SET name = ?, description = ?, client_label = ?, kind = ?, layout = ?, fields = ?, show_caption = ?, show_date = ?, show_platform = ?, active = ?, updated_at = ? WHERE id = ?',
    cfg.name, cfg.description, cfg.client_label, cfg.kind, cfg.layout, JSON.stringify(cfg.fields), +cfg.show_caption, +cfg.show_date, +cfg.show_platform, +cfg.active, now(), t.id);
  send(res, 200, { type: wf.getType(t.id) });
});

// ---- tasks ----
route('GET', '/api/tasks', async (req, res, p, q) => {
  requireStaff(req);
  const where = [], args = [];
  const add = (sql, v) => { where.push(sql); args.push(v); };
  if (q.get('client')) add('t.client_id = ?', Number(q.get('client')));
  if (q.get('type')) add('t.type_id = ?', Number(q.get('type')));
  if (q.get('status')) add('t.status = ?', q.get('status'));
  if (q.get('owner')) add('t.owner_id = ?', Number(q.get('owner')));
  if (q.get('designer')) add('t.designer_id = ?', Number(q.get('designer')));
  if (q.get('from')) add('t.due_date >= ?', q.get('from'));
  if (q.get('to')) add('t.due_date <= ?', q.get('to'));
  if (q.get('q')) { where.push('(t.title LIKE ? OR t.code LIKE ?)'); args.push(`%${q.get('q')}%`, `%${q.get('q')}%`); }
  const rows = all(`${TASK_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY t.id DESC LIMIT 500`, ...args);
  send(res, 200, { tasks: rows.map(taskRow) });
});
route('POST', '/api/tasks', async (req, res) => {
  const u = requireStaff(req);
  const t = wf.createTask(u, await readJson(req));
  send(res, 201, { id: t.id });
});
route('GET', '/api/tasks/:id', async (req, res, p) => {
  const u = requireStaff(req);
  send(res, 200, staffTaskDetail(u, loadTask(p.id)));
});
route('PUT', '/api/tasks/:id', async (req, res, p) => {
  const u = requireStaff(req);
  wf.saveDraft(u, loadTask(p.id), await readJson(req));
  send(res, 200, staffTaskDetail(u, loadTask(p.id)));
});
route('DELETE', '/api/tasks/:id', async (req, res, p) => {
  const u = requireStaff(req);
  const t = loadTask(p.id);
  if (!wf.permissions(u, t).canDelete) deny('Only never-submitted drafts can be deleted.');
  run('DELETE FROM notifications WHERE task_id = ?', t.id);
  run('DELETE FROM comments WHERE task_id = ?', t.id);
  run('DELETE FROM audit_log WHERE task_id = ?', t.id);
  run('DELETE FROM tasks WHERE id = ?', t.id);
  send(res, 200, { ok: true });
});
route('POST', '/api/tasks/:id/submit', async (req, res, p) => {
  const u = requireStaff(req);
  const b = await readJson(req);
  if (b.title !== undefined || b.draft !== undefined) wf.saveDraft(u, loadTask(p.id), b);
  wf.submit(u, loadTask(p.id), b.note);
  send(res, 200, staffTaskDetail(u, loadTask(p.id)));
});
route('POST', '/api/tasks/:id/review', async (req, res, p) => {
  const u = requireStaff(req);
  const b = await readJson(req);
  if (!['approve', 'reject'].includes(b.decision)) throw new HttpError(400, 'Invalid decision.');
  wf.review(u, loadTask(p.id), b.decision, b.feedback, b.tag);
  send(res, 200, staffTaskDetail(u, loadTask(p.id)));
});
route('POST', '/api/tasks/:id/designer', async (req, res, p) => {
  const u = requireStaff(req);
  wf.assignDesigner(u, loadTask(p.id), (await readJson(req)).designer_id);
  send(res, 200, staffTaskDetail(u, loadTask(p.id)));
});
route('POST', '/api/tasks/:id/artwork-ready', async (req, res, p) => {
  const u = requireStaff(req);
  wf.artworkReady(u, loadTask(p.id), (await readJson(req)).note);
  send(res, 200, staffTaskDetail(u, loadTask(p.id)));
});
route('POST', '/api/tasks/:id/comments', async (req, res, p) => {
  const u = requireStaff(req);
  wf.internalComment(u, loadTask(p.id), (await readJson(req)).body);
  send(res, 200, staffTaskDetail(u, loadTask(p.id)));
});
route('POST', '/api/tasks/:id/split', async (req, res, p) => {
  const u = requireStaff(req);
  const child = wf.splitRevision(u, loadTask(p.id));
  send(res, 200, { child_id: child.id, child_code: child.code });
});
route('GET', '/api/tasks/:id/versions/:v', async (req, res, p) => {
  requireStaff(req);
  const v = one('SELECT * FROM task_versions WHERE task_id = ? AND version_no = ?', Number(p.id), Number(p.v)) || notFound();
  send(res, 200, { version: v.version_no, title: v.title, submitted_at: v.submitted_at, view: wf.buildView(JSON.parse(v.type_snapshot), JSON.parse(v.data), '/api/files/', true), reviews: itemReviews(Number(p.id), v.version_no) });
});

// ---- assets ----
route('POST', '/api/assets/check', async (req, res) => {
  requireStaff(req);
  const b = await readJson(req);
  let asset;
  try { asset = normalizeAsset(b); } catch (e) { if (e instanceof AssetError) throw new HttpError(400, e.message); throw e; }
  let live = { checked: false };
  if (asset.kind === 'drive') { try { live = await checkDriveAccess(asset.driveId); } catch { live = { checked: false }; } }
  if (live.checked && !live.ok) throw new HttpError(400, live.reason);
  if (live.ok && live.name) asset.name = live.name;
  if (live.ok && live.mimeType) asset.media = /^image\//.test(live.mimeType) ? 'image' : /^video\//.test(live.mimeType) ? 'video' : live.mimeType === 'application/pdf' ? 'pdf' : asset.media;
  send(res, 200, { asset, live });
});
route('POST', '/api/files', async (req, res) => {
  const u = requireStaff(req, ['admin', 'creator', 'head_social', 'account_manager', 'designer']);
  const mime = String(req.headers['content-type'] || '').split(';')[0].trim();
  const allowed = settings.get('allowed_upload_types');
  if (!UPLOAD_MIME[mime] || !allowed.includes(mime)) throw new HttpError(415, 'Allowed: ' + allowed.map((m) => settings.UPLOAD_TYPES[m]).join(', ') + '.');
  const buf = await readBody(req, settings.get('max_upload_mb') * 1024 * 1024);
  if (!buf.length) throw new HttpError(400, 'Empty file.');
  const id = crypto.randomBytes(12).toString('hex');
  const name = decodeURIComponent(String(req.headers['x-file-name'] || 'upload')).replace(/[^\w.\- ()]+/g, '_').slice(0, 160);
  fs.writeFileSync(path.join(UPLOAD_DIR, id), buf);
  run('INSERT INTO files(id, name, mime, size, path, uploaded_by, created_at) VALUES (?,?,?,?,?,?,?)', id, name, mime, buf.length, id, u.id, now());
  send(res, 201, { asset: { kind: 'file', fileId: id, name, mime, media: UPLOAD_MIME[mime] } });
});
function streamFile(req, res, f) {
  const p = path.join(UPLOAD_DIR, path.basename(f.path));
  if (!fs.existsSync(p)) notFound();
  const size = fs.statSync(p).size;
  const headers = {
    ...SECURITY_HEADERS, 'X-Frame-Options': 'SAMEORIGIN', 'Content-Type': f.mime, 'Cache-Control': 'private, max-age=3600', 'Accept-Ranges': 'bytes',
    'Content-Disposition': `inline; filename="${f.name.replace(/[^\w.\- ()]/g, '_')}"`,
  };
  // SVGs (seed artwork only — uploads reject SVG) can carry script: neutralise if opened directly.
  if (f.mime === 'image/svg+xml') headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    return fs.createReadStream(p, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': size });
  fs.createReadStream(p).pipe(res);
}
route('GET', '/api/files/:id', async (req, res, p) => {
  requireStaff(req);
  streamFile(req, res, one('SELECT * FROM files WHERE id = ?', p.id) || notFound());
});

// ---- notifications ----
route('GET', '/api/notifications', async (req, res) => {
  const u = requireStaff(req);
  send(res, 200, { notifications: all('SELECT n.*, t.code FROM notifications n LEFT JOIN tasks t ON t.id = n.task_id WHERE n.user_id = ? ORDER BY n.id DESC LIMIT 100', u.id) });
});
route('POST', '/api/notifications/read', async (req, res) => {
  const u = requireStaff(req);
  const b = await readJson(req);
  if (b.all) run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now(), u.id);
  else for (const id of b.ids || []) run('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?', now(), Number(id), u.id);
  send(res, 200, { ok: true });
});

// ================= SETTINGS (System Owner only) =================
const ownerOnly = (req) => requireStaff(req, ['owner']);
function auditSettings(user, changes, action = 'settings_changed') {
  const fmt = (v) => Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v === '' ? '(empty)' : v);
  for (const c of changes) {
    run('INSERT INTO audit_log(task_id, actor_type, actor_id, actor_name, action, feedback, created_at) VALUES (NULL,?,?,?,?,?,?)',
      'staff', user.id, `${user.name} (${wf.ROLE_LABEL[user.role]})`, action, `${c.label}: ${fmt(c.from)} → ${fmt(c.to)}`, now());
  }
}
function auditSystem(user, text) {
  run('INSERT INTO audit_log(task_id, actor_type, actor_id, actor_name, action, feedback, created_at) VALUES (NULL,?,?,?,?,?,?)',
    'staff', user.id, `${user.name} (${wf.ROLE_LABEL[user.role]})`, 'system_action', text, now());
}
route('GET', '/api/settings', async (req, res) => {
  ownerOnly(req);
  send(res, 200, { schema: settings.SCHEMA, values: settings.values(),
    stats: {
      staffSessions: one("SELECT COUNT(*) AS n FROM sessions WHERE kind = 'staff' AND expires_at > ?", Date.now()).n,
      clientSessions: one("SELECT COUNT(*) AS n FROM sessions WHERE kind = 'client' AND expires_at > ?", Date.now()).n,
      users: one('SELECT COUNT(*) AS n FROM users WHERE active = 1').n, clients: one('SELECT COUNT(*) AS n FROM clients').n,
      tasks: one('SELECT COUNT(*) AS n FROM tasks').n, files: one('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM files').bytes,
    } });
});
route('PUT', '/api/settings', async (req, res) => {
  const u = ownerOnly(req);
  let changes;
  try { changes = settings.update(await readJson(req)); }
  catch (e) { if (e instanceof settings.SettingsError) throw new HttpError(400, e.message); throw e; }
  auditSettings(u, changes);
  send(res, 200, { values: settings.values(), changed: changes.length });
});
route('POST', '/api/settings/reset', async (req, res) => {
  const u = ownerOnly(req);
  const { group } = await readJson(req);
  if (!settings.SCHEMA.some((g) => g.group === group)) throw new HttpError(400, 'Unknown section.');
  auditSettings(u, settings.reset(group), 'settings_reset');
  send(res, 200, { values: settings.values() });
});
route('POST', '/api/settings/sign-out-all', async (req, res) => {
  const u = ownerOnly(req);
  const { kind } = await readJson(req);
  if (!['staff', 'client'].includes(kind)) throw new HttpError(400, 'Invalid kind.');
  sec.destroyAllSessions(kind, kind === 'staff' ? sec.parseCookies(req.headers.cookie)[sec.COOKIE.staff] : null);
  auditSystem(u, kind === 'staff' ? 'Signed out every team session (except own)' : 'Signed out every client session');
  send(res, 200, { ok: true });
});
route('GET', '/api/settings/backup', async (req, res) => {
  const u = ownerOnly(req);
  const tmp = path.join(require('node:os').tmpdir(), `bm-backup-${crypto.randomBytes(6).toString('hex')}.db`);
  require('./lib/db').db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  auditSystem(u, 'Downloaded a database backup');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  res.writeHead(200, { 'Content-Type': 'application/vnd.sqlite3', 'Content-Disposition': `attachment; filename="bmark-approvals-${stamp}.db"`, 'Cache-Control': 'no-store' });
  const s = fs.createReadStream(tmp);
  s.pipe(res);
  s.on('close', () => fs.rm(tmp, { force: true }, () => {}));
});
route('GET', '/api/settings/audit', async (req, res, p, q) => {
  ownerOnly(req);
  const where = [], args = [];
  if (q.get('q')) { where.push('(a.actor_name LIKE ? OR a.action LIKE ? OR a.feedback LIKE ? OR t.code LIKE ?)'); const l = `%${q.get('q')}%`; args.push(l, l, l, l); }
  if (q.get('actor') === 'client') where.push("a.actor_type = 'client'");
  if (q.get('actor') === 'staff') where.push("a.actor_type = 'staff'");
  if (q.get('actor') === 'settings') where.push("a.action IN ('settings_changed','settings_reset','system_action')");
  if (q.get('from')) { where.push('a.created_at >= ?'); args.push(q.get('from')); }
  if (q.get('to')) { where.push('a.created_at < ?'); args.push(q.get('to') + 'T99'); }
  const rows = all(`SELECT a.*, t.code FROM audit_log a LEFT JOIN tasks t ON t.id = a.task_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT ${q.get('format') === 'csv' ? 20000 : 300}`, ...args);
  if (q.get('format') === 'csv') {
    const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s; };
    const head = ['time', 'task', 'version', 'item', 'actor', 'action', 'from', 'to', 'feedback'];
    const body = rows.map((r) => [r.created_at, r.code, r.version_no, r.item_id, r.actor_name, r.action, r.from_status, r.to_status, r.feedback].map(esc).join(','));
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="bmark-audit-log.csv"', 'Cache-Control': 'no-store' });
    return res.end('﻿' + [head.join(','), ...body].join('\n'));
  }
  send(res, 200, { rows });
});
route('GET', '/api/settings/insights', async (req, res) => {
  ownerOnly(req);
  const since = new Date(Date.now() - 90 * 864e5).toISOString();
  const rej = all("SELECT action, feedback, actor_type FROM audit_log WHERE created_at >= ? AND action IN ('hsm_rejected','am_rejected','client_rejected','client_requested_changes')", since);
  const byTag = {};
  for (const r of rej) { const m = /^\[([^\]]+)\]/.exec(r.feedback || ''); const k = m ? m[1] : 'Untagged'; byTag[k] = (byTag[k] || 0) + 1; }
  const byStage = { 'Head of Social Media': rej.filter((r) => r.action === 'hsm_rejected').length, 'Account Manager': rej.filter((r) => r.action === 'am_rejected').length, Client: rej.filter((r) => r.actor_type === 'client').length };
  send(res, 200, { since, total: rej.length, byTag, byStage });
});

// ================= CLIENT PORTAL API =================
route('GET', '/api/portal/:slug/info', async (req, res, p) => {
  const c = one('SELECT name, active FROM clients WHERE slug = ?', p.slug);
  if (!c || !c.active) notFound('This portal link is not active.');
  const me = clientFrom(req);
  const v = settings.values();
  const signedIn = !!(me && me.slug === p.slug);
  if (!signedIn && !v.client_password_required && !v.portal_maintenance) {
    // Link-only mode: the private 128-bit link is the credential.
    const full = one('SELECT id FROM clients WHERE slug = ? AND active = 1', p.slug);
    const token = sec.createSession('client', full.id);
    return send(res, 200, { name: c.name, signedIn: true, maintenance: null }, { 'Set-Cookie': sec.cookieHeader(sec.COOKIE.client, token, sec.SESSION_TTL.client, SECURE_COOKIES) });
  }
  send(res, 200, { name: c.name, signedIn, maintenance: v.portal_maintenance ? v.maintenance_message : null });
});
route('POST', '/api/portal/:slug/login', async (req, res, p) => {
  const key = 'client:' + clientIp(req) + ':' + p.slug;
  if (sec.isLocked(key)) throw new HttpError(429, lockMsg());
  const c = one('SELECT * FROM clients WHERE slug = ? AND active = 1', p.slug);
  const { password } = await readJson(req);
  if (!c || (settings.get('client_password_required') && !sec.verifyPassword(password || '', c.password_hash))) { sec.recordFailure(key); throw new HttpError(401, 'Wrong password.'); }
  sec.clearFailures(key);
  const token = sec.createSession('client', c.id);
  send(res, 200, { ok: true }, { 'Set-Cookie': sec.cookieHeader(sec.COOKIE.client, token, sec.SESSION_TTL.client, SECURE_COOKIES) });
});
route('POST', '/api/portal/logout', async (req, res) => {
  sec.destroySession(sec.parseCookies(req.headers.cookie)[sec.COOKIE.client]);
  send(res, 200, { ok: true }, { 'Set-Cookie': sec.cookieHeader(sec.COOKIE.client, '', 0, SECURE_COOKIES) });
});

function portalTask(client, id) {
  const t = one('SELECT * FROM tasks WHERE id = ? AND client_id = ? AND published_version IS NOT NULL', Number(id), client.id);
  if (!t) notFound('Not found.'); // same answer whether it exists for another client or not
  return t;
}
route('GET', '/api/portal/tasks', async (req, res) => {
  const c = requireClient(req);
  const rows = all(`SELECT t.*, ty.name AS type_name, ty.client_label FROM tasks t JOIN task_types ty ON ty.id = t.type_id
     WHERE t.client_id = ? AND t.published_version IS NOT NULL ORDER BY CASE t.status WHEN 'pending_client' THEN 0 ELSE 1 END, t.updated_at DESC`, c.id);
  const notes = all('SELECT id, task_id, message, created_at, read_at FROM notifications WHERE client_id = ? ORDER BY id DESC LIMIT 20', c.id);
  const v = settings.values();
  send(res, 200, {
    client: { name: c.name },
    portal: { welcome: v.portal_welcome, whatsapp: v.support_whatsapp, email: v.support_email, allowComments: v.allow_client_comments, allowApproveAll: v.allow_plan_approve_all },
    tasks: rows.map((t) => {
      const v = one('SELECT title, type_snapshot FROM task_versions WHERE task_id = ? AND version_no = ?', t.id, t.published_version);
      const snap = JSON.parse(v.type_snapshot).type;
      return { id: t.id, code: t.code, title: v.title, type: snap.client_label || snap.name, date: t.due_date, status: wf.clientStatus(t) };
    }),
    notifications: notes,
  });
});
route('GET', '/api/portal/tasks/:id', async (req, res, p) => {
  const c = requireClient(req);
  const t = portalTask(c, p.id);
  run('UPDATE notifications SET read_at = ? WHERE client_id = ? AND task_id = ? AND read_at IS NULL', now(), c.id, t.id);
  send(res, 200, clientTaskDetail(c, t));
});
route('POST', '/api/portal/tasks/:id/approve', async (req, res, p) => {
  const c = requireClient(req); wf.clientApprove(c, portalTask(c, p.id));
  send(res, 200, clientTaskDetail(c, portalTask(c, p.id)));
});
route('POST', '/api/portal/tasks/:id/reject', async (req, res, p) => {
  const c = requireClient(req); wf.clientReject(c, portalTask(c, p.id), (await readJson(req)).note);
  send(res, 200, clientTaskDetail(c, portalTask(c, p.id)));
});
route('POST', '/api/portal/tasks/:id/items/:item', async (req, res, p) => {
  const c = requireClient(req); const b = await readJson(req);
  wf.clientItemDecision(c, portalTask(c, p.id), p.item, b.decision, b.note);
  send(res, 200, clientTaskDetail(c, portalTask(c, p.id)));
});
route('POST', '/api/portal/tasks/:id/send-feedback', async (req, res, p) => {
  const c = requireClient(req); wf.clientSendFeedback(c, portalTask(c, p.id), (await readJson(req)).note);
  send(res, 200, clientTaskDetail(c, portalTask(c, p.id)));
});
route('POST', '/api/portal/tasks/:id/comment', async (req, res, p) => {
  const c = requireClient(req); wf.clientComment(c, portalTask(c, p.id), (await readJson(req)).body);
  send(res, 200, clientTaskDetail(c, portalTask(c, p.id)));
});
// A client may only fetch files referenced by a published version of one of its own tasks.
route('GET', '/api/portal/files/:id', async (req, res, p) => {
  const c = requireClient(req);
  const f = one('SELECT * FROM files WHERE id = ?', p.id) || notFound();
  const versions = all('SELECT v.data FROM tasks t JOIN task_versions v ON v.task_id = t.id AND v.version_no = t.published_version WHERE t.client_id = ?', c.id);
  if (!versions.some((v) => fileIdsIn(JSON.parse(v.data)).has(f.id))) notFound();
  streamFile(req, res, f);
});

// ---------------- static pages ----------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
function serveStatic(req, res, rel) {
  const p = path.normalize(path.join(PUBLIC, rel));
  if (!p.startsWith(PUBLIC) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return false;
  const ext = path.extname(p);
  res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache', ...(ext === '.html' ? { 'Content-Security-Policy': PAGE_CSP } : {}) });
  fs.createReadStream(p).pipe(res);
  return true;
}

// ---------------- server ----------------
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const pathname = decodeURIComponent(url.pathname);
  try {
    if (pathname.startsWith('/api/')) {
      // CSRF guard: state-changing API calls must carry the custom header (not sendable cross-site without CORS).
      if (req.method !== 'GET' && req.headers['x-bm'] !== '1') throw new HttpError(403, 'Missing request header.');
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(pathname);
        if (!m) continue;
        const params = {}; r.keys.forEach((k, i) => (params[k] = m[i + 1]));
        return await r.handler(req, res, params, url.searchParams);
      }
      throw new HttpError(404, 'Unknown endpoint.');
    }
    if (pathname === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache', ...SECURITY_HEADERS }); return res.end(settings.themeCss()); }
    if (pathname === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed.');
    if (/^\/c\/[\w-]+\/?$/.test(pathname)) return serveStatic(req, res, 'portal.html');
    if (pathname === '/' || pathname === '/app' || pathname.startsWith('/app/')) return serveStatic(req, res, 'app.html');
    if (serveStatic(req, res, pathname)) return;
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found');
  } catch (e) {
    const code = e instanceof HttpError || e instanceof wf.WorkflowError ? e.code : 500;
    if (code === 500) console.error(e);
    if (!res.headersSent) send(res, code, { error: code === 500 ? 'Something went wrong.' : e.message });
    else res.end();
  }
}
const server = http.createServer(handle);

// Client response reminders: one in-app notice per published version once it waits longer than the setting.
function runReminders() {
  try {
    if (!settings.get('feature_reminders')) return;
    const cutoff = new Date(Date.now() - settings.get('reminder_hours') * 3600e3).toISOString();
    const rows = all(`SELECT t.*, c.name AS client_name, c.account_manager_id,
        (SELECT MAX(created_at) FROM audit_log WHERE task_id = t.id AND action = 'published_to_client') AS published_at
      FROM tasks t JOIN clients c ON c.id = t.client_id WHERE t.status = 'pending_client'`);
    for (const t of rows) {
      if (!t.published_at || t.published_at > cutoff) continue;
      if (one("SELECT 1 FROM notifications WHERE task_id = ? AND event = 'client_reminder' AND created_at >= ?", t.id, t.published_at)) continue;
      const ids = t.account_manager_id ? [t.account_manager_id] : all("SELECT id FROM users WHERE role = 'account_manager' AND active = 1").map((r) => r.id);
      const hrs = Math.floor((Date.now() - new Date(t.published_at).getTime()) / 3600e3);
      for (const id of ids) run('INSERT INTO notifications(user_id, task_id, event, message, created_at) VALUES (?,?,?,?,?)', id, t.id, 'client_reminder', `${t.client_name} has not responded to ${t.code} “${t.title}” for ${hrs} hours — follow up with them.`, now());
    }
  } catch (e) { console.error('reminders:', e.message); }
}

if (require.main === module) {
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use — the portal is probably already running (open http://localhost:${PORT}), or start on another port: PORT=4401 node server.js`);
    else console.error(e);
    process.exit(1);
  });
  // Seed only after the port is ours, so a failed start never touches the database.
  server.listen(PORT, () => {
    const { seed, bootstrapProduction, ensureDemoOwner } = require('./seed');
    if (!one('SELECT 1 FROM users LIMIT 1')) {
      if (process.env.SEED_DEMO === '0') bootstrapProduction(); else seed();
    }
    if (process.env.SEED_DEMO !== '0') ensureDemoOwner();
    runReminders(); setInterval(runReminders, 15 * 60e3).unref();
    console.log(`B-Mark Approval Portal → http://localhost:${PORT}  (team dashboard)`);
  });
}
module.exports = { server, handle, runReminders };
