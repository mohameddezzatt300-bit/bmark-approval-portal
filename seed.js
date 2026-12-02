'use strict';
// Demo data. Run `node seed.js --reset` to wipe and rebuild. All passwords here are LOCAL TEST VALUES.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { one, run, now, UPLOAD_DIR, DATA_DIR } = require('./lib/db');
const { hashPassword } = require('./lib/security');

const DEMO = {
  staffPassword: 'bmark-demo-2026',
  clientPassword: 'client-demo-2026',
  users: [
    ['Mohamed Owner', 'owner@bmark.test', 'owner'],
    ['Nour Admin', 'admin@bmark.test', 'admin'],
    ['Salma Head of Social', 'social@bmark.test', 'head_social'],
    ['Karim Account Manager', 'am@bmark.test', 'account_manager'],
    ['Youssef Creator', 'creator@bmark.test', 'creator'],
    ['Mariam Creator', 'creator2@bmark.test', 'creator'],
  ],
  clients: [
    ['DRBABY', 'Dr. Baby', 'demo-drbaby-portal-link'],
    ['ALTAMRA', 'Altamra', 'demo-altamra-portal-link'],
    ['SEVENSECRETS', 'Seven Secrets', 'demo-sevensecrets-link'],
    ['PIXI', 'Pixi', 'demo-pixi-portal-link'],
  ],
};

const F = (label, type, extra = {}) => ({ key: label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''), label, client_label: '', type, required: false, client_visible: true, help: '', ...extra });
const TYPES = [
  { name: 'Static post', layout: 'static', description: 'Single artwork with caption.', fields: [F('Artwork', 'assets', { required: true }), F('Caption', 'caption', { required: true }), F('Platforms', 'platforms'), F('Publish date', 'date', { required: true }), F('Internal brief', 'textarea', { client_visible: false })] },
  { name: 'Carousel', layout: 'carousel', description: 'Multiple slides, one caption.', fields: [F('Slides', 'assets', { required: true }), F('Caption', 'caption', { required: true }), F('Platforms', 'platforms'), F('Publish date', 'date', { required: true }), F('Internal brief', 'textarea', { client_visible: false })] },
  { name: 'Reel / video', layout: 'reel', description: 'Video preview; PDF fallback for storyboard reels.', fields: [F('Video or storyboard', 'assets', { required: true }), F('Caption', 'caption', { required: true }), F('Platforms', 'platforms'), F('Publish date', 'date', { required: true }), F('Music / sound', 'text')] },
  { name: 'Stories', layout: 'stories', description: 'Each story frame shown separately with its own date.', fields: [F('Story frames', 'assets', { required: true, per_asset_date: true }), F('Platforms', 'platforms'), F('Link sticker', 'text')] },
  { name: 'Banner', layout: 'banner', description: 'Artwork only — no caption.', show_caption: false, fields: [F('Artwork', 'assets', { required: true }), F('Placement', 'select', { options: ['Website hero', 'Facebook cover', 'Email header', 'Marketplace'] })] },
  { name: 'Dark ad', layout: 'dark_ad', description: 'Reviewed like a post but never published on the page — no dates.', show_date: false, client_label: 'Ad', fields: [F('Creatives', 'assets', { required: true }), F('Primary text', 'caption', { required: true }), F('Headline', 'text'), F('Call to action', 'select', { options: ['Shop now', 'Order now', 'Send message', 'Learn more'] }), F('Platforms', 'platforms'), F('Audience note', 'textarea', { client_visible: false })] },
  { name: 'Content plan', kind: 'plan', layout: 'plan', description: 'Monthly plan reviewed item by item.', fields: [F('Plan overview', 'textarea'), F('Strategy notes (internal)', 'textarea', { client_visible: false })] },
];

