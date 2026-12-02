'use strict';
// No-password mode (the default): link-only client access + email-only team sign-in.
// Usage: node --no-warnings tests/passwordless.js
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-nopw-'));
const { seed } = require('../seed');
const { server } = require('../server');
const { run, one } = require('../lib/db');
const settings = require('../lib/settings');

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
const results = [];
async function check(name, fn) { try { await fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', `${name} — ${e.message}`]); } }

(async () => {
  seed();
  await new Promise((r) => server.listen(0, r));
  BASE = 'http://localhost:' + server.address().port;
  const slug = one("SELECT slug FROM clients WHERE code = 'ALTAMRA'").slug;
  const otherId = one("SELECT id FROM clients WHERE code = 'DRBABY'").id;

  await check('Both password switches are off by default', async () => {
    assert.equal(settings.get('staff_password_required'), false);
    assert.equal(settings.get('client_password_required'), false);
    assert.deepEqual((await new Agent().get('/api/auth/config')).body, { passwordRequired: false });
  });

  await check('Team member signs in with email only; unknown or inactive emails are refused', async () => {
    const a = new Agent();
    const r = await a.post('/api/auth/login', { email: 'creator@bmark.test' });
    assert.equal(r.status, 200); assert.equal(r.body.user.email, 'creator@bmark.test');
    assert.equal((await a.get('/api/tasks')).status, 200);
    assert.equal((await new Agent().post('/api/auth/login', { email: 'nobody@bmark.test' })).status, 401);
    run("UPDATE users SET active = 0 WHERE email = 'creator2@bmark.test'");
    assert.equal((await new Agent().post('/api/auth/login', { email: 'creator2@bmark.test' })).status, 401);
  });

  await check('A temporary-password account is not forced to change it while passwords are off', async () => {
    run("UPDATE users SET must_change_pw = 1 WHERE email = 'am@bmark.test'");
    const a = new Agent();
    const r = await a.post('/api/auth/login', { email: 'am@bmark.test' });
    assert.equal(r.body.user.mustChangePw, false);
    assert.equal((await a.get('/api/tasks')).status, 200);
  });

  await check('Client opens the private link and is in — no password', async () => {
    const c = new Agent();
    const info = await c.get(`/api/portal/${slug}/info`);
    assert.equal(info.status, 200); assert.equal(info.body.signedIn, true);
    const list = await c.get('/api/portal/tasks');
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(list.body.tasks || list.body));
  });

  await check('Link-only access still isolates clients and refuses unknown links', async () => {
    const c = new Agent(); await c.get(`/api/portal/${slug}/info`);
    const t = one('SELECT id FROM tasks WHERE client_id = ? AND published_version IS NOT NULL', otherId);
    if (t) assert.equal((await c.get('/api/portal/tasks/' + t.id)).status, 404);
    assert.equal((await new Agent().get('/api/portal/not-a-real-link/info')).status, 404);
  });

  await check('Maintenance mode still blocks link-only access', async () => {
    settings.update({ portal_maintenance: true });
    const info = await new Agent().get(`/api/portal/${slug}/info`);
    assert.equal(info.body.signedIn, false); assert.ok(info.body.maintenance);
    settings.update({ portal_maintenance: false });
  });

  await check('Turning passwords back on brings both gates back', async () => {
    settings.update({ staff_password_required: true, client_password_required: true });
    assert.equal((await new Agent().post('/api/auth/login', { email: 'admin@bmark.test' })).status, 401);
    const info = await new Agent().get(`/api/portal/${slug}/info`);
    assert.equal(info.body.signedIn, false);
    assert.equal((await new Agent().post(`/api/portal/${slug}/login`, {})).status, 401);
  });

  server.close();
  for (const [s, n] of results) console.log(`${s === 'PASS' ? '✔' : '✘'} ${n}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
