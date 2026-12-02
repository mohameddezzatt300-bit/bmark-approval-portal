'use strict';
// Settings & System Owner tests. Usage: node --no-warnings tests/settings.js
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-settings-'));
const { seed, DEMO } = require('../seed');
const { server, runReminders } = require('../server');
const { run, one } = require('../lib/db');

let BASE;
class Agent {
  constructor() { this.cookie = ''; }
  async req(method, url, body, raw) {
    const r = await fetch(BASE + url, { method, headers: { 'content-type': 'application/json', 'x-bm': '1', cookie: this.cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) this.cookie = set.split(';')[0];
    if (raw) return r;
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : await r.text() };
  }
  get(u) { return this.req('GET', u); } post(u, b = {}) { return this.req('POST', u, b); } put(u, b = {}) { return this.req('PUT', u, b); }
}
const staff = async (email) => { const a = new Agent(); assert.equal((await a.post('/api/auth/login', { email, password: DEMO.staffPassword })).status, 200); return a; };
const client = async (slug) => { const a = new Agent(); await a.post(`/api/portal/${slug}/login`, { password: DEMO.clientPassword }); return a; };
const results = [];
async function check(name, fn) { try { await fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', `${name} — ${e.message}`]); } }

(async () => {
  seed();
  require('../lib/settings').update({ staff_password_required: true, client_password_required: true }); // these suites test the password mode
  await new Promise((r) => server.listen(0, r));
  BASE = 'http://localhost:' + server.address().port;
  const owner = await staff('owner@bmark.test');
  const admin = await staff('admin@bmark.test');
  const creator = await staff('creator@bmark.test');
  const hsm = await staff('social@bmark.test');
  const am = await staff('am@bmark.test');
  const types = (await owner.get('/api/task-types')).body.types;
  const T = (l) => types.find((t) => t.layout === l);
  const clients = (await owner.get('/api/clients')).body.clients;
  const pixi = clients.find((c) => c.name === 'Pixi');
  const upload = async () => (await (await fetch(BASE + '/api/files', { method: 'POST', headers: { 'content-type': 'image/png', 'x-bm': '1', cookie: creator.cookie }, body: Buffer.from('89504e47', 'hex') })).json()).asset;
  const asset = await upload();
  const newPost = async (caption) => {
    const r = await creator.post('/api/tasks', { client_id: pixi.id, type_id: T('static').id, title: 'Settings test', due_date: '2026-12-20' });
    return { id: r.body.id, submit: () => creator.post(`/api/tasks/${r.body.id}/submit`, { title: 'Settings test', draft: { values: { artwork: [asset], caption, publish_date: '2026-12-20' } } }) };
  };

  await check('Only the System Owner can read or change settings', async () => {
    assert.equal((await admin.get('/api/settings')).status, 403);
    assert.equal((await creator.put('/api/settings', { require_hsm: false })).status, 403);
    const r = await owner.get('/api/settings');
    assert.equal(r.status, 200); assert.ok(r.body.schema.length >= 6);
  });

  await check('Owner keeps all admin powers (task types, users)', async () => {
    assert.equal((await owner.get('/api/users')).status, 200);
    assert.equal((await owner.post('/api/task-types', { name: 'X', layout: 'static', fields: [] })).status, 201);
  });

  await check('Admins cannot create or touch owner accounts; last owner is protected', async () => {
    assert.equal((await admin.post('/api/users', { name: 'Eve', email: 'eve@bmark.test', role: 'owner' })).status, 403);
    const ownerRow = one("SELECT id FROM users WHERE role = 'owner'");
    assert.equal((await admin.put('/api/users/' + ownerRow.id, { role: 'admin' })).status, 403);
    assert.equal((await owner.put('/api/users/' + ownerRow.id, { role: 'admin' })).status, 400, 'cannot demote self');
  });

  await check('Invalid values are rejected and nothing is saved', async () => {
    const r = await owner.put('/api/settings', { max_login_attempts: 999, color_accent: 'red' });
    assert.equal(r.status, 400);
    assert.equal((await owner.get('/api/settings')).body.values.max_login_attempts, 5);
  });

  await check('Turning off Head of Social approval routes straight to the Account Manager', async () => {
    await owner.put('/api/settings', { require_hsm: false });
    const t = await newPost('ok caption');
    const s = await t.submit();
    assert.equal(s.body.task.status, 'pending_am');
    assert.equal((await am.post(`/api/tasks/${t.id}/review`, { decision: 'approve' })).body.task.status, 'pending_client');
    await owner.put('/api/settings', { require_hsm: true });
    const t2 = await newPost('ok caption'); assert.equal((await t2.submit()).body.task.status, 'pending_hsm');
  });

  await check('Rejection tags required when enabled and stored with the feedback', async () => {
    await owner.put('/api/settings', { feature_reject_tags: true });
    const t = await newPost('fine'); await t.submit();
    assert.equal((await hsm.post(`/api/tasks/${t.id}/review`, { decision: 'reject', feedback: 'fix' })).status, 400);
    const r = await hsm.post(`/api/tasks/${t.id}/review`, { decision: 'reject', feedback: 'fix logo', tag: 'Design' });
    assert.equal(r.body.task.status, 'changes_requested');
    assert.ok(r.body.audit[0].feedback.startsWith('[Design]'));
    const ins = (await owner.get('/api/settings/insights')).body;
    assert.equal(ins.byTag.Design, 1);
  });

  await check('Approval comment can be made mandatory', async () => {
    await owner.put('/api/settings', { require_approve_note: true });
    const t = await newPost('fine'); await t.submit();
    assert.equal((await hsm.post(`/api/tasks/${t.id}/review`, { decision: 'approve' })).status, 400);
    assert.equal((await hsm.post(`/api/tasks/${t.id}/review`, { decision: 'approve', feedback: 'good' })).status, 200);
    await owner.put('/api/settings', { require_approve_note: false });
  });

  await check('Caption checker blocks banned words and over-long captions per client', async () => {
    assert.equal((await am.put('/api/clients/' + pixi.id, { caption_rules: { banned: 'cash on delivery, السعر', max_chars: 40 } })).status, 200);
    const bad = await newPost('Order now — cash on delivery available');
    const r = await bad.submit();
    assert.equal(r.status, 400); assert.match(r.body.error, /cash on delivery/);
    const ar = await newPost('اعرف السعر في الخاص');
    assert.match((await ar.submit()).body.error, /السعر/);
    const long = await newPost('x'.repeat(41));
    assert.match((await long.submit()).body.error, /max 40/);
    await owner.put('/api/settings', { feature_caption_rules: false });
    assert.equal((await bad.submit()).status, 200, 'feature off → allowed');
    await owner.put('/api/settings', { feature_caption_rules: true });
  });

  await check('Upload types, size and external links follow settings', async () => {
    await owner.put('/api/settings', { allowed_upload_types: ['image/jpeg'], allow_external_links: false });
    const r = await fetch(BASE + '/api/files', { method: 'POST', headers: { 'content-type': 'image/png', 'x-bm': '1', cookie: creator.cookie }, body: Buffer.from('89504e47', 'hex') });
    assert.equal(r.status, 415);
    assert.equal((await creator.post('/api/assets/check', { url: 'https://example.com/a.jpg' })).status, 400);
    assert.equal((await creator.post('/api/assets/check', { url: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUv/view' })).status, 200);
    await owner.post('/api/settings/reset', { group: 'uploads' });
    assert.equal((await creator.post('/api/assets/check', { url: 'https://example.com/a.jpg' })).status, 200, 'reset restores defaults');
  });

  await check('Maintenance mode takes the client portal offline (team unaffected)', async () => {
    const dr = await client('demo-drbaby-portal-link');
    await owner.put('/api/settings', { portal_maintenance: true, maintenance_message: 'Back at 6 PM' });
    const r = await dr.get('/api/portal/tasks');
    assert.equal(r.status, 503); assert.equal(r.body.error, 'Back at 6 PM');
    assert.equal((await dr.get('/api/portal/demo-drbaby-portal-link/info')).body.maintenance, 'Back at 6 PM');
    assert.equal((await creator.get('/api/tasks')).status, 200);
    await owner.put('/api/settings', { portal_maintenance: false });
    assert.equal((await dr.get('/api/portal/tasks')).status, 200);
  });

  await check('Client comments and one-click plan approval can be switched off', async () => {
    const dr = await client('demo-drbaby-portal-link');
    const plan = (await dr.get('/api/portal/tasks')).body.tasks.find((t) => t.title === 'December Content Plan');
    await owner.put('/api/settings', { allow_client_comments: false, allow_plan_approve_all: false });
    assert.equal((await dr.post(`/api/portal/tasks/${plan.id}/comment`, { body: 'hi' })).status, 403);
    assert.equal((await dr.post(`/api/portal/tasks/${plan.id}/approve`)).status, 409);
    const d = (await dr.get(`/api/portal/tasks/${plan.id}`)).body;
    for (const it of d.view.items) await dr.post(`/api/portal/tasks/${plan.id}/items/${it.id}`, { decision: 'approved' });
    assert.equal((await dr.post(`/api/portal/tasks/${plan.id}/approve`)).body.status.key, 'approved');
    await owner.put('/api/settings', { allow_client_comments: true, allow_plan_approve_all: true });
  });

  await check('Notification toggles silence an event', async () => {
    const before = one("SELECT COUNT(*) AS n FROM notifications WHERE event = 'submitted'").n;
    await owner.put('/api/settings', { notify_submit: false });
    const t = await newPost('fine'); await t.submit();
    assert.equal(one("SELECT COUNT(*) AS n FROM notifications WHERE event = 'submitted'").n, before);
    await owner.put('/api/settings', { notify_submit: true });
  });

  await check('Client reminders fire once per published version after the delay', async () => {
    await owner.put('/api/settings', { reminder_hours: 1 });
    const pending = one("SELECT id FROM tasks WHERE status = 'pending_client' LIMIT 1");
    run("UPDATE audit_log SET created_at = '2026-01-01T00:00:00.000Z' WHERE task_id = ? AND action = 'published_to_client'", pending.id);
    runReminders(); runReminders();
    assert.equal(one("SELECT COUNT(*) AS n FROM notifications WHERE event = 'client_reminder' AND task_id = ?", pending.id).n, 1);
  });

  await check('At-risk list appears on the overview', async () => {
    const r = (await owner.get('/api/overview')).body;
    assert.ok(Array.isArray(r.atRisk) && r.atRisk.length > 0);
    await owner.put('/api/settings', { feature_at_risk: false });
    assert.equal((await owner.get('/api/overview')).body.atRisk, null);
  });

  await check('Session controls, theme and security settings apply', async () => {
    await owner.put('/api/settings', { color_accent: '#112233', max_login_attempts: 3 });
    assert.match(await (await fetch(BASE + '/theme.css')).text(), /--orange:#112233/);
    const victim = new Agent();
    for (let i = 0; i < 3; i++) await victim.post('/api/auth/login', { email: 'am@bmark.test', password: 'nope' });
    assert.equal((await victim.post('/api/auth/login', { email: 'am@bmark.test', password: DEMO.staffPassword })).status, 429, 'locked after 3');
    await owner.post('/api/settings/sign-out-all', { kind: 'staff' });
    assert.equal((await creator.get('/api/tasks')).status, 401, 'others signed out');
    assert.equal((await owner.get('/api/settings')).status, 200, 'owner stays in');
  });

  await check('Every settings change is in the audit log; CSV export + backup download work', async () => {
    const a = (await owner.get('/api/settings/audit?actor=settings')).body.rows;
    assert.ok(a.some((r) => r.feedback.startsWith('Require Head of Social Media approval: on → off')));
    const csv = await owner.req('GET', '/api/settings/audit?format=csv', undefined, true);
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    const b = await owner.req('GET', '/api/settings/backup', undefined, true);
    const buf = Buffer.from(await b.arrayBuffer());
    assert.equal(buf.subarray(0, 15).toString(), 'SQLite format 3');
  });

  server.close();
  for (const [s, n] of results) console.log(`${s === 'PASS' ? '✔' : '✘'} ${n}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