function art(name, title, sub, c1, c2, w = 1080, h = 1350) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
<rect width="${w}" height="${h}" fill="url(#g)"/>
<circle cx="${w * 0.78}" cy="${h * 0.22}" r="${w * 0.22}" fill="#fff" opacity=".12"/>
<circle cx="${w * 0.15}" cy="${h * 0.85}" r="${w * 0.3}" fill="#000" opacity=".08"/>
<text x="${w * 0.08}" y="${h * 0.62}" font-family="Helvetica, Arial, sans-serif" font-size="${w * 0.085}" font-weight="700" fill="#fff">${title}</text>
<text x="${w * 0.08}" y="${h * 0.62 + w * 0.08}" font-family="Helvetica, Arial, sans-serif" font-size="${w * 0.04}" fill="#fff" opacity=".85">${sub}</text>
<text x="${w * 0.08}" y="${h * 0.1}" font-family="Helvetica, Arial, sans-serif" font-size="${w * 0.03}" letter-spacing="4" fill="#fff" opacity=".7">SAMPLE ARTWORK</text>
</svg>`;
  const id = crypto.randomBytes(12).toString('hex');
  fs.writeFileSync(path.join(UPLOAD_DIR, id), svg);
  run('INSERT INTO files(id, name, mime, size, path, uploaded_by, created_at) VALUES (?,?,?,?,?,?,?)', id, name, 'image/svg+xml', Buffer.byteLength(svg), id, null, now());
  return { kind: 'file', fileId: id };
}

function seedTypes(t0) {
  const types = {};
  TYPES.forEach((t, i) => {
    run('INSERT INTO task_types(name, description, client_label, kind, layout, fields, show_caption, show_date, show_platform, active, sort, updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?)',
      t.name, t.description, t.client_label || '', t.kind || 'single', t.layout, JSON.stringify(t.fields), t.show_caption === false ? 0 : 1, t.show_date === false ? 0 : 1, 1, i, t0);
    types[t.layout] = one('SELECT * FROM task_types WHERE name = ?', t.name);
  });
  return types;
}

// Production first run: no demo data — one admin from env vars + the default task types.
function bootstrapProduction() {
  const email = String(process.env.ADMIN_EMAIL || '').trim();
  const pw = String(process.env.ADMIN_PASSWORD || '');
  if (!/^\S+@\S+\.\S+$/.test(email) || pw.length < 12) {
    console.error('First run with SEED_DEMO=0 needs ADMIN_EMAIL and ADMIN_PASSWORD (12+ characters).');
    process.exit(1);
  }
  const t0 = now();
  run('INSERT INTO users(name, email, role, password_hash, active, created_at) VALUES (?,?,?,?,1,?)', process.env.ADMIN_NAME || 'B-Mark Owner', email, 'owner', hashPassword(pw), t0);
  seedTypes(t0);
  console.log(`Production database created. Admin: ${email}. Add the team under Admin → Team & roles. Sign in, then use “Change password” in the sidebar.`);
}

// Demo databases created before the owner role existed get the demo owner account.
function ensureDemoOwner() {
  if (one("SELECT 1 FROM users WHERE role = 'owner'")) return;
  if (one("SELECT 1 FROM users WHERE email = 'owner@bmark.test'")) return;
  run('INSERT INTO users(name, email, role, password_hash, active, created_at) VALUES (?,?,?,?,1,?)', 'Mohamed Owner', 'owner@bmark.test', 'owner', hashPassword(DEMO.staffPassword), now());
  console.log('Added demo System Owner: owner@bmark.test');
}

function seed() {
  const wf = require('./lib/workflow');
  const t0 = now();
  const users = {};
  for (const [name, email, role] of DEMO.users) {
    run('INSERT INTO users(name, email, role, password_hash, active, created_at) VALUES (?,?,?,?,1,?)', name, email, role, hashPassword(DEMO.staffPassword), t0);
    users[role === 'creator' && users.creator ? 'creator2' : role] = one('SELECT * FROM users WHERE email = ?', email);
  }
  const clients = {};
  for (const [code, name, slug] of DEMO.clients) {
    run('INSERT INTO clients(code, name, slug, password_hash, password_set_at, active, account_manager_id, internal_notes, created_at) VALUES (?,?,?,?,?,1,?,?,?)',
      code, name, slug, hashPassword(DEMO.clientPassword), t0, users.account_manager.id, code === 'DRBABY' ? 'Prefers reviewing plans on mobile. Matcha capsules currently out of stock.' : '', t0);
    clients[code] = one('SELECT * FROM clients WHERE code = ?', code);
  }
  const types = seedTypes(t0);

  const C = users.creator, H = users.head_social, A = users.account_manager;
  const make = (client, type, title, due, draft) => {
    const t = wf.createTask(C, { client_id: clients[client].id, type_id: types[type].id, title, due_date: due });
    wf.saveDraft(C, t, { title, due_date: due, draft });
    return () => one('SELECT * FROM tasks WHERE id = ?', t.id);
  };
  const toClient = (get) => {
    wf.submit(C, get());
    wf.review(H, get(), 'approve', 'Looks on-brand.');
    wf.review(A, get(), 'approve');
  };

  // 1. Dr. Baby — monthly plan, waiting for the client
  const plan = make('DRBABY', 'plan', 'December Content Plan', '2026-12-01', {
    values: { plan_overview: 'December focuses on gifting season: matcha rituals, the Arabic coffee range and a granola bundle for the new year.', strategy_notes_internal: 'Push granola bundle hardest — highest margin.' },
    items: [
      { id: 'it-matcha', type_id: types.static.id, values: { artwork: [art('matcha.svg', 'Matcha ritual', 'Slow mornings, done right', '#2f7d4f', '#9fd36b')], caption: 'Your morning ritual deserves better than rushed coffee. Whisk, sip, breathe. 🍵', platforms: ['Instagram', 'Facebook'], publish_date: '2026-12-03' } },
      { id: 'it-coffee', type_id: types.carousel.id, values: { slides: [art('coffee1.svg', 'Arabic coffee', 'Slide 1 — the roast', '#6b3f1d', '#c98b4e'), art('coffee2.svg', 'Cardamom', 'Slide 2 — the spice', '#4b2c14', '#b07a3c'), art('coffee3.svg', 'Serve it', 'Slide 3 — the moment', '#7a4a22', '#e0ad6a')], caption: 'Three steps to the perfect cup of Arabic coffee. Swipe ➡️', platforms: ['Instagram'], publish_date: '2026-12-07' } },
      { id: 'it-granola', type_id: types.reel.id, values: { video_or_storyboard: [art('granola.svg', 'Granola bundle', 'Reel storyboard — frame 1', '#b5651d', '#f3c26b', 1080, 1920)], caption: 'New year, better breakfast. The granola bundle is here.', platforms: ['Instagram', 'TikTok'], publish_date: '2026-12-12', music_sound: 'Trending upbeat acoustic' } },
      { id: 'it-stories', type_id: types.stories.id, values: { story_frames: [{ ...art('story1.svg', 'Gift guide', 'Story 1', '#1f4e79', '#5fa8d3', 1080, 1920), date: '2026-12-15' }, { ...art('story2.svg', 'Under 500 EGP', 'Story 2', '#123a5c', '#4a90c2', 1080, 1920), date: '2026-12-16' }], platforms: ['Instagram'], link_sticker: 'Shop gifts' } },
      { id: 'it-ad', type_id: types.dark_ad.id, values: { creatives: [art('ad.svg', 'Matcha set', '20% off this week', '#14532d', '#22c55e')], primary_text: 'Ceremonial-grade matcha, whisk included. Limited stock.', headline: 'The matcha starter set', call_to_action: 'Shop now', platforms: ['Facebook', 'Instagram'], audience_note_internal: 'Retargeting 30d site visitors' } },
    ],
  });
  toClient(plan);

  // 2. Dr. Baby — approved reel
  const reel = make('DRBABY', 'reel', 'Matcha Masala Reel', '2026-11-20', { values: { video_or_storyboard: [art('reel.svg', 'Matcha masala', 'Reel cover', '#3f6212', '#a3e635', 1080, 1920)], caption: 'Masala chai met matcha. It went well.', platforms: ['Instagram', 'TikTok'], publish_date: '2026-11-20' } });
  toClient(reel);
  wf.clientApprove(clients.DRBABY, reel());

  // 3. Dr. Baby — dark ad the client rejected
  const ad = make('DRBABY', 'dark_ad', 'Dark Ad — Flavor range', '2026-11-25', { values: { creatives: [art('flavors.svg', 'Every flavor', 'Pick yours', '#7c2d12', '#fb923c')], primary_text: 'From matcha to Arabic coffee — find your flavor.', headline: 'Find your flavor', call_to_action: 'Order now', platforms: ['Facebook'] } });
  toClient(ad);
  wf.clientReject(clients.DRBABY, ad(), 'Please show the actual product packs instead of the illustration, and drop “every” — we do not carry every flavor yet.');

  // 4. Altamra — waiting for Head of Social Media
  const alt = make('ALTAMRA', 'static', 'Not Honey launch post', '2026-12-05', { values: { artwork: [art('nothoney.svg', 'Not Honey', 'Date syrup, reimagined', '#78350f', '#f59e0b')], caption: 'It looks like honey. It is not honey. It is better. 🍯', platforms: ['Instagram', 'Facebook'], publish_date: '2026-12-05' } });
  wf.submit(C, alt());

  // 5. Seven Secrets — waiting for Account Manager
  const ban = make('SEVENSECRETS', 'banner', 'Website hero — Winter Mist', '2026-12-08', { values: { artwork: [art('banner.svg', 'Winter Mist', 'New collection', '#312e81', '#a78bfa', 1920, 800)], placement: 'Website hero' } });
  wf.submit(C, ban());
  wf.review(H, ban(), 'approve');

  // 6. Pixi — draft still being prepared
  make('PIXI', 'carousel', 'Winter drop carousel', '2026-12-10', { values: { slides: [art('pixi1.svg', 'Winter drop', 'Slide 1', '#0f172a', '#334155')], caption: '', platforms: ['Instagram'] } });

  console.log('Seeded demo data.');
}

if (require.main === module) {
  if (process.argv.includes('--reset')) {
    for (const f of ['portal.db', 'portal.db-wal', 'portal.db-shm']) { try { fs.unlinkSync(path.join(DATA_DIR, f)); } catch {} }
    for (const f of fs.readdirSync(UPLOAD_DIR)) fs.unlinkSync(path.join(UPLOAD_DIR, f));
    // re-open a fresh database
    delete require.cache[require.resolve('./lib/db')];
    console.log('Database wiped. Restart the server — it seeds automatically on an empty database.');
  } else if (one('SELECT 1 FROM users LIMIT 1')) console.log('Database already has data. Use --reset to rebuild.');
  else seed();
}
module.exports = { seed, bootstrapProduction, ensureDemoOwner, DEMO };
