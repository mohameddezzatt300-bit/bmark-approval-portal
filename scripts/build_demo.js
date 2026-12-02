'use strict';
// Builds ONE self-contained HTML file that runs the real portal (same server code, same screens) in the browser.
// The backend runs on an embedded SQLite (sql.js); nothing is saved — refresh resets the demo.
// Usage: node --no-warnings scripts/build_demo.js --sqljs <dir containing sql-wasm.js + sql-wasm.wasm> [--out file.html]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const SQLJS = arg('--sqljs');
if (!SQLJS) throw new Error('Pass --sqljs <dir> (sql.js dist folder with sql-wasm.js and sql-wasm.wasm).');
const OUT = path.resolve(arg('--out', path.join(ROOT, 'demo', 'B-Mark_Approval_Portal_Demo.html')));

// ---------- 1. build the demo database with the real seed ----------
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-demo-'));
const { seed } = require('../seed');
const dbm = require('../lib/db');
const { one, all, run, now } = dbm;
seed();

const rosterFile = path.join(ROOT, 'data', 'team.json');
const roster = fs.existsSync(rosterFile) ? JSON.parse(fs.readFileSync(rosterFile, 'utf8')) : [];
const pick = (role, i = 0) => roster.filter((p) => p.role === role)[i];
const person = (role, i, fallbackName) => {
  const p = pick(role, i);
  return p ? { name: p.name, email: p.email } : { name: fallbackName, email: fallbackName.toLowerCase().replace(/\s+/g, '.') + '@example.com' };
};
// seed account → team member (ids kept so every task, version and audit row stays consistent)
const MAP = [
  ['owner@bmark.test', 'Mohamed Owner', person('owner', 0, 'Ayman')],
  ['social@bmark.test', 'Salma Head of Social', pick('head_social') ? person('head_social', 0, 'Aya Tahoun') : { name: 'Aya Tahoun', email: (roster.find((p) => /aya/i.test(p.name)) || { email: 'aya@example.com' }).email }],
  ['am@bmark.test', 'Karim Account Manager', person('account_manager', 1, 'Soulafa')],
  ['creator@bmark.test', 'Youssef Creator', person('creator', 0, 'Hana')],
  ['creator2@bmark.test', 'Mariam Creator', person('creator', 1, 'Asmaa')],
];
const renames = [];
for (const [email, oldName, p] of MAP) {
  run('UPDATE users SET name = ?, email = ? WHERE email = ?', p.name, p.email, email);
  renames.push([oldName, p.name]);
}
const admin = one("SELECT id FROM users WHERE email = 'admin@bmark.test'");
if (admin) { run('DELETE FROM notifications WHERE user_id = ?', admin.id); run('DELETE FROM users WHERE id = ?', admin.id); }
for (const [o, n] of renames) {
  run('UPDATE audit_log SET actor_name = REPLACE(actor_name, ?, ?)', o, n);
  run('UPDATE notifications SET message = REPLACE(message, ?, ?)', o, n);
  run('UPDATE comments SET author_name = REPLACE(author_name, ?, ?)', o, n);
}
const used = new Set(all('SELECT email FROM users').map((u) => u.email));
const extra = [['account_manager', 0, 'Shaza'], ['creator', 2, 'Gina'], ['creator', 3, 'Nagaham'], ['designer', 0, 'Mahinour'], ['designer', 1, 'Ahmed'], ['designer', 2, 'Navien'], ['designer', 3, 'Mariam']];
for (const [role, i, fb] of extra) {
  let p = person(role, i, fb);
  if (role === 'account_manager') p = roster.filter((r) => r.role === 'account_manager').map((r) => ({ name: r.name, email: r.email })).find((r) => !used.has(r.email)) || { name: fb, email: fb.toLowerCase() + '@example.com' };
  if (used.has(p.email)) continue;
  used.add(p.email);
  run('INSERT INTO users(name, email, role, password_hash, active, created_at, must_change_pw) VALUES (?,?,?,?,1,?,0)', p.name, p.email, role, 'x', now());
}
// Demo-friendly wiring: two AMs, a designer on the Pixi draft, a caption rule to try the checker
const am2 = one("SELECT id FROM users WHERE role = 'account_manager' AND id NOT IN (SELECT account_manager_id FROM clients WHERE account_manager_id IS NOT NULL) ORDER BY id LIMIT 1");
if (am2) run("UPDATE clients SET account_manager_id = ? WHERE code IN ('SEVENSECRETS','PIXI')", am2.id);
const designer = one("SELECT id FROM users WHERE role = 'designer' ORDER BY id LIMIT 1");
if (designer) run("UPDATE tasks SET designer_id = ? WHERE code = 'BM-1006'", designer.id);
run("UPDATE clients SET caption_rules = ? WHERE code = 'DRBABY'", JSON.stringify({ banned: ['cash on delivery', 'السعر في الخاص'], max_chars: 300, notes: 'Always show the real product pack. No prices in captions.' }));
// Every demo password is the same and compared in the browser (no real secrets inside the file).
run("UPDATE users SET password_hash = 'demo$demo-2026', must_change_pw = 0");
run("UPDATE clients SET password_hash = 'demo$demo-2026'");
run('DELETE FROM sessions');

