'use strict';
// Workflow engine: data validation, status machine, audit trail, notifications, view models.
const crypto = require('node:crypto');
const { one, all, run, tx, now, nextTaskCode } = require('./db');
const { normalizeAsset, AssetError } = require('./assets');
const settings = require('./settings');

const STATUS_LABEL = {
  draft: 'Draft',
  pending_hsm: 'Pending Head of Social Media',
  pending_am: 'Pending Account Manager',
  pending_client: 'Pending Client',
  changes_requested: 'Changes requested',
  approved: 'Approved',
};
const ROLE_LABEL = { owner: 'System Owner', admin: 'Admin', designer: 'Graphic Designer', head_social: 'Head of Social Media', account_manager: 'Account Manager', creator: 'Content Creator' };
const PLATFORMS = ['Facebook', 'Instagram', 'TikTok', 'Snapchat', 'LinkedIn', 'X', 'YouTube'];
const FIELD_TYPES = ['text', 'textarea', 'caption', 'assets', 'platforms', 'date', 'select'];
const LAYOUTS = ['static', 'carousel', 'reel', 'stories', 'banner', 'dark_ad', 'plan'];

const isAdmin = (u) => u.role === 'admin' || u.role === 'owner';
class WorkflowError extends Error { constructor(msg, code = 400) { super(msg); this.code = code; } }
const fail = (msg, code) => { throw new WorkflowError(msg, code); };

// ---------- task types ----------
function parseType(row) {
  if (!row) return null;
  return { ...row, fields: JSON.parse(row.fields), show_caption: !!row.show_caption, show_date: !!row.show_date, show_platform: !!row.show_platform, active: !!row.active };
}
const getType = (id) => parseType(one('SELECT * FROM task_types WHERE id = ?', id));
const typeSnapshot = (t) => ({ id: t.id, name: t.name, client_label: t.client_label, kind: t.kind, layout: t.layout, show_caption: t.show_caption, show_date: t.show_date, show_platform: t.show_platform, fields: t.fields });

function validateTypeConfig(body) {
  const name = String(body.name || '').trim();
  if (!name) fail('Task type name is required.');
  const kind = body.kind === 'plan' ? 'plan' : 'single';
  const layout = kind === 'plan' ? 'plan' : String(body.layout || 'static');
  if (!LAYOUTS.includes(layout) || (kind === 'single' && layout === 'plan')) fail('Invalid preview layout.');
  const seen = new Set();
  const fields = (Array.isArray(body.fields) ? body.fields : []).map((f, i) => {
    const label = String(f.label || '').trim();
    if (!label) fail(`Field ${i + 1} needs a label.`);
    if (!FIELD_TYPES.includes(f.type)) fail(`Field "${label}" has an invalid type.`);
    let key = String(f.key || label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'field_' + i;
    while (seen.has(key)) key += '_' + i;
    seen.add(key);
    const out = { key, label, client_label: String(f.client_label || '').trim(), type: f.type, required: !!f.required, client_visible: f.client_visible !== false, help: String(f.help || '').slice(0, 200) };
    if (f.type === 'select') {
      out.options = (Array.isArray(f.options) ? f.options : String(f.options || '').split(',')).map((o) => String(o).trim()).filter(Boolean);
      if (!out.options.length) fail(`Dropdown "${label}" needs at least one option.`);
    }
    if (f.type === 'assets') out.per_asset_date = !!f.per_asset_date;
    return out;
  });
  return {
    name, kind, layout, fields,
    description: String(body.description || '').slice(0, 500),
    client_label: String(body.client_label || '').slice(0, 80),
    show_caption: body.show_caption !== false, show_date: body.show_date !== false, show_platform: body.show_platform !== false,
    active: body.active !== false,
  };
}

// ---------- task data ----------
function isEmpty(v) { return v == null || v === '' || (Array.isArray(v) && v.length === 0); }

function normalizeValues(fields, values, strict, ctx) {
  const out = {};
  values = values && typeof values === 'object' ? values : {};
  for (const f of fields) {
    let v = values[f.key];
    try {
      switch (f.type) {
        case 'text': case 'textarea': case 'caption':
          v = v == null ? '' : String(v).slice(0, f.type === 'text' ? 300 : 6000); break;
        case 'date':
          v = v ? String(v) : '';
          if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) fail(`${ctx}: "${f.label}" must be a date.`); break;
        case 'select':
          v = v ? String(v) : '';
          if (v && !(f.options || []).includes(v)) fail(`${ctx}: "${f.label}" has an invalid option.`); break;
        case 'platforms':
          v = (Array.isArray(v) ? v : []).filter((p) => PLATFORMS.includes(p)); break;
        case 'assets':
          v = (Array.isArray(v) ? v : []).slice(0, 40).map(normalizeAsset); break;
      }
    } catch (e) {
      if (e instanceof AssetError) fail(`${ctx} — ${f.label}: ${e.message}`);
      throw e;
    }
    if (strict && f.required && (typeof v === 'string' ? !v.trim() : isEmpty(v))) fail(`${ctx}: "${f.label}" is required.`);
    out[f.key] = v;
  }
  return out;
}

