'use strict';
// Portal settings: one schema, validated writes, cached reads. Only the System Owner can change them.
const { all, run } = require('./db');

const UPLOAD_TYPES = {
  'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WebP', 'image/gif': 'GIF',
  'video/mp4': 'MP4', 'video/quicktime': 'MOV', 'video/webm': 'WebM', 'application/pdf': 'PDF',
};

// group → ordered fields. type: text | textarea | bool | int | color | multi | list
const SCHEMA = [
  { group: 'general', title: 'General & branding', fields: [
    { key: 'workspace_name', type: 'text', label: 'Workspace name', default: 'B-Mark Approval Workspace', max: 60 },
    { key: 'portal_welcome', type: 'textarea', label: 'Client welcome message', default: 'Review the latest content and share your feedback below.', max: 300, help: 'Shown under “Welcome, <client>” in the client portal.' },
    { key: 'support_whatsapp', type: 'text', label: 'Support WhatsApp number', default: '', max: 20, pattern: '^\\+?[0-9 ]{8,20}$', help: 'International format, e.g. +201001234567. Shows a “Message us on WhatsApp” button in the portal. Leave empty to hide.' },
    { key: 'support_email', type: 'text', label: 'Support email', default: '', max: 120, pattern: '^\\S+@\\S+\\.\\S+$', help: 'Optional. Shown in the portal next to WhatsApp.' },
    { key: 'time_zone', type: 'choice', label: 'Time zone', default: 'Africa/Cairo', options: { 'Africa/Cairo': 'Cairo (EET)', 'Asia/Riyadh': 'Riyadh (AST)', 'Asia/Dubai': 'Dubai (GST)', 'Asia/Qatar': 'Doha (AST)', 'Asia/Amman': 'Amman', 'Asia/Kuwait': 'Kuwait', 'UTC': 'UTC' }, help: 'Decides what “today” and “overdue” mean for dates and at-risk alerts.' },
    { key: 'color_primary', type: 'color', label: 'Primary colour (navy)', default: '#15224F' },
    { key: 'color_accent', type: 'color', label: 'Accent colour (orange)', default: '#F58220' },
    { key: 'color_highlight', type: 'color', label: 'Highlight colour (yellow)', default: '#FFC02E' },
  ] },
  { group: 'workflow', title: 'Approval workflow', fields: [
    { key: 'require_hsm', confirmOff: 'Work will skip the Head of Social Media and go straight to the Account Manager. Continue?', type: 'bool', label: 'Require Head of Social Media approval', default: true, help: 'When off, submissions go straight to the Account Manager. The brief requires both approvals — turn off only for emergencies.' },
    { key: 'require_approve_note', type: 'bool', label: 'Internal approvers must write a comment', default: false },
    { key: 'allow_plan_approve_all', type: 'bool', label: 'Clients can approve a whole plan in one click', default: true, help: 'When off, the client must approve every item one by one.' },
    { key: 'allow_client_comments', type: 'bool', label: 'Clients can leave a general comment', default: true },
    { key: 'allow_split', type: 'bool', label: 'Allow splitting rejected plan items into a revision task', default: true },
  ] },
  { group: 'portal', title: 'Client portal & security', fields: [
    { key: 'client_password_required', confirmOff: 'Anyone who has a client\u2019s link will open that client\u2019s review space and can approve or reject. Continue?', type: 'bool', label: 'Clients need a password', default: false, help: 'Off: the private link alone opens the client\u2019s review space. If a link leaks, use “Replace link” on that client.' },
    { key: 'staff_password_required', confirmOff: 'Anyone who can open the dashboard will be able to sign in as any team member — including the System Owner — by typing their email. Continue?', type: 'bool', label: 'Team needs a password', default: false, help: 'Off: team members sign in with their work email only. Keep this on once the portal is online.' },
    { key: 'portal_maintenance', confirmOn: 'Every client will be locked out of the portal until you turn this off. Continue?', type: 'bool', label: 'Maintenance mode (client portal offline)', default: false, help: 'Clients see the message below instead of their content. The team dashboard keeps working.' },
    { key: 'maintenance_message', depends: 'portal_maintenance', type: 'textarea', label: 'Maintenance message', default: 'We are updating the review space. Please check back shortly.', max: 300 },
    { key: 'client_session_days', type: 'int', label: 'Client stays signed in for (days)', default: 30, min: 1, max: 90 },
    { key: 'staff_session_hours', type: 'int', label: 'Team stays signed in for (hours)', default: 12, min: 1, max: 168 },
    { key: 'max_login_attempts', type: 'int', label: 'Failed logins before lock', default: 5, min: 3, max: 20 },
    { key: 'lockout_minutes', type: 'int', label: 'Lock duration (minutes)', default: 15, min: 1, max: 1440 },
    { key: 'client_password_min', type: 'int', label: 'Minimum client password length', default: 8, min: 6, max: 64 },
  ] },
  { group: 'uploads', title: 'Files & links', fields: [
    { key: 'max_upload_mb', type: 'int', label: 'Max upload size (MB)', default: 150, min: 1, max: 500 },
    { key: 'allowed_upload_types', type: 'multi', label: 'Allowed upload types', default: Object.keys(UPLOAD_TYPES), options: UPLOAD_TYPES },
    { key: 'allow_external_links', type: 'bool', label: 'Allow non-Drive https links', default: true, help: 'When off, only Google Drive file links and uploads are accepted.' },
  ] },
  { group: 'notifications', title: 'Notifications', fields: [
    { key: 'notify_submit', type: 'bool', label: 'Head of Social Media: new submission', default: true },
    { key: 'notify_hsm_approved', type: 'bool', label: 'Account Manager: passed first review', default: true },
    { key: 'notify_rejected', type: 'bool', label: 'Creator: work returned', default: true },
    { key: 'notify_published', type: 'bool', label: 'Client + team: content published to the portal', default: true },
    { key: 'notify_client_response', type: 'bool', label: 'Team: client approved, rejected or commented', default: true },
  ] },
  { group: 'features', title: 'Extra features', fields: [
    { key: 'feature_at_risk', type: 'bool', label: 'At-risk alerts', default: true, help: 'Overview lists tasks whose date is close but are not approved yet.' },
    { key: 'at_risk_days', depends: 'feature_at_risk', type: 'int', label: 'At-risk window (days before the date)', default: 3, min: 1, max: 30 },
    { key: 'feature_reminders', type: 'bool', label: 'Client response reminders', default: true, help: 'Notifies the Account Manager when a client has not responded in time (checked every 15 minutes).' },
    { key: 'reminder_hours', depends: 'feature_reminders', type: 'int', label: 'Remind after (hours without a client response)', default: 48, min: 1, max: 336 },
    { key: 'feature_caption_rules', type: 'bool', label: 'Caption checker (per-client rules)', default: true, help: 'Blocks submission when a caption uses a client’s banned words or is too long. Rules are set in each client’s profile.' },
    { key: 'caption_max_chars', depends: 'feature_caption_rules', type: 'int', label: 'Default max caption length', default: 2200, min: 50, max: 10000 },
    { key: 'feature_reject_tags', type: 'bool', label: 'Rejection reason tags', default: false, help: 'Reviewers pick a reason when returning work, so you can see where rejections come from.' },
    { key: 'reject_tags', depends: 'feature_reject_tags', type: 'list', label: 'Reason tags', default: ['Copy', 'Design', 'Brand', 'Wrong info', 'Timing'], max: 12 },
  ] },
];

