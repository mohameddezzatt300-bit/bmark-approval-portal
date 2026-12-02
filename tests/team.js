'use strict';
// Graphic Designer role + temporary-password tests. Usage: node --no-warnings tests/team.js
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-team-'));
const { seed, DEMO } = require('../seed');
const { server } = require('../server');
const { one } = require('../lib/db');

let BASE;
class Agent {
  constructor() { this.cookie = ''; }
  async req(method, url, body) {
    const r = await fetch(BASE + url, { method, headers: { 'content-type': 'application/json', 'x-bm': '1', cookie: this.cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) this.cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : await r.text() };
  }
  get(u) { return this.req('GET', u); } post(u, b = {}) { return this.req('POST', u, b); } put(u, b = {}) { return this.req('PUT', u, b); }
}
const login = async (email, password) => { const a = new Agent(); const r = await a.post('/api/auth/login', { email, password }); return { a, r }; };
const results = [];
async function check(name, fn) { try { await fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', `${name} — ${e.message}`]); } }

(async () => {
  seed();
  require('../lib/settings').update({ staff_password_required: true, client_password_required: true }); // these suites test the password mode
  await new Promise((r) => server.listen(0, r));
  BASE = 'http://localhost:' + server.address().port;
  const admin = (await login('admin@bmark.test', DEMO.staffPassword)).a;
  const creator = (await login('creator@bmark.test', DEMO.staffPassword)).a;

  // New designer created by an admin → temporary password
  const made = await admin.post('/api/users', { name: 'Mahinour', email: 'mahinour@test.example', role: 'designer' });
  const tempPw = made.body.password;
  let designer;

  await check('New accounts must replace their temporary password before using the portal', async () => {
    assert.equal(made.status, 201); assert.ok(tempPw);
    const { a, r } = await login('mahinour@test.example', tempPw);
    assert.equal(r.status, 200); assert.equal(r.body.user.mustChangePw, true);
    assert.equal((await a.get('/api/tasks')).status, 403, 'blocked until changed');
    assert.equal((await a.post('/api/auth/password', { current: tempPw, next: tempPw })).status, 400, 'must differ');
    assert.equal((await a.post('/api/auth/password', { current: tempPw, next: 'my-own-pass-123' })).status, 200);
    assert.equal((await a.get('/api/tasks')).status, 200, 'unblocked');
    designer = a;
  });

  const types = (await admin.get('/api/task-types')).body.types;
  const T = (l) => types.find((t) => t.layout === l);
  const pixi = (await admin.get('/api/clients')).body.clients.find((c) => c.name === 'Pixi');
  const dId = one("SELECT id FROM users WHERE email = 'mahinour@test.example'").id;
  const task = (await creator.post('/api/tasks', { client_id: pixi.id, type_id: T('static').id, title: 'Designer flow', due_date: '2026-12-20' })).body.id;
  await creator.put(`/api/tasks/${task}`, { title: 'Designer flow', draft: { values: { caption: 'Creator caption', publish_date: '2026-12-20', artwork: [] } } });

  await check('Creator assigns a designer; the designer is notified and sees it in their queue', async () => {
    const r = await creator.post(`/api/tasks/${task}/designer`, { designer_id: dId });
    assert.equal(r.status, 200); assert.equal(r.body.task.designer_name, 'Mahinour');
    assert.ok(one("SELECT 1 FROM notifications WHERE user_id = ? AND event = 'designer_assigned'", dId));
    const q = (await designer.get('/api/overview')).body.myQueue;
    assert.ok(q.some((t) => t.id === task));
    assert.equal((await creator.post(`/api/tasks/${task}/designer`, { designer_id: one("SELECT id FROM users WHERE email = 'creator2@bmark.test'").id })).status, 400, 'only designers assignable');
  });

  await check('Designer can add artwork but cannot change caption, title or dates', async () => {
    const asset = (await (await fetch(BASE + '/api/files', { method: 'POST', headers: { 'content-type': 'image/png', 'x-bm': '1', cookie: designer.cookie }, body: Buffer.from('89504e47', 'hex') })).json()).asset;
    const r = await designer.put(`/api/tasks/${task}`, { title: 'HACKED', due_date: '2030-01-01', draft: { values: { caption: 'HACKED caption', publish_date: '2030-01-01', artwork: [asset] } } });
    assert.equal(r.status, 200);
    assert.equal(r.body.task.title, 'Designer flow');
    assert.equal(r.body.task.due_date, '2026-12-20');
    assert.equal(r.body.draft.values.caption, 'Creator caption');
    assert.equal(r.body.draft.values.publish_date, '2026-12-20');
    assert.equal(r.body.draft.values.artwork.length, 1);
    const p = r.body.permissions;
    assert.equal(p.canSubmit, false); assert.equal(p.canEdit, false); assert.equal(p.assetsOnly, true);
  });

  await check('Designer cannot submit, create tasks or review', async () => {
    assert.equal((await designer.post(`/api/tasks/${task}/submit`)).status, 403);
    assert.equal((await designer.post('/api/tasks', { client_id: pixi.id, type_id: T('static').id, title: 'x' })).status, 403);
    assert.equal((await designer.post('/api/task-types', { name: 'x', layout: 'static', fields: [] })).status, 403);
  });

  await check('“Artwork ready” notifies the creator', async () => {
    const r = await designer.post(`/api/tasks/${task}/artwork-ready`, { note: 'Done with new pack shot' });
    assert.equal(r.status, 200);
    const n = one("SELECT message FROM notifications WHERE event = 'artwork_ready' ORDER BY id DESC");
    assert.match(n.message, /Done with new pack shot/);
  });

  await check('Designer edits only plan artwork; items cannot be added or removed', async () => {
    const plan = (await creator.post('/api/tasks', { client_id: pixi.id, type_id: T('plan').id, title: 'Plan for designer' })).body.id;
    await creator.put(`/api/tasks/${plan}`, { title: 'Plan for designer', draft: { values: {}, items: [{ id: 'aaaa1', type_id: T('banner').id, values: { artwork: [] } }] } });
    await creator.post(`/api/tasks/${plan}/designer`, { designer_id: dId });
    const asset = (await (await fetch(BASE + '/api/files', { method: 'POST', headers: { 'content-type': 'image/png', 'x-bm': '1', cookie: designer.cookie }, body: Buffer.from('89504e47', 'hex') })).json()).asset;
    const r = await designer.put(`/api/tasks/${plan}`, { draft: { values: {}, items: [
      { id: 'aaaa1', type_id: T('banner').id, values: { artwork: [asset], placement: 'Website hero' } },
      { id: 'zzzz9', type_id: T('banner').id, values: { artwork: [asset] } },
    ] } });
    assert.equal(r.body.draft.items.length, 1, 'no new items');
    assert.equal(r.body.draft.items[0].values.artwork.length, 1);
    assert.equal(r.body.draft.items[0].values.placement || '', '', 'non-artwork field untouched');
  });

  await check('Rejected work notifies the assigned designer too', async () => {
    await creator.post(`/api/tasks/${task}/submit`);
    const hsm = (await login('social@bmark.test', DEMO.staffPassword)).a;
    await hsm.post(`/api/tasks/${task}/review`, { decision: 'reject', feedback: 'Logo too small' });
    assert.ok(one("SELECT 1 FROM notifications WHERE user_id = ? AND event = 'hsm_rejected'", dId));
    assert.equal((await designer.get(`/api/tasks/${task}`)).body.permissions.assetsOnly, true, 'designer can fix artwork again');
  });

  await check('Admin password reset makes the user set a new one again (and account changes are audited)', async () => {
    const r = await admin.put('/api/users/' + dId, { name: 'Mahinour', role: 'designer', resetPassword: true });
    const { r: lr } = await login('mahinour@test.example', r.body.password);
    assert.equal(lr.body.user.mustChangePw, true);
    const logs = [...require('../lib/db').all("SELECT feedback FROM audit_log WHERE action = 'system_action'")].map((x) => x.feedback).join(' | ');
    assert.match(logs, /Created account Mahinour/); assert.match(logs, /Reset password for Mahinour/);
  });

  server.close();
  for (const [s, n] of results) console.log(`${s === 'PASS' ? '✔' : '✘'} ${n}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
