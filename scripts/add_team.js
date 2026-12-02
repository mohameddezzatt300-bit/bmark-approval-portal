'use strict';
// Create team accounts from a roster file. Safe to re-run: existing emails are skipped, never overwritten.
// Usage: node --no-warnings scripts/add_team.js [path/to/team.json]   (default: <DATA_DIR>/team.json)
// Roster: [{ "name": "Aya Tahoun", "email": "aya@example.com", "role": "account_manager" }, ...]
// Each new account gets a temporary password that must be changed at first sign-in.
// Passwords are written ONLY to <DATA_DIR>/team-credentials-<timestamp>.csv (owner-readable) — never printed.
const fs = require('node:fs');
const path = require('node:path');
const { one, run, now, ROLES, DATA_DIR } = require('../lib/db');
const { hashPassword, generatePassword } = require('../lib/security');

const file = path.resolve(process.argv[2] || path.join(DATA_DIR, 'team.json'));
const roster = JSON.parse(fs.readFileSync(file, 'utf8'));
if (!Array.isArray(roster)) throw new Error('Roster must be a JSON array.');

const created = [], skipped = [];
for (const p of roster) {
  const name = String(p.name || '').trim();
  const email = String(p.email || '').trim().toLowerCase();
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) throw new Error(`Bad roster entry: ${JSON.stringify(p)}`);
  if (!ROLES.includes(p.role)) throw new Error(`Unknown role "${p.role}" for ${name}. Use one of: ${ROLES.join(', ')}`);
  if (one('SELECT 1 FROM users WHERE email = ?', email)) { skipped.push(`${name} <${email}>`); continue; }
  const pw = generatePassword();
  run('INSERT INTO users(name, email, role, password_hash, active, created_at, must_change_pw) VALUES (?,?,?,?,1,?,1)', name, email, p.role, hashPassword(pw), now());
  created.push({ name, email, role: p.role, pw });
  run('INSERT INTO audit_log(task_id, actor_type, actor_name, action, feedback, created_at) VALUES (NULL, ?, ?, ?, ?, ?)', 'system', 'Team script (add_team.js)', 'system_action', `Created account ${name} <${email}> as ${p.role}`, now());
}

if (created.length) {
  const out = path.join(DATA_DIR, `team-credentials-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`);
  const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
  fs.writeFileSync(out, '﻿name,email,role,temporary_password\n' + created.map((c) => [c.name, c.email, c.role, c.pw].map(esc).join(',')).join('\n') + '\n', { mode: 0o600 });
  console.log(`Created ${created.length} account(s):`);
  for (const c of created) console.log(`  + ${c.name.padEnd(14)} ${c.role.padEnd(16)} ${c.email}`);
  console.log(`Temporary passwords saved to: ${out}`);
  console.log('Hand each person their own password privately, then delete that file. Everyone must set a new password at first sign-in.');
}
if (skipped.length) console.log(`Skipped (already exist): ${skipped.join(', ')}`);
if (!created.length && !skipped.length) console.log('Roster is empty.');
