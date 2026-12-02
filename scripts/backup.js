'use strict';
// Consistent snapshot of the database + list of uploads. Usage: node scripts/backup.js [targetDir]
const fs = require('node:fs');
const path = require('node:path');
const { db, DATA_DIR, UPLOAD_DIR } = require('../lib/db');

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const target = path.resolve(process.argv[2] || path.join(DATA_DIR, 'backups', stamp));
fs.mkdirSync(target, { recursive: true });
db.exec(`VACUUM INTO '${path.join(target, 'portal.db').replace(/'/g, "''")}'`);
fs.cpSync(UPLOAD_DIR, path.join(target, 'uploads'), { recursive: true });
// keep the 14 most recent backups inside DATA_DIR/backups
const dir = path.join(DATA_DIR, 'backups');
if (fs.existsSync(dir)) fs.readdirSync(dir).sort().slice(0, -14).forEach((d) => fs.rmSync(path.join(dir, d), { recursive: true, force: true }));
console.log('Backup written to ' + target);