const FIELDS = {};
for (const g of SCHEMA) for (const f of g.fields) FIELDS[f.key] = { ...f, group: g.group };

let cache = null;
function load() {
  const out = {};
  for (const [k, f] of Object.entries(FIELDS)) out[k] = Array.isArray(f.default) ? [...f.default] : f.default;
  for (const r of all("SELECT key, value FROM settings WHERE key LIKE 'cfg.%'")) {
    const k = r.key.slice(4);
    if (FIELDS[k]) { try { out[k] = JSON.parse(r.value); } catch { /* keep default */ } }
  }
  cache = out;
  return out;
}
const get = (k) => (cache || load())[k];
const values = () => ({ ...(cache || load()) });

class SettingsError extends Error {}
function coerce(f, v) {
  switch (f.type) {
    case 'bool': return v === true || v === 'true' || v === 1;
    case 'int': {
      const n = Math.round(Number(v));
      if (!Number.isFinite(n) || n < f.min || n > f.max) throw new SettingsError(`“${f.label}” must be between ${f.min} and ${f.max}.`);
      return n;
    }
    case 'color':
      if (!/^#[0-9a-fA-F]{6}$/.test(String(v))) throw new SettingsError(`“${f.label}” must be a colour like #15224F.`);
      return String(v).toUpperCase();
    case 'choice':
      if (!Object.prototype.hasOwnProperty.call(f.options, v)) throw new SettingsError(`Pick a valid option for “${f.label}”.`);
      return v;
    case 'multi': {
      const arr = (Array.isArray(v) ? v : []).filter((x) => Object.prototype.hasOwnProperty.call(f.options, x));
      if (!arr.length) throw new SettingsError(`Pick at least one option for “${f.label}”.`);
      return [...new Set(arr)];
    }
    case 'list': {
      const arr = (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => String(x).trim().slice(0, 40)).filter(Boolean);
      return [...new Set(arr)].slice(0, f.max || 20);
    }
    default: {
      const s = String(v ?? '').trim().slice(0, f.max || 500);
      if (s && f.pattern && !new RegExp(f.pattern).test(s)) throw new SettingsError(`“${f.label}” is not valid.`);
      return s;
    }
  }
}

// Validates everything first, then writes; returns [{key,label,from,to}] for the audit log.
function update(patch) {
  const cur = values();
  const changes = [];
  for (const [k, v] of Object.entries(patch || {})) {
    const f = FIELDS[k];
    if (!f) continue;
    const nv = coerce(f, v);
    if (JSON.stringify(nv) !== JSON.stringify(cur[k])) changes.push({ key: k, label: f.label, from: cur[k], to: nv });
  }
  for (const c of changes) {
    run("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", 'cfg.' + c.key, JSON.stringify(c.to));
  }
  cache = null;
  return changes;
}
function reset(group) {
  const keys = Object.values(FIELDS).filter((f) => f.group === group).map((f) => f.key);
  const before = values();
  for (const k of keys) run('DELETE FROM settings WHERE key = ?', 'cfg.' + k);
  cache = null;
  const after = values();
  return keys.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).map((k) => ({ key: k, label: FIELDS[k].label, from: before[k], to: after[k] }));
}

function themeCss() {
  const v = values();
  const hex = (h, a) => { const n = parseInt(h.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
  return `:root{--navy:${v.color_primary};--ink:${v.color_primary};--orange:${v.color_accent};--teal:${v.color_accent};--yellow:${v.color_highlight};` +
    `--brand-grad:linear-gradient(135deg,${v.color_highlight} 0%,${v.color_accent} 100%);--accent-ring:${hex(v.color_accent, 0.18)};}`;
}

// Calendar date (YYYY-MM-DD) in the configured time zone, offset by N days.
function localDate(offsetDays = 0) {
  return new Date(Date.now() + offsetDays * 864e5).toLocaleDateString('en-CA', { timeZone: get('time_zone') });
}

module.exports = { localDate, SCHEMA, FIELDS, get, values, update, reset, themeCss, SettingsError, UPLOAD_TYPES };