function normalizeData(type, data, strict) {
  data = data && typeof data === 'object' ? data : {};
  const out = { values: normalizeValues(type.fields, data.values, strict, type.kind === 'plan' ? 'Plan' : 'Task') };
  if (type.kind === 'plan') {
    const items = Array.isArray(data.items) ? data.items.slice(0, 80) : [];
    if (strict && !items.length) fail('A plan needs at least one item before it can be submitted.');
    out.items = items.map((it, i) => {
      const t = getType(it.type_id);
      if (!t || t.kind !== 'single') fail(`Plan item ${i + 1} has an invalid type.`);
      return { id: /^[\w-]{4,40}$/.test(it.id || '') ? it.id : crypto.randomBytes(6).toString('hex'), type_id: t.id, values: normalizeValues(t.fields, it.values, strict, `Item ${i + 1} (${t.name})`) };
    });
  }
  return out;
}

function snapshotFor(type, data) {
  const snap = { type: typeSnapshot(type), itemTypes: {} };
  for (const it of data.items || []) if (!snap.itemTypes[it.type_id]) snap.itemTypes[it.type_id] = typeSnapshot(getType(it.type_id));
  return snap;
}

// ---------- view model (what the client sees; also used for the internal preview) ----------
function assetView(a, fileBase) {
  const v = { kind: a.kind, media: a.media, name: a.name, date: a.date || null, label: a.label || null };
  if (a.kind === 'file') { v.src = fileBase + a.fileId; v.mime = a.mime; }
  else if (a.kind === 'drive') {
    v.preview = `https://drive.google.com/file/d/${a.driveId}/preview`;
    v.thumb = `https://drive.google.com/thumbnail?id=${a.driveId}&sz=w1600`;
  } else v.src = a.url;
  return v;
}

function itemView(t, values, fileBase, includeInternal) {
  const vis = t.fields.filter((f) => includeInternal || f.client_visible);
  const v = { layout: t.layout, typeName: t.client_label || t.name, caption: null, captionLabel: 'Caption', assets: [], platforms: [], date: null, details: [] };
  for (const f of vis) {
    const val = values[f.key];
    const label = f.client_label || f.label;
    if (f.type === 'caption') {
      if (t.show_caption && v.caption == null && val) { v.caption = val; v.captionLabel = label; }
      else if (t.show_caption && val) v.details.push({ label, value: val, internal: !f.client_visible });
    } else if (f.type === 'assets') (val || []).forEach((a) => v.assets.push(assetView(a, fileBase)));
    else if (f.type === 'platforms') { if (t.show_platform) v.platforms.push(...(val || [])); }
    else if (f.type === 'date') {
      if (t.show_date && t.layout !== 'dark_ad' && val) { if (!v.date) v.date = val; else v.details.push({ label, value: val }); }
    } else if (val) v.details.push({ label, value: val, internal: !f.client_visible });
  }
  v.platforms = [...new Set(v.platforms)];
  if (!t.show_date || t.layout === 'dark_ad') v.assets.forEach((a) => (a.date = null));
  return v;
}

