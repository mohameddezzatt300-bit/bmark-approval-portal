'use strict';
const crypto = require('node:crypto');
const { one, run } = require('./db');
const settings = require('./settings');

// ---- Passwords (scrypt, per-hash salt) ----
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(pw), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}
function verifyPassword(pw, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, s, k] = stored.split('$');
  const key = crypto.scryptSync(String(pw), Buffer.from(s, 'base64'), 64, { N: 16384, r: 8, p: 1 });
  const want = Buffer.from(k, 'base64');
  return want.length === key.length && crypto.timingSafeEqual(want, key);
}
function generatePassword() {
  // readable, 12 chars, no ambiguous characters
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(12);
  let out = '';
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out.slice(0, 4) + '-' + out.slice(4, 8) + '-' + out.slice(8);
}
function randomSlug() { return crypto.randomBytes(16).toString('base64url'); }

// ---- Sessions (token in HttpOnly cookie, only its hash stored) ----
const ttl = (kind) => kind === 'staff' ? settings.get('staff_session_hours') * 3600e3 : settings.get('client_session_days') * 24 * 3600e3;
const SESSION_TTL = { get staff() { return ttl('staff'); }, get client() { return ttl('client'); } };
const COOKIE = { staff: 'bm_staff', client: 'bm_client' };
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

function createSession(kind, subjectId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const t = Date.now();
  run('INSERT INTO sessions(token_hash, kind, subject_id, expires_at, created_at) VALUES (?,?,?,?,?)',
    sha(token), kind, subjectId, t + ttl(kind), t);
  return token;
}
function readSession(kind, token) {
  if (!token) return null;
  const s = one('SELECT * FROM sessions WHERE token_hash = ? AND kind = ?', sha(token), kind);
  if (!s) return null;
  if (s.expires_at < Date.now()) { run('DELETE FROM sessions WHERE token_hash = ?', s.token_hash); return null; }
  return s;
}
function destroySession(token) { if (token) run('DELETE FROM sessions WHERE token_hash = ?', sha(token)); }
function destroySubjectSessions(kind, id) { run('DELETE FROM sessions WHERE kind = ? AND subject_id = ?', kind, id); }
function destroyAllSessions(kind, exceptToken) {
  if (exceptToken) run('DELETE FROM sessions WHERE kind = ? AND token_hash <> ?', kind, sha(exceptToken));
  else run('DELETE FROM sessions WHERE kind = ?', kind);
}

function cookieHeader(name, value, maxAgeMs, secure) {
  const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (maxAgeMs === 0) parts.push('Max-Age=0'); else parts.push(`Max-Age=${Math.floor(maxAgeMs / 1000)}`);
  if (secure) parts.push('Secure');
  return parts.join('; ');
}
function parseCookies(header) {
  const out = {};
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// ---- Login throttling: N failures per key per window (both from settings) ----
const failures = new Map();
const windowMs = () => settings.get('lockout_minutes') * 60e3;
function isLocked(key) {
  const f = failures.get(key);
  if (!f) return false;
  if (Date.now() - f.first > windowMs()) { failures.delete(key); return false; }
  return f.count >= settings.get('max_login_attempts');
}
function recordFailure(key) {
  const f = failures.get(key);
  if (!f || Date.now() - f.first > windowMs()) failures.set(key, { first: Date.now(), count: 1 });
  else f.count++;
}
function clearFailures(key) { failures.delete(key); }

module.exports = {
  hashPassword, verifyPassword, generatePassword, randomSlug,
  createSession, readSession, destroySession, destroySubjectSessions, destroyAllSessions,
  cookieHeader, parseCookies, COOKIE, SESSION_TTL,
  isLocked, recordFailure, clearFailures,
};
