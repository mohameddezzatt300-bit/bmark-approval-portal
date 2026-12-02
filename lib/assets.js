'use strict';
// Asset references: Google Drive links (central B-Mark Drive), uploaded files, or plain https media URLs.
const { one } = require('./db');
const settings = require('./settings');

const UPLOAD_MIME = {
  'image/jpeg': 'image', 'image/png': 'image', 'image/webp': 'image', 'image/gif': 'image',
  'video/mp4': 'video', 'video/quicktime': 'video', 'video/webm': 'video',
  'application/pdf': 'pdf',
};
const MAX_UPLOAD_BYTES = 150 * 1024 * 1024;

class AssetError extends Error {}

function parseDrive(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (!['drive.google.com', 'docs.google.com'].includes(u.hostname)) return null;
  if (/\/folders\//.test(u.pathname) || u.pathname.includes('/drive/u/') && !/\/file\/d\//.test(u.pathname)) {
    return { folder: true };
  }
  let m = u.pathname.match(/\/file\/d\/([\w-]{10,})/)
    || u.pathname.match(/\/(?:document|presentation|spreadsheets)\/d\/([\w-]{10,})/);
  let id = m ? m[1] : u.searchParams.get('id');
  if (!id || !/^[\w-]{10,}$/.test(id)) return null;
  const docKind = (u.pathname.match(/\/(document|presentation|spreadsheets)\//) || [])[1] || null;
  return { id, docKind };
}

function hintFromName(name) {
  const ext = String(name || '').toLowerCase().split('?')[0].split('.').pop();
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'].includes(ext)) return 'image';
  if (['mp4', 'mov', 'webm', 'm4v'].includes(ext)) return 'video';
  if (ext === 'pdf') return 'pdf';
  return null;
}

// Validate & normalise one asset reference coming from the dashboard.
function normalizeAsset(a) {
  if (!a || typeof a !== 'object') throw new AssetError('Invalid asset.');
  const out = {};
  if (a.date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a.date)) throw new AssetError('Asset dates must be YYYY-MM-DD.');
    out.date = a.date;
  }
  if (a.label) out.label = String(a.label).slice(0, 120);
  if (a.kind === 'file') {
    const f = one('SELECT id, name, mime FROM files WHERE id = ?', String(a.fileId || ''));
    if (!f) throw new AssetError('Uploaded file not found.');
    return { ...out, kind: 'file', fileId: f.id, name: f.name, mime: f.mime, media: UPLOAD_MIME[f.mime] || 'image' };
  }
  const url = String(a.url || '').trim();
  if (!/^https:\/\//i.test(url)) throw new AssetError('Links must start with https://');
  const d = parseDrive(url);
  if (d && d.folder) throw new AssetError('Drive folder links are not allowed — link the individual file so clients never see internal folders.');
  if (d) {
    const media = a.media && ['image', 'video', 'pdf', 'doc'].includes(a.media) ? a.media : (d.docKind ? 'doc' : 'auto');
    return { ...out, kind: 'drive', driveId: d.id, docKind: d.docKind, name: String(a.name || 'Drive file').slice(0, 160), media };
  }
  if (/google\.com/i.test(new URL(url).hostname)) throw new AssetError('Unrecognised Google link. Use a Drive "file/d/…" share link.');
  if (!settings.get('allow_external_links')) throw new AssetError('Only Google Drive file links and uploads are allowed (see Settings → Files & links).');
  return { ...out, kind: 'url', url, name: String(a.name || url.split('/').pop() || 'Link').slice(0, 160), media: hintFromName(url) || 'link' };
}

// Optional live check against the Drive API (only when GOOGLE_API_KEY is configured).
async function checkDriveAccess(driveId) {
  const key = process.env.GOOGLE_API_KEY;
  if (!key) return { checked: false };
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveId)}?fields=name,mimeType&supportsAllDrives=true&key=${encodeURIComponent(key)}`);
  if (!r.ok) return { checked: true, ok: false, reason: 'File is not viewable by link. In Drive set "Anyone with the link → Viewer" (never Editor).' };
  const j = await r.json();
  if (j.mimeType === 'application/vnd.google-apps.folder') return { checked: true, ok: false, reason: 'That link is a folder.' };
  return { checked: true, ok: true, name: j.name, mimeType: j.mimeType };
}

// Collect every uploaded-file id referenced in a version's data (used for client authorisation).
function fileIdsIn(data) {
  const ids = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      if (v.kind === 'file' && v.fileId) ids.add(v.fileId);
      Object.values(v).forEach(walk);
    }
  };
  walk(data);
  return ids;
}

module.exports = { normalizeAsset, parseDrive, checkDriveAccess, fileIdsIn, AssetError, UPLOAD_MIME, MAX_UPLOAD_BYTES };
