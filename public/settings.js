/* System Owner settings page — rendered from the server's schema, so every option is validated in one place. */
(function () {
  'use strict';
  const { el, clear, api, toast, fmtStamp } = window.BM;
  let current = 'general';

  async function render(main, ctx) {
    const data = await api('GET', '/api/settings');
    const saved = data.values;
    let draft = JSON.parse(JSON.stringify(saved));
    const dirtyKeys = () => Object.keys(draft).filter((k) => JSON.stringify(draft[k]) !== JSON.stringify(saved[k]));
    ctx.setGuard(() => dirtyKeys().length > 0);

    const EXTRA = [
      { group: 'tools', title: 'Sessions & backup' },
      { group: 'audit', title: 'Audit log' },
      { group: 'insights', title: 'Rejection insights' },
    ];
    const sections = [...data.schema, ...EXTRA];
    if (!sections.some((s) => s.group === current)) current = 'general';

    ctx.head(main, 'Settings', 'Control how the portal works. Only the System Owner can see this page — every change is recorded in the audit log.',
      el('span', { class: 'owner-badge', text: 'System Owner' }));
    const nav = el('nav', { class: 'set-nav', 'aria-label': 'Settings sections' });
    const body = el('div', { class: 'set-body' });
    const bar = el('div', { class: 'set-savebar', hidden: true });
    main.append(el('div', { class: 'set-layout' }, nav, body), bar);

    function drawNav() {
      clear(nav);
      sections.forEach((s) => {
        const changed = data.schema.find((g) => g.group === s.group) && s.fields.some((f) => dirtyKeys().includes(f.key));
        nav.appendChild(el('button', { class: s.group === current ? 'on' : '', onclick: () => { current = s.group; drawNav(); drawBody(); } },
          s.title, changed ? el('i', { class: 'dot-changed', title: 'Unsaved changes' }) : null));
      });
    }
    function drawBar() {
      const n = dirtyKeys().length;
      bar.hidden = !n;
      clear(bar).append(
        el('span', {}, el('b', { text: n }), n === 1 ? ' unsaved change' : ' unsaved changes'),
        el('div', { class: 'actions' },
          el('button', { class: 'btn ghost', text: 'Discard', onclick: () => { draft = JSON.parse(JSON.stringify(saved)); refresh(); } }),
          el('button', { class: 'btn primary', text: 'Save changes', onclick: save })));
    }
    function refresh() { drawNav(); drawBody(); drawBar(); }
    let onTouch = null; // live brand preview repaint
    function touch() { drawNav(); drawBar(); syncDepends(); if (onTouch) onTouch(); }

    async function save() {
      const patch = {};
      for (const k of dirtyKeys()) patch[k] = draft[k];
      try {
        const r = await api('PUT', '/api/settings', patch);
        Object.assign(saved, r.values); draft = JSON.parse(JSON.stringify(saved));
        await ctx.refreshMeta();
        reloadTheme();
        toast(`Saved — ${r.changed} setting${r.changed === 1 ? '' : 's'} updated`, 'ok');
        refresh();
      } catch (x) { toast(x.message, 'error'); }
    }
    function reloadTheme() {
      const l = document.querySelector('link[href^="/theme.css"]');
      if (l) l.href = '/theme.css?v=' + Date.now();
    }

    // ---------- schema sections ----------
    const dependRows = [];
    function syncDepends() {
      for (const { row, dep } of dependRows) row.classList.toggle('disabled', !draft[dep]);
    }
    function control(f) {
      const set = (v) => { draft[f.key] = v; touch(); };
      switch (f.type) {
        case 'bool': {
          const input = el('input', { type: 'checkbox', role: 'switch', checked: !!draft[f.key], 'aria-label': f.label });
          input.onchange = () => {
            const want = input.checked;
            const warn = want ? f.confirmOn : f.confirmOff;
            if (warn && want !== saved[f.key] && !confirm(warn)) { input.checked = !want; return; }
            set(want);
          };
          return el('label', { class: 'switch' }, input, el('span', { class: 'track' }));
        }
        case 'int':
          return el('div', { class: 'num-wrap' }, el('input', { type: 'number', min: f.min, max: f.max, value: draft[f.key], oninput: (e) => set(e.target.value === '' ? '' : Number(e.target.value)) }), el('span', { class: 'muted', text: `${f.min}–${f.max}` }));
        case 'textarea':
          return el('textarea', { rows: 3, dir: 'auto', value: draft[f.key], maxlength: f.max, oninput: (e) => set(e.target.value) });
        case 'color': {
          const hex = el('input', { type: 'text', value: draft[f.key], maxlength: 7, class: 'hex', 'aria-label': f.label + ' hex' });
          const pick = el('input', { type: 'color', value: draft[f.key], 'aria-label': f.label });
          pick.oninput = () => { hex.value = pick.value.toUpperCase(); set(hex.value); };
          hex.oninput = () => { if (/^#[0-9a-fA-F]{6}$/.test(hex.value)) { pick.value = hex.value; set(hex.value.toUpperCase()); } };
          return el('div', { class: 'color-wrap' }, pick, hex, el('button', { class: 'btn sm ghost', type: 'button', text: 'Default', onclick: () => { pick.value = f.default; hex.value = f.default; set(f.default); } }));
        }
        case 'choice':
          return el('select', { onchange: (e) => set(e.target.value) }, Object.entries(f.options).map(([v, l]) => el('option', { value: v, text: l, selected: draft[f.key] === v })));
        case 'multi': {
          const cur = new Set(draft[f.key]);
          return el('div', { class: 'plat-picks' }, Object.entries(f.options).map(([v, l]) => el('label', {}, el('input', { type: 'checkbox', checked: cur.has(v), onchange: (e) => { e.target.checked ? cur.add(v) : cur.delete(v); set([...cur]); } }), l)));
        }
        case 'list': {
          const wrap = el('div', { class: 'list-ed' });
          const draw = () => {
            clear(wrap);
            draft[f.key].forEach((t, i) => wrap.appendChild(el('span', { class: 'tag-opt on' }, t, el('button', { type: 'button', 'aria-label': 'Remove ' + t, text: '×', onclick: () => { draft[f.key] = draft[f.key].filter((_, j) => j !== i); touch(); draw(); } }))));
            const inp = el('input', { type: 'text', placeholder: '+ add', maxlength: 40 });
            inp.onkeydown = (e) => {
              if (e.key !== 'Enter' && e.key !== ',') return;
              e.preventDefault();
              const v = inp.value.trim();
              if (v && !draft[f.key].includes(v) && draft[f.key].length < (f.max || 20)) { draft[f.key] = [...draft[f.key], v]; touch(); draw(); wrap.querySelector('input').focus(); }
            };
            wrap.appendChild(inp);
          };
          draw();
          return wrap;
        }
        default:
          return el('input', { type: 'text', value: draft[f.key], maxlength: f.max, dir: 'auto', oninput: (e) => set(e.target.value) });
      }
    }
    function drawSchemaSection(g) {
      dependRows.length = 0;
      onTouch = null;
      const card = el('section', { class: 'panel' },
        el('div', { class: 'panel-head' }, el('h2', { text: g.title }), el('button', {
          class: 'btn sm ghost', text: 'Reset section to defaults', onclick: async () => {
            if (!confirm(`Reset every “${g.title}” setting to its default?`)) return;
            try { const r = await api('POST', '/api/settings/reset', { group: g.group }); Object.assign(saved, r.values); draft = JSON.parse(JSON.stringify(saved)); await ctx.refreshMeta(); reloadTheme(); toast('Section reset', 'ok'); refresh(); }
            catch (x) { toast(x.message, 'error'); }
          },
        })));
      const list = el('div', { class: 'set-list' });
      for (const f of g.fields) {
        const row = el('div', { class: 'set-row ftype-' + f.type + (f.depends ? ' sub' : '') },
          el('div', { class: 'set-label' }, el('label', { text: f.label }), f.help ? el('p', { class: 'hint', text: f.help }) : null),
          el('div', { class: 'set-ctl' }, control(f)));
        if (f.depends) dependRows.push({ row, dep: f.depends });
        list.appendChild(row);
      }
      card.appendChild(list);
      if (g.group === 'general') card.appendChild(brandPreview());
      body.appendChild(card);
      syncDepends();
    }
    function brandPreview() {
      const box = el('div', { class: 'brand-preview' });
      const paint = () => {
        clear(box).append(
          el('div', { class: 'bp-bar', style: { background: draft.color_primary, boxShadow: `inset 0 -3px 0 ${draft.color_accent}` } }, el('span', { style: { color: draft.color_highlight }, text: 'CLIENT APPROVAL' })),
          el('div', { class: 'bp-body' },
            el('div', { style: { color: draft.color_accent, fontSize: '11px', letterSpacing: '.14em', fontWeight: 600 }, text: '■ CONTENT APPROVAL' }),
            el('div', { style: { fontSize: '20px', fontWeight: 600, color: draft.color_primary } }, 'Welcome, ', el('span', { style: { color: draft.color_accent }, text: 'Dr. Baby' })),
            el('p', { class: 'muted', dir: 'auto', style: { margin: '2px 0 10px' }, text: draft.portal_welcome }),
            el('span', { class: 'bp-btn', style: { background: `linear-gradient(135deg, ${draft.color_highlight}, ${draft.color_accent})`, color: draft.color_primary }, text: 'Approve' })));
      };
      paint();
      onTouch = paint;
      return el('div', { class: 'panel-body', style: { borderTop: '1px solid var(--line)' } }, el('div', { class: 'field-label', style: { marginBottom: '8px' }, text: 'Client portal preview' }), box);
    }

    // ---------- tools ----------
    function drawTools() {
      const s = data.stats;
      const tile = (n, l) => el('div', { class: 'stat' }, el('div', { class: 'n', text: n }), el('div', { class: 'l', text: l }));
      body.append(
        el('div', { class: 'cards' }, tile(s.staffSessions, 'Team sessions open'), tile(s.clientSessions, 'Client sessions open'), tile(s.users, 'Active team members'), tile(s.clients, 'Clients'), tile(s.tasks, 'Tasks'), tile((s.files / 1048576).toFixed(1) + ' MB', 'Uploaded files')),
        el('section', { class: 'panel' }, el('div', { class: 'panel-head' }, el('h2', { text: 'Sessions' })),
          el('div', { class: 'panel-body tool-rows' },
            toolRow('Sign out every client', 'Use after a shared password leaked or a contract ended. Clients sign in again with their password.', 'Sign out clients', async () => {
              if (!confirm('Sign out every client from the portal now?')) return;
              await api('POST', '/api/settings/sign-out-all', { kind: 'client' }); toast('All clients signed out', 'ok'); ctx.go('#/settings/system'); location.reload();
            }),
            toolRow('Sign out the whole team', 'Everyone except you is signed out immediately.', 'Sign out team', async () => {
              if (!confirm('Sign out every team member except you?')) return;
              await api('POST', '/api/settings/sign-out-all', { kind: 'staff' }); toast('Team signed out', 'ok'); location.reload();
            }))),
        el('section', { class: 'panel' }, el('div', { class: 'panel-head' }, el('h2', { text: 'Backup' })),
          el('div', { class: 'panel-body tool-rows' },
            el('div', { class: 'tool-row' }, el('div', {}, el('b', { text: 'Download database backup' }), el('p', { class: 'hint', text: 'A complete, consistent snapshot of tasks, versions, decisions, users and settings (.db). Uploaded artwork files are not included — back up the uploads folder on the server.' })),
              el('a', { class: 'btn', href: '/api/settings/backup', download: '', text: '⬇ Download .db' })))));
    }
    const toolRow = (title, help, label, fn) => el('div', { class: 'tool-row' }, el('div', {}, el('b', { text: title }), el('p', { class: 'hint', text: help })), el('button', { class: 'btn danger', text: label, onclick: fn }));

    // ---------- audit ----------
    async function drawAudit() {
      const st = { q: '', actor: '', from: '', to: '' };
      const q = el('input', { type: 'search', placeholder: 'Search actor, action, task ID or feedback…' });
      const actor = el('select', {}, [['', 'Everyone'], ['staff', 'Team'], ['client', 'Clients'], ['settings', 'Settings & system']].map(([v, l]) => el('option', { value: v, text: l })));
      const from = el('input', { type: 'date', 'aria-label': 'From' }), to = el('input', { type: 'date', 'aria-label': 'To' });
      const csv = el('a', { class: 'btn', text: '⬇ Export CSV', download: '' });
      const host = el('div', { class: 'table-wrap' });
      const params = () => new URLSearchParams(Object.entries(st).filter(([, v]) => v));
      const load = async () => {
        csv.href = '/api/settings/audit?format=csv&' + params();
        const r = await api('GET', '/api/settings/audit?' + params());
        clear(host).appendChild(r.rows.length ? el('table', { class: 'data audit-table' },
          el('thead', {}, el('tr', {}, ['When', 'Who', 'What', 'Task', 'Details'].map((h) => el('th', { text: h })))),
          el('tbody', {}, r.rows.map((a) => el('tr', {},
            el('td', { class: 'mono', title: a.created_at, text: fmtStamp(a.created_at) }),
            el('td', { text: a.actor_name || 'System' }),
            el('td', {}, el('span', { class: 'chip', text: a.action.replace(/_/g, ' ') }), a.to_status && a.from_status !== a.to_status ? el('div', { class: 'muted', style: { fontSize: '12px', marginTop: '3px' }, text: `${a.from_status || '—'} → ${a.to_status}` }) : null),
            el('td', {}, a.code ? el('a', { href: '#/tasks/' + a.task_id, text: a.code }) : el('span', { class: 'muted', text: '—' })),
            el('td', { dir: 'auto', class: 'audit-fb', text: a.feedback || '' }))))) : el('div', { class: 'empty', text: 'No matching entries.' }));
      };
      const deb = (fn) => { let t; return () => { clearTimeout(t); t = setTimeout(fn, 250); }; };
      q.oninput = deb(() => { st.q = q.value; load(); });
      actor.onchange = () => { st.actor = actor.value; load(); };
      from.onchange = () => { st.from = from.value; load(); };
      to.onchange = () => { st.to = to.value; load(); };
      body.append(el('section', { class: 'panel' }, el('div', { class: 'panel-head' }, el('h2', { text: 'Audit log' }), csv),
        el('div', { class: 'panel-body' }, el('div', { class: 'filters' }, q, actor, from, to), host)));
      await load();
    }

    // ---------- insights ----------
    async function drawInsights() {
      const r = await api('GET', '/api/settings/insights');
      const bars = (obj) => {
        const max = Math.max(1, ...Object.values(obj));
        const entries = Object.entries(obj).sort((a, b) => b[1] - a[1]);
        return entries.length ? el('div', { class: 'hbars' }, entries.map(([k, v]) => el('div', { class: 'hbar' }, el('span', { class: 'hb-l', text: k }), el('span', { class: 'hb-t' }, el('i', { style: { width: (v / max) * 100 + '%' } })), el('b', { text: v })))) : el('p', { class: 'muted', text: 'No rejections yet.' });
      };
      body.append(el('section', { class: 'panel' },
        el('div', { class: 'panel-head' }, el('h2', { text: 'Where work gets sent back' }), el('span', { class: 'muted', text: `Last 90 days · ${r.total} rejection${r.total === 1 ? '' : 's'}` })),
        el('div', { class: 'panel-body insight-grid' },
          el('div', {}, el('div', { class: 'field-label', text: 'By stage' }), bars(r.byStage)),
          el('div', {}, el('div', { class: 'field-label', text: 'By reason tag' }), bars(r.byTag),
            !saved.feature_reject_tags ? el('p', { class: 'hint', text: 'Turn on “Rejection reason tags” in Extra features to classify new rejections.' }) : null))));
    }

    function drawBody() {
      clear(body);
      const g = data.schema.find((x) => x.group === current);
      if (g) return drawSchemaSection(g);
      if (current === 'tools') return drawTools();
      if (current === 'audit') return drawAudit().catch((x) => toast(x.message, 'error'));
      if (current === 'insights') return drawInsights().catch((x) => toast(x.message, 'error'));
    }
    refresh();
  }

  window.BMSettings = { render };
})();