function buildView(snapshot, data, fileBase, includeInternal = false) {
  const t = snapshot.type;
  if (t.kind !== 'plan') return { kind: 'single', layout: t.layout, typeName: t.client_label || t.name, items: [{ id: 'main', ...itemView(t, data.values || {}, fileBase, includeInternal) }], details: [] };
  const planItem = itemView(t, data.values || {}, fileBase, includeInternal);
  const items = (data.items || []).map((it) => {
    const it_t = snapshot.itemTypes[it.type_id] || typeSnapshot(getType(it.type_id));
    return { id: it.id, ...itemView(it_t, it.values || {}, fileBase, includeInternal) };
  });
  const details = [...planItem.details];
  if (planItem.caption) details.unshift({ label: planItem.captionLabel, value: planItem.caption });
  return { kind: 'plan', layout: 'plan', typeName: t.client_label || t.name, items, details };
}

// ---------- audit + notifications ----------
function audit(task, actor, action, { from = null, to = null, feedback = null, item = null, version = null } = {}) {
  run('INSERT INTO audit_log(task_id, version_no, item_id, actor_type, actor_id, actor_name, action, from_status, to_status, feedback, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    task.id, version ?? task.current_version, item, actor.type, actor.id, actor.name, action, from, to, feedback, now());
}
const NOTIFY_SETTING = {
  submitted: 'notify_submit', hsm_approved: 'notify_hsm_approved', hsm_rejected: 'notify_rejected', am_rejected: 'notify_rejected',
  published: 'notify_published', client_approved: 'notify_client_response', client_rejected: 'notify_client_response', client_commented: 'notify_client_response',
};
const notifyOn = (event) => !NOTIFY_SETTING[event] || settings.get(NOTIFY_SETTING[event]);
function notifyUsers(ids, task, event, message) {
  if (!notifyOn(event)) return;
  for (const id of new Set(ids.filter(Boolean))) run('INSERT INTO notifications(user_id, task_id, event, message, created_at) VALUES (?,?,?,?,?)', id, task.id, event, message, now());
}
function notifyClient(task, event, message) {
  if (!notifyOn(event)) return;
  run('INSERT INTO notifications(client_id, task_id, event, message, created_at) VALUES (?,?,?,?,?)', task.client_id, task.id, event, message, now());
}
const usersWithRole = (role) => all('SELECT id FROM users WHERE role = ? AND active = 1', role).map((r) => r.id);
const amFor = (task) => {
  const c = one('SELECT account_manager_id FROM clients WHERE id = ?', task.client_id);
  return c && c.account_manager_id ? [c.account_manager_id] : usersWithRole('account_manager');
};
const staffActor = (u) => ({ type: 'staff', id: u.id, name: `${u.name} (${ROLE_LABEL[u.role]})` });

// ---------- permissions ----------
function permissions(user, task) {
  const editable = ['draft', 'changes_requested'].includes(task.status);
  const canEdit = editable && (isAdmin(user) || user.role === 'creator' || user.id === task.owner_id);
  const client = one('SELECT account_manager_id FROM clients WHERE id = ?', task.client_id);
  const isHSM = user.role === 'head_social' && task.status === 'pending_hsm';
  const isAM = user.role === 'account_manager' && task.status === 'pending_am' && (!client.account_manager_id || client.account_manager_id === user.id);
  const isDesigner = user.role === 'designer';
  return {
    canEdit, canSubmit: canEdit,
    // Designers may only add/replace artwork, and only while the task is editable.
    canEditAssets: canEdit || (editable && isDesigner),
    assetsOnly: !canEdit && editable && isDesigner,
    canMarkArtworkReady: editable && isDesigner,
    canAssignDesigner: isAdmin(user) || user.role === 'creator' || user.role === 'account_manager' || user.id === task.owner_id,
    canDelete: task.status === 'draft' && task.current_version === 0 && (isAdmin(user) || user.id === task.owner_id),
    canReview: isHSM || isAM, reviewStage: isHSM ? 'Head of Social Media' : isAM ? 'Account Manager' : null,
    canSplit: canEdit && settings.get('allow_split') && splitCandidate(task) != null,
  };
}

// ---------- staff actions ----------
function createTask(user, { client_id, type_id, title, due_date, parent_task_id = null, draft = null }) {
  if (!(isAdmin(user) || user.role === 'creator')) fail('Only content creators and admins can create tasks.', 403);
  const client = one('SELECT id FROM clients WHERE id = ?', Number(client_id));
  if (!client) fail('Choose a client.');
  const type = getType(Number(type_id));
  if (!type || !type.active) fail('Choose an active task type.');
  title = String(title || '').trim();
  if (!title) fail('Task title is required.');
  if (due_date && !/^\d{4}-\d{2}-\d{2}$/.test(due_date)) fail('Invalid date.');
  const data = draft || (type.kind === 'plan' ? { values: {}, items: [] } : { values: {} });
  const t = now();
  const code = nextTaskCode();
  const r = run('INSERT INTO tasks(code, client_id, type_id, title, owner_id, status, due_date, draft, parent_task_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    code, client.id, type.id, title.slice(0, 200), user.id, 'draft', due_date || null, JSON.stringify(data), parent_task_id, t, t);
  const task = one('SELECT * FROM tasks WHERE id = ?', Number(r.lastInsertRowid));
  audit(task, staffActor(user), 'created', { to: 'draft' });
  return task;
}

// Copy only the artwork (assets) fields from `incoming` onto `current`; everything else stays as the creator left it.
function mergeAssetsOnly(type, current, incoming) {
  const out = JSON.parse(JSON.stringify(current || {}));
  out.values = out.values || {};
  const take = (t, dst, src) => { for (const f of t.fields) if (f.type === 'assets' && src && Array.isArray(src[f.key])) dst[f.key] = src[f.key]; };
  take(type, out.values, (incoming || {}).values);
  if (type.kind === 'plan') {
    const inItems = new Map(((incoming || {}).items || []).map((i) => [i.id, i]));
    for (const it of out.items || []) {
      const src = inItems.get(it.id);
      if (src) { it.values = it.values || {}; take(getType(it.type_id), it.values, src.values); }
    }
  }
  return out;
}

function saveDraft(user, task, body) {
  const perm = permissions(user, task);
  if (perm.assetsOnly) {
    const type = getType(task.type_id);
    const data = normalizeData(type, mergeAssetsOnly(type, JSON.parse(task.draft), body.draft), false);
    run('UPDATE tasks SET draft = ?, updated_at = ? WHERE id = ?', JSON.stringify(data), now(), task.id);
    return;
  }
  if (!perm.canEdit) fail('This task cannot be edited in its current status.', 403);
  const type = getType(task.type_id);
  const data = normalizeData(type, body.draft, false);
  const title = String(body.title ?? task.title).trim();
  if (!title) fail('Task title is required.');
  const due = body.due_date === undefined ? task.due_date : (body.due_date || null);
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) fail('Invalid date.');
  run('UPDATE tasks SET title = ?, due_date = ?, draft = ?, updated_at = ? WHERE id = ?', title.slice(0, 200), due, JSON.stringify(data), now(), task.id);
}

// Per-client caption rules (Settings → Extra features → Caption checker).
function captionRules(clientId) {
  const c = one('SELECT caption_rules FROM clients WHERE id = ?', clientId);
  let r = {};
  try { r = JSON.parse(c.caption_rules || '{}'); } catch { r = {}; }
  return { banned: Array.isArray(r.banned) ? r.banned : [], max_chars: Number(r.max_chars) || null, notes: r.notes || '' };
}
function checkCaptions(task, type, data) {
  if (!settings.get('feature_caption_rules')) return;
  const rules = captionRules(task.client_id);
  const max = rules.max_chars || settings.get('caption_max_chars');
  const problems = [];
  const scan = (t, values, where) => {
    for (const f of t.fields.filter((x) => x.type === 'caption')) {
      const text = String(values[f.key] || '');
      if (!text) continue;
      const low = text.toLowerCase();
      const hits = rules.banned.filter((w) => w && low.includes(String(w).toLowerCase()));
      if (hits.length) problems.push(`${where} — ${f.label}: contains ${hits.map((h) => `“${h}”`).join(', ')}`);
      if (text.length > max) problems.push(`${where} — ${f.label}: ${text.length} characters (max ${max})`);
    }
  };
  scan(type, data.values || {}, type.kind === 'plan' ? 'Plan' : 'Caption');
  (data.items || []).forEach((it, i) => scan(getType(it.type_id), it.values || {}, `Item ${i + 1}`));
  if (problems.length) fail('Caption checker blocked this submission:\n• ' + problems.join('\n• '));
}

function submit(user, task, note) {
  if (!permissions(user, task).canSubmit) fail('This task cannot be submitted in its current status.', 403);
  const type = getType(task.type_id);
  const data = normalizeData(type, JSON.parse(task.draft), true);
  checkCaptions(task, type, data);
  const firstStage = settings.get('require_hsm') ? 'pending_hsm' : 'pending_am';
  return tx(() => {
    const v = task.current_version + 1;
    run('INSERT INTO task_versions(task_id, version_no, title, data, type_snapshot, submitted_by, submitted_at) VALUES (?,?,?,?,?,?,?)',
      task.id, v, task.title, JSON.stringify(data), JSON.stringify(snapshotFor(type, data)), user.id, now());
    run('UPDATE tasks SET status = ?, current_version = ?, draft = ?, updated_at = ? WHERE id = ?', firstStage, v, JSON.stringify(data), now(), task.id);
    audit({ ...task, current_version: v }, staffActor(user), v === 1 ? 'submitted' : 'resubmitted', { from: task.status, to: firstStage, feedback: note || null });
    if (firstStage === 'pending_hsm') notifyUsers(usersWithRole('head_social'), task, 'submitted', `${task.code} “${task.title}” (v${v}) is waiting for your review.`);
    else notifyUsers(amFor(task), task, 'hsm_approved', `${task.code} “${task.title}” (v${v}) is waiting for your approval (Head of Social step is switched off).`);
  });
}

function review(user, task, decision, feedback, tag) {
  const p = permissions(user, task);
  if (!p.canReview) fail('You cannot review this task at its current stage.', 403);
  feedback = String(feedback || '').trim();
  if (decision === 'reject' && !feedback) fail('Feedback is required when rejecting.');
  if (decision === 'approve' && !feedback && settings.get('require_approve_note')) fail('A comment is required when approving (Settings → Approval workflow).');
  if (decision === 'reject' && settings.get('feature_reject_tags')) {
    const tags = settings.get('reject_tags');
    if (tags.length && !tags.includes(tag)) fail('Pick a reason tag for this rejection.');
    if (tag) feedback = `[${tag}] ${feedback}`;
  }
  const actor = staffActor(user);
  return tx(() => {
    if (decision === 'reject') {
      run("UPDATE tasks SET status = 'changes_requested', updated_at = ? WHERE id = ?", now(), task.id);
      const who = task.status === 'pending_hsm' ? 'hsm' : 'am';
      audit(task, actor, `${who}_rejected`, { from: task.status, to: 'changes_requested', feedback });
      notifyUsers([task.owner_id, task.designer_id], task, `${who}_rejected`, `${p.reviewStage} returned ${task.code} “${task.title}”: ${feedback}`);
      return;
    }
    if (task.status === 'pending_hsm') {
      run("UPDATE tasks SET status = 'pending_am', updated_at = ? WHERE id = ?", now(), task.id);
      audit(task, actor, 'hsm_approved', { from: 'pending_hsm', to: 'pending_am', feedback: feedback || null });
      notifyUsers(amFor(task), task, 'hsm_approved', `${task.code} “${task.title}” passed Head of Social Media — waiting for your approval.`);
      notifyUsers([task.owner_id], task, 'hsm_approved', `Head of Social Media approved ${task.code}.`);
    } else {
      run("UPDATE tasks SET status = 'pending_client', published_version = current_version, updated_at = ? WHERE id = ?", now(), task.id);
      audit(task, actor, 'am_approved', { from: 'pending_am', to: 'pending_client', feedback: feedback || null });
      audit(task, { type: 'system', id: null, name: 'System' }, 'published_to_client', { to: 'pending_client' });
      notifyClient(task, 'published', `New for your review: ${task.title}`);
      notifyUsers([task.owner_id, ...usersWithRole('head_social')], task, 'published', `${task.code} “${task.title}” (v${task.current_version}) is now in the client portal.`);
    }
  });
}

function assignDesigner(user, task, designerId) {
  if (!permissions(user, task).canAssignDesigner) fail('You cannot assign a designer on this task.', 403);
  let d = null;
  if (designerId) {
    d = one("SELECT id, name FROM users WHERE id = ? AND role = 'designer' AND active = 1", Number(designerId));
    if (!d) fail('Choose an active graphic designer.');
  }
  run('UPDATE tasks SET designer_id = ?, updated_at = ? WHERE id = ?', d ? d.id : null, now(), task.id);
  audit(task, staffActor(user), 'designer_assigned', { feedback: d ? `Assigned to ${d.name}` : 'Designer removed' });
  if (d && d.id !== user.id) notifyUsers([d.id], task, 'designer_assigned', `${user.name} assigned you the artwork for ${task.code} “${task.title}”.`);
}

function artworkReady(user, task, note) {
  if (!permissions(user, task).canMarkArtworkReady) fail('Only a graphic designer can mark artwork ready while the task is being edited.', 403);
  note = String(note || '').trim().slice(0, 1000);
  audit(task, staffActor(user), 'artwork_ready', { feedback: note || null });
  notifyUsers([task.owner_id], task, 'artwork_ready', `${user.name}: artwork is ready on ${task.code} “${task.title}”${note ? ' — ' + note : ''}.`);
}

function internalComment(user, task, body) {
  body = String(body || '').trim();
  if (!body) fail('Comment is empty.');
  run('INSERT INTO comments(task_id, version_no, author_type, author_id, author_name, body, internal, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?)',
    task.id, task.current_version || null, 'staff', user.id, user.name, body.slice(0, 4000), now(), now());
}

// Split client-rejected plan items into a separate revision task; approved items close the original plan.
function splitCandidate(task) {
  if (task.status !== 'changes_requested' || !task.published_version) return null;
  const type = getType(task.type_id);
  if (!type || type.kind !== 'plan') return null;
  const reviews = all('SELECT item_id, decision FROM item_reviews WHERE task_id = ? AND version_no = ?', task.id, task.published_version);
  const approved = reviews.filter((r) => r.decision === 'approved').map((r) => r.item_id);
  const rejected = reviews.filter((r) => r.decision === 'rejected').map((r) => r.item_id);
  if (!approved.length || !rejected.length) return null;
  return { approved, rejected };
}
function splitRevision(user, task) {
  if (!permissions(user, task).canSplit) fail('Nothing to split: the client must have approved some items and rejected others.');
  const { approved, rejected } = splitCandidate(task);
  return tx(() => {
    const pub = one('SELECT * FROM task_versions WHERE task_id = ? AND version_no = ?', task.id, task.published_version);
    const pubData = JSON.parse(pub.data);
    const draft = JSON.parse(task.draft);
    const revItems = (draft.items || []).filter((i) => rejected.includes(i.id));
    const child = createTask(isAdmin(user) || user.role === 'creator' ? user : one('SELECT * FROM users WHERE id = ?', task.owner_id), {
      client_id: task.client_id, type_id: task.type_id, title: `${task.title} — Revisions`, due_date: task.due_date,
      parent_task_id: task.id, draft: { values: draft.values || {}, items: revItems },
    });
    const keepData = { values: pubData.values, items: pubData.items.filter((i) => approved.includes(i.id)) };
    const v = task.current_version + 1;
    run('INSERT INTO task_versions(task_id, version_no, title, data, type_snapshot, submitted_by, submitted_at) VALUES (?,?,?,?,?,?,?)',
      task.id, v, task.title, JSON.stringify(keepData), pub.type_snapshot, user.id, now());
    for (const id of approved) {
      const r = one('SELECT * FROM item_reviews WHERE task_id = ? AND version_no = ? AND item_id = ?', task.id, task.published_version, id);
      run('INSERT INTO item_reviews(task_id, version_no, item_id, decision, note, decided_at) VALUES (?,?,?,?,?,?)', task.id, v, id, 'approved', r.note, r.decided_at);
    }
    run("UPDATE tasks SET status = 'approved', current_version = ?, published_version = ?, draft = ?, updated_at = ? WHERE id = ?", v, v, JSON.stringify(keepData), now(), task.id);
    audit({ ...task, current_version: v }, staffActor(user), 'split_revision', { from: 'changes_requested', to: 'approved', feedback: `${rejected.length} rejected item(s) moved to ${child.code}; ${approved.length} client-approved item(s) kept.` });
    audit(child, staffActor(user), 'created_from_revision', { feedback: `Revision of ${task.code}` });
    return child;
  });
}

// ---------- client actions ----------
const clientActor = (c) => ({ type: 'client', id: c.id, name: `${c.name} (Client)` });
const teamFor = (task) => [task.owner_id, task.designer_id, ...amFor(task), ...usersWithRole('head_social')];

function assertPending(task) { if (task.status !== 'pending_client') fail('This item is no longer waiting for your review.', 409); }

function clientApprove(client, task) {
  assertPending(task);
  const type = getType(task.type_id);
  return tx(() => {
    if (type.kind === 'plan') {
      const v = one('SELECT data FROM task_versions WHERE task_id = ? AND version_no = ?', task.id, task.published_version);
      const items = JSON.parse(v.data).items || [];
      const rejectedRow = one("SELECT 1 FROM item_reviews WHERE task_id = ? AND version_no = ? AND decision = 'rejected'", task.id, task.published_version);
      if (rejectedRow) fail('Some items are marked “changes needed”. Approve them or send your feedback instead.', 409);
      if (!settings.get('allow_plan_approve_all')) {
        const done = one("SELECT COUNT(*) AS n FROM item_reviews WHERE task_id = ? AND version_no = ? AND decision = 'approved'", task.id, task.published_version).n;
        if (done < items.length) fail('Please approve each item before approving the plan.', 409);
      }
      for (const it of items) {
        run("INSERT INTO item_reviews(task_id, version_no, item_id, decision, decided_at) VALUES (?,?,?,'approved',?) ON CONFLICT DO NOTHING", task.id, task.published_version, it.id, now());
      }
    }
    run("UPDATE tasks SET status = 'approved', updated_at = ? WHERE id = ?", now(), task.id);
    audit(task, clientActor(client), type.kind === 'plan' ? 'client_approved_plan' : 'client_approved', { from: 'pending_client', to: 'approved', version: task.published_version });
    notifyUsers(teamFor(task), task, 'client_approved', `${client.name} approved ${task.code} “${task.title}”.`);
  });
}

function clientReject(client, task, note) {
  assertPending(task);
  note = String(note || '').trim();
  if (!note) fail('Please tell us what needs to change.');
  return tx(() => {
    run("UPDATE tasks SET status = 'changes_requested', updated_at = ? WHERE id = ?", now(), task.id);
    audit(task, clientActor(client), 'client_rejected', { from: 'pending_client', to: 'changes_requested', feedback: note.slice(0, 4000), version: task.published_version });
    notifyUsers(teamFor(task), task, 'client_rejected', `${client.name} requested changes on ${task.code}: ${note.slice(0, 200)}`);
  });
}

function clientItemDecision(client, task, itemId, decision, note) {
  assertPending(task);
  if (!['approved', 'rejected'].includes(decision)) fail('Invalid decision.');
  const v = one('SELECT data FROM task_versions WHERE task_id = ? AND version_no = ?', task.id, task.published_version);
  const items = JSON.parse(v.data).items || [];
  const idx = items.findIndex((i) => i.id === itemId);
  if (idx < 0) fail('Item not found.', 404);
  note = String(note || '').trim();
  if (decision === 'rejected' && !note) fail('Please tell us what needs to change on this item.');
  run(`INSERT INTO item_reviews(task_id, version_no, item_id, decision, note, decided_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(task_id, version_no, item_id) DO UPDATE SET decision = excluded.decision, note = excluded.note, decided_at = excluded.decided_at`,
    task.id, task.published_version, itemId, decision, note.slice(0, 4000) || null, now());
  audit(task, clientActor(client), decision === 'approved' ? 'client_item_approved' : 'client_item_rejected', { item: itemId, feedback: note || null, version: task.published_version });
}

function clientSendFeedback(client, task, note) {
  assertPending(task);
  const rejected = all("SELECT item_id, note FROM item_reviews WHERE task_id = ? AND version_no = ? AND decision = 'rejected'", task.id, task.published_version);
  if (!rejected.length) fail('Mark at least one item as “changes needed”, or approve the plan.');
  note = String(note || '').trim();
  return tx(() => {
    run("UPDATE tasks SET status = 'changes_requested', updated_at = ? WHERE id = ?", now(), task.id);
    audit(task, clientActor(client), 'client_requested_changes', { from: 'pending_client', to: 'changes_requested', feedback: `${rejected.length} item(s) need changes.${note ? ' ' + note : ''}`, version: task.published_version });
    notifyUsers(teamFor(task), task, 'client_rejected', `${client.name} requested changes on ${rejected.length} item(s) in ${task.code} “${task.title}”.`);
  });
}

function clientComment(client, task, body) {
  if (!settings.get('allow_client_comments')) fail('Comments are switched off for this portal.', 403);
  body = String(body || '').trim();
  if (!body) fail('Comment is empty.');
  const existing = one("SELECT id FROM comments WHERE task_id = ? AND version_no = ? AND author_type = 'client'", task.id, task.published_version);
  if (existing) run('UPDATE comments SET body = ?, updated_at = ? WHERE id = ?', body.slice(0, 4000), now(), existing.id);
  else run('INSERT INTO comments(task_id, version_no, author_type, author_id, author_name, body, internal, created_at, updated_at) VALUES (?,?,?,?,?,?,0,?,?)',
    task.id, task.published_version, 'client', client.id, client.name, body.slice(0, 4000), now(), now());
  audit(task, clientActor(client), existing ? 'client_comment_edited' : 'client_commented', { feedback: body.slice(0, 4000), version: task.published_version });
  notifyUsers(teamFor(task), task, 'client_commented', `${client.name} commented on ${task.code}: ${body.slice(0, 160)}`);
}

function clientStatus(task) {
  if (task.status === 'pending_client') return { key: 'pending', label: 'Pending review' };
  if (task.status === 'approved') return { key: 'approved', label: 'Approved' };
  if (task.status === 'changes_requested') return { key: 'changes', label: 'Changes requested' };
  return { key: 'revision', label: 'In revision' };
}

module.exports = {
  STATUS_LABEL, ROLE_LABEL, isAdmin, captionRules, PLATFORMS, FIELD_TYPES, LAYOUTS, WorkflowError,
  parseType, getType, validateTypeConfig, normalizeData, buildView, permissions, audit, staffActor,
  createTask, saveDraft, submit, assignDesigner, artworkReady, review, internalComment, splitRevision,
  clientApprove, clientReject, clientItemDecision, clientSendFeedback, clientComment, clientStatus,
};