const tmpDb = path.join(process.env.DATA_DIR, 'demo-export.db');
dbm.db.exec(`VACUUM INTO '${tmpDb.replace(/'/g, "''")}'`);
const dbB64 = fs.readFileSync(tmpDb).toString('base64');
const files = {};
for (const f of all('SELECT id, mime, path FROM files')) {
  files[f.id] = `data:${f.mime};base64,` + fs.readFileSync(path.join(dbm.UPLOAD_DIR, f.path)).toString('base64');
}

// ---------- 2. bundle the real backend with browser stand-ins ----------
const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const modules = {
  './lib/settings': src('lib/settings.js'),
  './lib/assets': src('lib/assets.js'),
  './lib/workflow': src('lib/workflow.js'),
  './server': src('server.js'),
};
const bundle = Object.entries(modules).map(([name, code]) =>
  `MODS[${JSON.stringify(name)}] = function (module, exports, require, __dirname, __filename) {\n${code}\n};`).join('\n');

// ---------- 3. screens: the real dashboard + portal code, with small demo patches ----------
const patch = (code, pairs, file) => {
  for (const [a, b] of pairs) {
    if (!code.includes(a)) throw new Error(`Demo patch target missing in ${file}: ${a.slice(0, 60)}`);
    code = code.split(a).join(b);
  }
  return code;
};
const img = (p, mime) => `data:${mime};base64,` + fs.readFileSync(path.join(ROOT, 'public', p)).toString('base64');
const BRAND = { '/brand/logo-white.png': img('brand/logo-white.png', 'image/png'), '/brand/symbol.png': img('brand/symbol.png', 'image/png') };
const brandify = (code) => { for (const [k, v] of Object.entries(BRAND)) code = code.split(`'${k}'`).join(JSON.stringify(v)); return code; };

const appJs = brandify(patch(src('public/app.js'), [
  ["if (a.kind === 'file') v.src = '/api/files/' + a.fileId;", "if (a.kind === 'file') v.src = parent.DEMO.file(a.fileId);"],
  ["window.open(c.portal_url, '_blank', 'noopener')", 'parent.DEMO.openPortal(c.id)'],
], 'app.js'));
const portalJs = brandify(patch(src('public/portal.js'), [
  ["const slug = location.pathname.split('/')[2];", 'const slug = window.BM_SLUG;'],
], 'portal.js'));
const settingsJs = src('public/settings.js');
const sharedJs = src('public/shared.js');
const css = { shared: src('public/shared.css'), app: src('public/app.css'), portal: src('public/portal.css') };

// ---------- 4. assemble ----------
const esc = (s) => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const payload = { dbB64, files, sharedJs, appJs, portalJs, settingsJs, css };
const sqlJs = fs.readFileSync(path.join(SQLJS, 'sql-wasm.js'), 'utf8');
const wasmB64 = fs.readFileSync(path.join(SQLJS, 'sql-wasm.wasm')).toString('base64');
let html = fs.readFileSync(path.join(__dirname, 'demo_shell.html'), 'utf8');
html = html
  .replace('/*__SQLJS__*/', () => esc(sqlJs))
  .replace('/*__WASM__*/', () => JSON.stringify(wasmB64))
  .replace('/*__PAYLOAD__*/', () => esc(JSON.stringify(payload)))
  .replace('/*__BUNDLE__*/', () => esc(bundle))
  .split('__SYMBOL__').join(BRAND['/brand/symbol.png'])
  .replace('__BUILT__', new Date().toISOString().slice(0, 10));
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, html);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
console.log(`Demo written: ${OUT} (${(html.length / 1048576).toFixed(2)} MB)`);
