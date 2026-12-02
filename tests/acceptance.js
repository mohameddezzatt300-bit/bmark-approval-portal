'use strict';
// End-to-end acceptance test for the brief's "Definition of done" (slide 20).
// Usage: node --no-warnings tests/acceptance.js   (uses a throwaway database)
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-accept-'));
const { seed, DEMO } = require('../seed');
const { server } = require('../server');

let BASE;
class Agent {
  constructor() { this.cookie = ''; }
  async req(method, url, body) {
    const r = await fetch(BASE + url, {
      method, headers: { 'content-type': 'application/json', 'x-bm': '1', cookie: this.cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : await r.text() };
  }
  get(u) { return this.req('GET', u); }
  post(u, b = {}) { return this.req('POST', u, b); }
  put(u, b = {}) { return this.req('PUT', u, b); }
}
const staff = async (email) => { const a = new Agent(); const r = await a.post('/api/auth/login', { email, password: DEMO.staffPassword }); assert.equal(r.status, 200, 'login ' + email); return a; };
const client = async (slug) => { const a = new Agent(); const r = await a.post(`/api/portal/${slug}/login`, { password: DEMO.clientPassword }); assert.equal(r.status, 200, 'client login'); return a; };

const results = [];
async function check(name, fn) {
  try { await fn(); results.push(['PASS', name]); }
  catch (e) { results.push(['FAIL', name + ' — ' + e.message]); }
}

(async () => {
  seed();
  require('../lib/settings').update({ staff_password_required: true, client_password_required: true }); // these suites test the password mode
  await new Promise((r) => server.listen(0, r));
  BASE = 'http://localhost:' + server.address().port;

  const creator = await staff('creator@bmark.test');
  const hsm = await staff('social@bmark.test');
  const am = await staff('am@bmark.test');
  const admin = await staff('admin@bmark.test');
  const drbaby = await client('demo-drbaby-portal-link');
  const altamra = await client('demo-altamra-portal-link');

  const types = (await admin.get('/api/task-types')).body.types;
  const T = (layout) => types.find((t) => t.layout === layout);
  const clients = (await admin.get('/api/clients')).body.clients;
  const altamraId = clients.find((c) => c.name === 'Altamra').id;

  // A file asset to attach
  const up = await fetch(BASE + '/api/files', { method: 'POST', headers: { 'content-type': 'image/png', 'x-bm': '1', 'x-file-name': 'a.png', cookie: creator.cookie }, body: Buffer.from('89504e470d0a1a0a', 'hex') });
  const asset = (await up.json()).asset;

  let taskId;
  await check('1. Creator can create a draft task and submit it for review', async () => {
    const r = await creator.post('/api/tasks', { client_id: altamraId, type_id: T('static').id, title: 'Acceptance post', due_date: '2026-12-20' });
    assert.equal(r.status, 201); taskId = r.body.id;
    const bad = await creator.post(`/api/tasks/${taskId}/submit`, {});
    assert.equal(bad.status, 400, 'required fields enforced on submit');
    const s = await creator.post(`/api/tasks/${taskId}/submit`, { title: 'Acceptance post', draft: { values: { artwork: [asset], caption: 'v1 caption', publish_date: '2026-12-20', platforms: ['Instagram'] } } });
    assert.equal(s.status, 200); assert.equal(s.body.task.status, 'pending_hsm');
  });

  await check('2. Head of Social Media must approve before the Account Manager can approve', async () => {
    const early = await am.post(`/api/tasks/${taskId}/review`, { decision: 'approve' });
    assert.equal(early.status, 403);
    const creatorTry = await creator.post(`/api/tasks/${taskId}/review`, { decision: 'approve' });
    assert.equal(creatorTry.status, 403);
  });

  await check('3. Either internal reviewer can reject and return the task to the creator', async () => {
    const noNote = await hsm.post(`/api/tasks/${taskId}/review`, { decision: 'reject' });
    assert.equal(noNote.status, 400, 'feedback required');
    const r = await hsm.post(`/api/tasks/${taskId}/review`, { decision: 'reject', feedback: 'Tighten caption' });
    assert.equal(r.body.task.status, 'changes_requested');
    await creator.post(`/api/tasks/${taskId}/submit`, { draft: { values: { artwork: [asset], caption: 'v2 caption', publish_date: '2026-12-20' } } });
    await hsm.post(`/api/tasks/${taskId}/review`, { decision: 'approve' });
    const r2 = await am.post(`/api/tasks/${taskId}/review`, { decision: 'reject', feedback: 'Wrong date' });
    assert.equal(r2.body.task.status, 'changes_requested');
  });

  await check('4. Only after both internal approvals does the task appear in the client portal', async () => {
    await creator.post(`/api/tasks/${taskId}/submit`, { draft: { values: { artwork: [asset], caption: 'v3 caption', publish_date: '2026-12-21' } } });
    let list = (await altamra.get('/api/portal/tasks')).body.tasks;
    assert.ok(!list.some((t) => t.id === taskId), 'hidden while pending HSM');
    await hsm.post(`/api/tasks/${taskId}/review`, { decision: 'approve' });
    list = (await altamra.get('/api/portal/tasks')).body.tasks;
    assert.ok(!list.some((t) => t.id === taskId), 'hidden while pending AM');
    assert.equal((await altamra.get(`/api/portal/tasks/${taskId}`)).status, 404);
    await am.post(`/api/tasks/${taskId}/review`, { decision: 'approve' });
    list = (await altamra.get('/api/portal/tasks')).body.tasks;
    assert.ok(list.some((t) => t.id === taskId && t.status.key === 'pending'), 'visible after AM approval');
  });

  await check('5. Client reviews a plan slide by slide; approves individual items or the whole plan', async () => {
    const plans = (await drbaby.get('/api/portal/tasks')).body.tasks;
    const plan = plans.find((t) => t.title === 'December Content Plan');
    const d = (await drbaby.get(`/api/portal/tasks/${plan.id}`)).body;
    assert.equal(d.view.kind, 'plan'); assert.equal(d.view.items.length, 5);
    const r = await drbaby.post(`/api/portal/tasks/${plan.id}/items/${d.view.items[0].id}`, { decision: 'approved' });
    assert.equal(r.body.reviews[d.view.items[0].id].decision, 'approved');
    const whole = await drbaby.post(`/api/portal/tasks/${plan.id}/approve`);
    assert.equal(whole.body.status.key, 'approved');
    assert.equal(Object.keys(whole.body.reviews).length, 5, 'every item recorded as approved');
  });

  await check('6. Client rejection requires a written note; a general comment is also available', async () => {
    const empty = await altamra.post(`/api/portal/tasks/${taskId}/reject`, { note: '  ' });
    assert.equal(empty.status, 400);
    const c = await altamra.post(`/api/portal/tasks/${taskId}/comment`, { body: 'Love the colours overall.' });
    assert.equal(c.body.status.key, 'pending', 'a comment is not a decision');
    assert.equal(c.body.comment.body, 'Love the colours overall.');
    const r = await altamra.post(`/api/portal/tasks/${taskId}/reject`, { note: 'Use the new logo.' });
    assert.equal(r.body.status.key, 'changes');
  });

  await check('7. Revised work can be re-uploaded and routed through approvals again', async () => {
    const s = await creator.post(`/api/tasks/${taskId}/submit`, { draft: { values: { artwork: [asset], caption: 'v4 caption with new logo', publish_date: '2026-12-21' } } });
    assert.equal(s.body.task.status, 'pending_hsm');
    assert.equal(s.body.versions.length, 4, 'four versions retained');
    await hsm.post(`/api/tasks/${taskId}/review`, { decision: 'approve' });
    const a = await am.post(`/api/tasks/${taskId}/review`, { decision: 'approve' });
    assert.equal(a.body.task.status, 'pending_client');
  });

  await check('8. Client sees only the latest version and only their own tasks', async () => {
    const d = (await altamra.get(`/api/portal/tasks/${taskId}`)).body;
    assert.equal(d.view.items[0].caption, 'v4 caption with new logo');
    assert.ok(!JSON.stringify(d).includes('v3 caption'), 'no older version leaks');
    const drTasks = (await drbaby.get('/api/portal/tasks')).body.tasks;
    assert.ok(!drTasks.some((t) => t.id === taskId));
    assert.equal((await drbaby.get(`/api/portal/tasks/${taskId}`)).status, 404, 'cross-client read blocked');
    assert.equal((await drbaby.post(`/api/portal/tasks/${taskId}/approve`)).status, 404, 'cross-client action blocked');
    assert.equal((await drbaby.get('/api/tasks')).status, 401, 'client cannot reach staff API');
    const planList = (await drbaby.get('/api/portal/tasks')).body.tasks;
    const plan = (await drbaby.get(`/api/portal/tasks/${planList.find((t) => t.title === 'December Content Plan').id}`)).body;
    const s = JSON.stringify(plan);
    assert.ok(!s.includes('Push granola') && !s.includes('Retargeting'), 'internal-only fields hidden');
  });

  await check('9. Admin can configure task types, fields and preview layouts', async () => {
    const body = { name: 'UGC video', kind: 'single', layout: 'reel', fields: [{ label: 'Video', type: 'assets', required: true }, { label: 'Hook', type: 'text', client_visible: false }, { label: 'Caption', type: 'caption' }] };
    assert.equal((await creator.post('/api/task-types', body)).status, 403, 'non-admin blocked');
    const r = await admin.post('/api/task-types', body);
    assert.equal(r.status, 201); assert.equal(r.body.type.fields.length, 3);
    const u = await admin.put(`/api/task-types/${r.body.type.id}`, { ...body, layout: 'static', show_date: false });
    assert.equal(u.body.type.layout, 'static');
  });

  await check('10. Drive assets/links viewable without edit access; folders and other clients\' files blocked', async () => {
    const ok = await creator.post('/api/assets/check', { url: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUv/view?usp=sharing' });
    assert.equal(ok.status, 200); assert.equal(ok.body.asset.kind, 'drive');
    const folder = await creator.post('/api/assets/check', { url: 'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUv' });
    assert.equal(folder.status, 400);
    const d = (await altamra.get(`/api/portal/tasks/${taskId}`)).body;
    const src = d.view.items[0].assets[0].src;
    assert.ok(src.startsWith('/api/portal/files/'));
    assert.equal((await altamra.get(src)).status, 200, 'own file served');
    assert.equal((await drbaby.get(src)).status, 404, 'other client cannot fetch it');
    const up2 = await fetch(BASE + '/api/files', { method: 'POST', headers: { 'content-type': 'image/svg+xml', 'x-bm': '1', cookie: creator.cookie }, body: '<svg/>' });
    assert.equal(up2.status, 415, 'SVG upload refused');
  });

  await check('Audit trail records actor, action, timestamp, transition and feedback', async () => {
    const a = (await admin.get(`/api/tasks/${taskId}`)).body.audit;
    const rej = a.find((x) => x.action === 'client_rejected');
    assert.ok(rej && rej.actor_name.includes('Altamra') && rej.feedback === 'Use the new logo.' && rej.from_status === 'pending_client' && rej.to_status === 'changes_requested' && rej.created_at);
  });

  await check('Plan revision can be split into a separate task', async () => {
    const plans = (await drbaby.get('/api/portal/tasks')).body.tasks;
    // reuse the rejected Dr. Baby dark ad? need a plan: create one quickly
    const p = await creator.post('/api/tasks', { client_id: clients.find((c) => c.name === 'Dr. Baby').id, type_id: T('plan').id, title: 'Split plan' });
    const items = [
      { id: 'aaaa1', type_id: T('banner').id, values: { artwork: [asset] } },
      { id: 'bbbb2', type_id: T('banner').id, values: { artwork: [asset] } },
    ];
    await creator.post(`/api/tasks/${p.body.id}/submit`, { title: 'Split plan', draft: { values: {}, items } });
    await hsm.post(`/api/tasks/${p.body.id}/review`, { decision: 'approve' });
    await am.post(`/api/tasks/${p.body.id}/review`, { decision: 'approve' });
    await drbaby.post(`/api/portal/tasks/${p.body.id}/items/aaaa1`, { decision: 'approved' });
    assert.equal((await drbaby.post(`/api/portal/tasks/${p.body.id}/items/bbbb2`, { decision: 'rejected' })).status, 400, 'item note required');
    await drbaby.post(`/api/portal/tasks/${p.body.id}/items/bbbb2`, { decision: 'rejected', note: 'Darker background' });
    assert.equal((await drbaby.post(`/api/portal/tasks/${p.body.id}/approve`)).status, 409, 'cannot approve whole plan with a rejected item');
    await drbaby.post(`/api/portal/tasks/${p.body.id}/send-feedback`, { note: '' });
    const s = await creator.post(`/api/tasks/${p.body.id}/split`);
    assert.equal(s.status, 200);
    const orig = (await creator.get(`/api/tasks/${p.body.id}`)).body;
    assert.equal(orig.task.status, 'approved');
    const child = (await creator.get(`/api/tasks/${s.body.child_id}`)).body;
    assert.equal(child.draft.items.length, 1); assert.equal(child.parent.id, p.body.id);
    const cv = (await drbaby.get(`/api/portal/tasks/${p.body.id}`)).body;
    assert.equal(cv.view.items.length, 1, 'client sees only the kept items');
    void plans;
  });

  server.close();
  for (const [s, n] of results) console.log(`${s === 'PASS' ? '✔' : '✘'} ${n}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
