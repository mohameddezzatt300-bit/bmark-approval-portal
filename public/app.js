/* B-Mark internal dashboard */
(function () {
  'use strict';
  const { el, clear, api, fmtDate, fmtAgo, fmtStamp, toast, modal, askNote, badge, renderItem } = window.BM;
  const root = document.getElementById('root');
  const S = { me: null, meta: null, unread: 0, users: [], clients: [], types: [] };
  let leaveGuard = null; // () => true while there are unsaved edits
  let currentHash = location.hash, suppress = false;

  const ACTION = {
    created: 'created the task', created_from_revision: 'created this revision task', submitted: 'submitted for review', resubmitted: 'resubmitted a new version',
    hsm_approved: 'approved (Head of Social Media)', hsm_rejected: 'returned to creator (Head of Social Media)',
    am_approved: 'approved (Account Manager)', am_rejected: 'returned to creator (Account Manager)', published_to_client: 'published to the client portal',
    client_approved: 'approved', client_approved_plan: 'approved the whole plan', client_rejected: 'requested changes',
    client_item_approved: 'approved an item', client_item_rejected: 'marked an item “changes needed”', client_requested_changes: 'sent item feedback',
    client_commented: 'left a general comment', designer_assigned: 'set the designer', artwork_ready: 'marked the artwork ready', client_comment_edited: 'edited their general comment', split_revision: 'split rejected items into a revision task',
  };
  const pipClass = (a) => a.actor_type === 'client' ? (/rejected|requested/.test(a.action) ? 'reject' : 'client') : /rejected/.test(a.action) ? 'reject' : /approved|published/.test(a.action) ? 'approve' : /submitted/.test(a.action) ? 'submit' : '';

  // ---------------- boot / routing ----------------
  async function boot() {
    try {
      const r = await api('GET', '/api/auth/me');
      S.me = r.user; S.meta = r.meta; S.unread = r.unread;
      if (S.me.mustChangePw) return forcePasswordChange();
      await refreshLookups();
      window.addEventListener('hashchange', route);
      route();
    } catch (e) {
      if (e.status === 401) loginView(); else fatal(e);
    }
  }
  async function refreshLookups() {
    const [u, c, t] = await Promise.all([api('GET', '/api/users'), api('GET', '/api/clients'), api('GET', '/api/task-types')]);
    S.users = u.users; S.clients = c.clients; S.types = t.types;
  }
  async function refreshUnread() {
    try { const r = await api('GET', '/api/auth/me'); S.unread = r.unread; const n = document.querySelector('[data-unread]'); if (n) { n.textContent = S.unread; n.hidden = !S.unread; } } catch { /* ignore */ }
  }
  const go = (h) => { location.hash = h; };
  const isOwner = () => S.me.role === 'owner';
  const isAdmin = () => ['admin', 'owner'].includes(S.me.role);
  const canCreate = () => ['admin', 'owner', 'creator'].includes(S.me.role);
  const canManageClients = () => ['admin', 'owner', 'account_manager'].includes(S.me.role);
  const cfg = (k) => (S.meta.settings || {})[k];
  async function refreshMeta() { const r = await api('GET', '/api/auth/me'); S.me = r.user; S.meta = r.meta; S.unread = r.unread; }

  async function route() {
    if (suppress) { suppress = false; return; }
    if (leaveGuard && leaveGuard() && !confirm('You have unsaved changes. Leave anyway?')) { suppress = true; location.hash = currentHash; return; }
    leaveGuard = null;
    currentHash = location.hash;
    const h = location.hash.replace(/^#\/?/, '') || 'overview';
    const [sec, id] = h.split('/');
    const sub = h.split('/')[2];
    const main = shell(sec === 'settings' ? id : sec);
    main.appendChild(el('div', { class: 'empty', text: 'Loading…' }));
    try {
      if (sec === 'overview') await overview(main);
      else if (sec === 'clients' && id) await clientDetail(main, id);
      else if (sec === 'clients') await clientsList(main);
      else if (sec === 'tasks' && id) await taskDetail(main, id);
      else if (sec === 'tasks') await tasksList(main);
      else if (sec === 'notifications') await notifications(main);
      else if (sec === 'settings' && id === 'types' && isAdmin()) await typeBuilder(main, sub);
      else if (sec === 'settings' && id === 'users' && isAdmin()) await usersPage(main);
      else if (sec === 'settings' && id === 'system' && isOwner()) await window.BMSettings.render(main, { head, field, setGuard: (g) => { leaveGuard = g; }, refreshMeta, go });
      else go('#/overview');
    } catch (e) {
      if (e.status === 401) return loginView();
      clear(main).appendChild(el('div', { class: 'empty' }, el('p', { text: e.message }), el('a', { href: '#/overview', text: 'Back to overview' })));
    }
    window.scrollTo(0, 0);
  }

  function shell(active) {
    const link = (href, key, label, extra) => el('a', { href, class: active === key ? 'on' : '' }, label, extra);
    const shellEl = el('div', { class: 'shell' });
    const main = el('main', { class: 'main', id: 'main' });
    const side = el('aside', { class: 'side' },
      el('div', { class: 'brand' }, el('img', { src: '/brand/logo-white.png', alt: 'B-Mark Digital' }), el('span', { text: 'Approval workspace' })),
      el('nav', { class: 'nav', 'aria-label': 'Main' },
        link('#/overview', 'overview', 'Overview'),
        link('#/clients', 'clients', 'Clients'),
        link('#/tasks', 'tasks', 'Tasks'),
        link('#/notifications', 'notifications', 'Notifications', el('span', { class: 'count', 'data-unread': '', hidden: !S.unread, text: S.unread })),
        isAdmin() ? [el('div', { class: 'nav-sec', text: 'Admin' }), link('#/settings/types', 'types', 'Task type builder'), link('#/settings/users', 'users', 'Team & roles'), isOwner() ? link('#/settings/system', 'system', 'Settings', el('span', { class: 'owner-pill', text: 'Owner' })) : null] : null),
      el('div', { class: 'side-foot' },
        el('div', { class: 'who', text: S.me.name }), el('div', { class: 'role', text: S.me.roleLabel }),
        el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          cfg('staff_password_required') ? el('button', { text: 'Change password', onclick: changePassword }) : null,
          el('button', { text: 'Sign out', onclick: async () => { await api('POST', '/api/auth/logout'); location.hash = ''; loginView(); } }))));
    side.addEventListener('click', (e) => { if (e.target.closest('a')) shellEl.classList.remove('open'); });
    const menu = el('button', { class: 'btn sm menu-btn', text: '☰ Menu', onclick: () => shellEl.classList.toggle('open') });
    shellEl.append(side, el('div', {}, el('div', { style: { padding: '12px 16px 0' }, class: 'menu-wrap' }, menu), main));
    clear(root).appendChild(shellEl);
    return main;
  }
  // First sign-in with a temporary password: nothing else is reachable until it is replaced (also enforced by the server).
  function forcePasswordChange() {
    const cur = el('input', { type: 'password', autocomplete: 'current-password' });
    const nx = el('input', { type: 'password', autocomplete: 'new-password' });
    const nx2 = el('input', { type: 'password', autocomplete: 'new-password' });
    const err = el('p', { class: 'field-error', hidden: true });
    const btn = el('button', { class: 'btn primary lg', type: 'submit', style: { width: '100%' }, text: 'Save my password' });
    const form = el('form', { onsubmit: async (e) => {
      e.preventDefault(); err.hidden = true;
      if (nx.value !== nx2.value) { err.textContent = 'The new passwords do not match.'; err.hidden = false; return; }
      btn.disabled = true;
      try { await api('POST', '/api/auth/password', { current: cur.value, next: nx.value }); toast('Password saved — welcome!', 'ok'); boot(); }
      catch (x) { err.textContent = x.message; err.hidden = false; btn.disabled = false; }
    } }, el('h1', { text: `Welcome, ${S.me.name.split(' ')[0]}` }),
      el('p', { class: 'muted', style: { margin: '0 0 22px' }, text: 'You signed in with a temporary password. Choose your own to continue.' }),
      field('Temporary password', cur, true), field('New password', nx, true, 'At least 10 characters.'), field('Repeat new password', nx2, true), err, btn,
      el('button', { class: 'btn ghost', type: 'button', style: { width: '100%', marginTop: '8px' }, text: 'Sign out', onclick: async () => { await api('POST', '/api/auth/logout'); loginView(); } }));
    clear(root).appendChild(el('div', { class: 'login' },
      el('div', { class: 'login-art' }, el('div', { class: 'brand' }, el('img', { src: '/brand/logo-white.png', alt: 'B-Mark Digital' }), el('span', { text: 'Approval workspace' })),
        el('h2', {}, 'One last step ', el('em', { text: 'before you start.' })), el('div', { class: 'flow' }, el('span', { text: S.me.roleLabel }))),
      el('div', { class: 'login-form' }, form)));
    cur.focus();
  }
  function changePassword() {
    const cur = el('input', { type: 'password', autocomplete: 'current-password' });
    const nx = el('input', { type: 'password', autocomplete: 'new-password' });
    const nx2 = el('input', { type: 'password', autocomplete: 'new-password' });
    modal({
      title: 'Change password',
      body: [field('Current password', cur, true), field('New password', nx, true, 'At least 10 characters. Other devices will be signed out.'), field('Repeat new password', nx2, true)],
      actions: (close) => [el('button', { class: 'btn ghost', text: 'Cancel', onclick: close }), el('button', {
        class: 'btn primary', text: 'Update password', onclick: async () => {
          if (nx.value !== nx2.value) return toast('The new passwords do not match.', 'error');
          try { await api('POST', '/api/auth/password', { current: cur.value, next: nx.value }); close(); toast('Password updated', 'ok'); }
          catch (x) { toast(x.message, 'error'); }
        },
      })],
    });
  }
  function head(main, title, sub, right) {
    clear(main);
    main.appendChild(el('div', { class: 'page-head' }, el('div', {}, title instanceof Node ? title : el('h1', { text: title }), sub ? el('p', { text: sub }) : null), right ? el('div', { class: 'actions' }, right) : null));
  }
  function fatal(e) { clear(root).appendChild(el('div', { class: 'empty', text: 'Could not load: ' + e.message })); }

  // ---------------- login ----------------
  async function loginView() {
    window.removeEventListener('hashchange', route);
    let needPw = true;
    try { needPw = (await api('GET', '/api/auth/config')).passwordRequired; } catch {}
    const email = el('input', { type: 'email', autocomplete: 'username', required: true });
    const pw = el('input', { type: 'password', autocomplete: 'current-password', required: true });
    const err = el('p', { class: 'field-error', hidden: true });
    const btn = el('button', { class: 'btn primary lg', type: 'submit', style: { width: '100%' }, text: 'Sign in' });
    const form = el('form', {
      onsubmit: async (e) => {
        e.preventDefault(); btn.disabled = true; err.hidden = true;
        try { await api('POST', '/api/auth/login', { email: email.value, password: needPw ? pw.value : '' }); await boot(); }
        catch (x) { err.textContent = x.message; err.hidden = false; btn.disabled = false; }
      },
    }, el('h1', { text: 'Team sign in' }), el('p', { class: 'muted', style: { margin: '0 0 22px' }, text: 'B-Mark Approval Workspace' }),
      el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Work email' }), email),
      needPw ? el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Password' }), pw) : null, err, btn);
    clear(root).appendChild(el('div', { class: 'login' },
      el('div', { class: 'login-art' },
        el('div', { class: 'brand' }, el('img', { src: '/brand/logo-white.png', alt: 'B-Mark Digital' }), el('span', { text: 'Approval workspace' })),
        el('h2', {}, 'Build the workflow ', el('em', { text: 'around the work.' })),
        el('div', { class: 'flow' }, ['Creator', 'Head of Social', 'Account Manager', 'Client'].map((s) => el('span', { text: s })))),
      el('div', { class: 'login-form' }, form)));
    email.focus();
  }

  // ---------------- overview ----------------
  async function overview(main) {
    const d = await api('GET', '/api/overview');
    const hr = new Date().getHours();
    const greet = hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
    head(main, el('h1', {}, greet + ', ', el('em', { text: S.me.name.split(' ')[0] })), 'Here is what needs attention across the approval pipeline.',
      canCreate() ? el('button', { class: 'btn primary', text: '+ New task', onclick: () => newTaskModal() }) : null);
    const c = d.cards;
    main.appendChild(el('div', { class: 'cards' },
      stat(c.activeClients, 'Active clients', 'accent'), stat(c.pendingInternal, 'Pending internal review', 'hero'), stat(c.pendingClient, 'Waiting on clients'),
      stat(c.changesRequested, 'Changes requested'), stat(c.clientFeedback, 'Client responses · 7 days')));
    const queueTitle = { head_social: 'Waiting for your review', account_manager: 'Waiting for your approval', creator: 'Your drafts & returned work', designer: 'Your artwork to do', admin: 'In internal review', owner: 'In internal review' }[S.me.role];
    if (d.atRisk && d.atRisk.length) {
      main.appendChild(el('section', { class: 'panel risk-panel' },
        el('div', { class: 'panel-head' }, el('h2', {}, '⚠ At risk ', el('span', { class: 'muted', style: { fontWeight: 400, fontSize: '13px' }, text: `— dated within ${d.riskDays} days and not approved yet` }))),
        el('div', { class: 'risk-list' }, d.atRisk.map((t) => el('a', { class: 'risk-item' + (t.overdue ? ' overdue' : ''), href: '#/tasks/' + t.id },
          el('span', { class: 'risk-date', text: t.overdue ? 'Overdue · ' + fmtDate(t.due_date) : fmtDate(t.due_date) }),
          el('b', { text: t.title }), el('span', { class: 'muted', text: t.client_name + ' · ' + t.code }), badge(t.status, t.statusLabel))))));
    }
    main.appendChild(el('div', { class: 'grid-2' },
      el('section', { class: 'panel' }, el('div', { class: 'panel-head' }, el('h2', { text: queueTitle }), el('a', { href: '#/tasks', text: 'All tasks →' })),
        d.myQueue.length ? taskTable(d.myQueue, ['code', 'client', 'title', 'status']) : el('div', { class: 'empty', text: 'Nothing waiting on you. 🎉' })),
      el('section', { class: 'panel' }, el('div', { class: 'panel-head' }, el('h2', { text: 'Recent task activity' })), activityFeed(d.activity, true))));
  }
  const stat = (n, l, kind) => el('div', { class: 'stat' + (kind ? ' ' + kind : '') }, el('div', { class: 'n', text: String(n).padStart(2, '0') }), el('div', { class: 'l', text: l }));

  function activityFeed(rows, withTask) {
    if (!rows.length) return el('div', { class: 'empty', text: 'No activity yet.' });
    return el('ul', { class: 'feed' }, rows.map((a) => el('li', {},
      el('span', { class: 'pip ' + pipClass(a) }),
      el('div', {},
        el('div', { class: 't' }, el('b', { text: a.actor_name || 'System' }), ' ', ACTION[a.action] || a.action,
          withTask ? [' · ', el('a', { href: '#/tasks/' + a.task_id, text: a.code })] : null),
        el('div', { class: 's' }, fmtAgo(a.created_at), a.version_no ? ` · v${a.version_no}` : '', a.to_status && a.from_status !== a.to_status ? ` · → ${S.meta.statuses[a.to_status]}` : ''),
        a.feedback ? el('div', { class: 'fb', dir: 'auto', text: a.feedback }) : null))));
  }

  function taskTable(tasks, cols) {
    cols = cols || ['code', 'client', 'title', 'date', 'owner', 'status'];
    const H = { code: 'Task ID', client: 'Client', title: 'Task / plan', date: 'Date', owner: 'Owner', status: 'Status', updated: 'Updated' };
    const cell = (t, k) => ({
      code: el('td', { class: 'mono', text: t.code }),
      client: el('td', { text: t.client_name }),
      title: el('td', {}, el('div', { style: { fontWeight: 600 }, text: t.title }), el('div', { class: 'muted', style: { fontSize: '12px' }, text: t.type_name + (t.current_version ? ` · v${t.current_version}` : '') })),
      date: el('td', { text: fmtDate(t.due_date) }),
      owner: el('td', { text: t.owner_name }),
      status: el('td', {}, badge(t.status, t.statusLabel)),
      updated: el('td', { class: 'muted', text: fmtAgo(t.updated_at) }),
    })[k];
    return el('div', { class: 'table-wrap', style: { border: 0, borderRadius: 0 } }, el('table', { class: 'data' },
      el('thead', {}, el('tr', {}, cols.map((k) => el('th', { text: H[k] })))),
      el('tbody', {}, tasks.map((t) => el('tr', { class: 'clickable', tabindex: 0, onclick: () => go('#/tasks/' + t.id), onkeydown: (e) => { if (e.key === 'Enter') go('#/tasks/' + t.id); } }, cols.map((k) => cell(t, k)))))));
  }

  // ---------------- clients ----------------
  async function clientsList(main) {
    await refreshLookups();
    head(main, 'Clients', 'Client profiles, portal access and assigned work.', canManageClients() ? el('button', { class: 'btn primary', text: '+ Add client', onclick: addClientModal }) : null);
    const rows = S.clients;
    main.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
      el('thead', {}, el('tr', {}, ['Client', 'Identifier', 'Portal access', 'Account manager', 'In review', 'With client', 'Status'].map((h) => el('th', { text: h })))),
      el('tbody', {}, rows.map((c) => el('tr', { class: 'clickable', tabindex: 0, onclick: () => go('#/clients/' + c.id), onkeydown: (e) => { if (e.key === 'Enter') go('#/clients/' + c.id); } },
        el('td', { style: { fontWeight: 600 }, text: c.name }), el('td', { class: 'mono', text: c.code }),
        el('td', { text: !cfg('client_password_required') ? 'Private link (no password)' : c.has_password ? 'Private link + password' : 'Link only — set a password' }),
        el('td', { text: c.account_manager || '—' }), el('td', { text: c.counts.pending_internal }), el('td', { text: c.counts.pending_client }),
        el('td', {}, badge(c.active ? 'approved' : 'draft', c.active ? 'Active' : 'Inactive'))))))));
  }

  function amSelect(value) {
    return el('select', {}, el('option', { value: '', text: '— none —' }),
      S.users.filter((u) => u.role === 'account_manager' && u.active).map((u) => el('option', { value: u.id, text: u.name, selected: Number(value) === u.id })));
  }

  function showSecret(title, url, password) {
    modal({
      title,
      body: [
        url ? [el('label', { class: 'field-label', text: 'Private portal link' }), copyField(url)] : null,
        password ? [el('label', { class: 'field-label', style: { marginTop: '12px' }, text: 'Portal password' }), el('div', { class: 'pw-box', text: password }),
          el('p', { class: 'hint', text: 'Shown once. Share it with the client separately from the link (e.g. link by email, password by WhatsApp).' })] : null],
      actions: (close) => [el('button', { class: 'btn primary', text: 'Done', onclick: close })],
    });
  }
  function copyField(value) {
    const inp = el('input', { type: 'text', value, readonly: true });
    return el('div', { class: 'secret' }, inp, el('button', { class: 'btn sm', type: 'button', text: 'Copy', onclick: async () => { try { await navigator.clipboard.writeText(value); toast('Copied', 'ok'); } catch { inp.select(); } } }));
  }

  function addClientModal() {
    const name = el('input', { type: 'text' }), code = el('input', { type: 'text', placeholder: 'e.g. DRBABY' }), am = amSelect(''), notes = el('textarea', { rows: 3 });
    modal({
      title: 'Add client',
      body: [field('Client name', name, true), field('Internal identifier', code, false, 'Leave blank to generate from the name.'), field('Account manager', am, false, 'Only this account manager can give the second internal approval. Leave empty to allow any.'), field('Internal notes', notes, false, 'Never shown to the client.')],
      actions: (close) => [el('button', { class: 'btn ghost', text: 'Cancel', onclick: close }), el('button', {
        class: 'btn primary', text: 'Create client', onclick: async (e) => {
          e.target.disabled = true;
          try {
            const r = await api('POST', '/api/clients', { name: name.value, code: code.value, account_manager_id: am.value || null, internal_notes: notes.value });
            close(); await refreshLookups(); go('#/clients/' + r.client.id);
            showSecret('Client portal ready', r.client.portal_url, cfg('client_password_required') ? r.password : null);
          } catch (x) { toast(x.message, 'error'); e.target.disabled = false; }
        },
      })],
    });
  }
  function field(label, input, required, hint) {
    return el('div', { class: 'field' }, el('label', { class: 'field-label' }, label, required ? el('span', { class: 'req', text: '*' }) : null), input, hint ? el('p', { class: 'hint', text: hint }) : null);
  }

  async function clientDetail(main, id) {
    const d = await api('GET', '/api/clients/' + id);
    const c = d.client;
    clear(main);
    main.appendChild(el('a', { class: 'crumb', href: '#/clients', text: '← Clients' }));
    head2(main, c.name, `${c.code} · ${c.active ? 'Portal active' : 'Portal disabled'}`,
      canCreate() ? el('button', { class: 'btn primary', text: '+ New task', onclick: () => newTaskModal(c.id) }) : null);
    const editable = canManageClients();
    const nm = el('input', { type: 'text', value: c.name, disabled: !editable });
    const am = amSelect(c.account_manager_id); am.disabled = !editable;
    const notes = el('textarea', { rows: 4, value: c.internal_notes, disabled: !editable });
    const active = el('input', { type: 'checkbox', checked: c.active, disabled: !editable });
    main.appendChild(el('div', { class: 'grid-2' },
      el('section', { class: 'panel' }, el('div', { class: 'panel-head' }, el('h2', { text: 'Tasks & plans' }), el('span', { class: 'muted', text: d.tasks.length + ' total' })),
        d.tasks.length ? taskTable(d.tasks, ['code', 'title', 'date', 'owner', 'status']) : el('div', { class: 'empty', text: 'No tasks for this client yet.' })),
      el('div', { class: 'stack' },
        el('section', { class: 'panel' }, el('div', { class: 'panel-head' }, el('h2', { text: 'Portal access' }), badge(c.active ? 'approved' : 'draft', c.active ? 'Active' : 'Inactive')),
          el('div', { class: 'panel-body' },
            el('label', { class: 'field-label', text: 'Private permanent link' }), copyField(c.portal_url),
            el('p', { class: 'hint', text: !cfg('client_password_required') ? 'Passwords are off (Settings): this link alone opens the client’s review space — share it only with the client.' : c.has_password ? `Password set ${fmtAgo(c.password_set_at)}. The client needs both the link and the password.` : 'No password set.' }),
            editable ? el('div', { class: 'actions', style: { marginTop: '12px' } },
              el('button', { class: 'btn sm', text: 'Open portal ↗', onclick: () => window.open(c.portal_url, '_blank', 'noopener') }),
              cfg('client_password_required') && el('button', {
                class: 'btn sm', text: 'Reset password', onclick: async () => {
                  if (!confirm(`Generate a new password for ${c.name}? Their current sessions will be signed out.`)) return;
                  const r = await api('POST', `/api/clients/${c.id}/password`, {}); showSecret('New portal password', null, r.password);
                },
              }),
              isAdmin() ? el('button', {
                class: 'btn sm danger', text: 'Replace link', onclick: async () => {
                  if (!confirm('Replace the private link? The old link stops working immediately.')) return;
                  const r = await api('POST', `/api/clients/${c.id}/rotate-link`); showSecret('New private link', r.portal_url, null); route();
                },
              }) : null) : null)),
        cfg('feature_caption_rules') ? captionRulesPanel(c, editable) : null,
        el('section', { class: 'panel' }, el('div', { class: 'panel-head' }, el('h2', { text: 'Profile' })),
          el('div', { class: 'panel-body' }, field('Client name', nm), field('Account manager', am), field('Internal notes', notes, false, 'Internal only — never shown in the client portal.'),
            el('label', { class: 'check' }, active, 'Portal access active'),
            editable ? el('div', { style: { marginTop: '14px' } }, el('button', {
              class: 'btn primary', text: 'Save profile', onclick: async () => {
                try { await api('PUT', '/api/clients/' + c.id, { name: nm.value, account_manager_id: am.value || null, internal_notes: notes.value, active: active.checked }); toast('Saved', 'ok'); await refreshLookups(); route(); }
                catch (x) { toast(x.message, 'error'); }
              },
            })) : null)))));
  }
  function captionRulesPanel(c, editable) {
    const r = c.caption_rules || { banned: [], max_chars: null, notes: '' };
    const banned = el('textarea', { rows: 3, dir: 'auto', value: (r.banned || []).join(', '), disabled: !editable, placeholder: 'e.g. cash on delivery, السعر, free shipping' });
    const max = el('input', { type: 'number', min: 20, max: 10000, value: r.max_chars || '', disabled: !editable, placeholder: `Default ${cfg('caption_max_chars')}` });
    const notes = el('textarea', { rows: 2, dir: 'auto', value: r.notes || '', disabled: !editable, placeholder: 'Brand do/don’ts the team should know (shown to creators)' });
    return el('section', { class: 'panel' }, el('div', { class: 'panel-head' }, el('h2', { text: 'Caption rules' }), el('span', { class: 'chip', text: 'Caption checker' })),
      el('div', { class: 'panel-body' },
        field('Banned words / phrases', banned, false, 'Comma separated. Submission is blocked if a caption contains any of them (case-insensitive, Arabic supported).'),
        field('Max caption length', max), field('Brand notes', notes),
        editable ? el('button', { class: 'btn primary', text: 'Save rules', onclick: async () => {
          try { await api('PUT', '/api/clients/' + c.id, { caption_rules: { banned: banned.value, max_chars: max.value || null, notes: notes.value } }); toast('Caption rules saved', 'ok'); }
          catch (x) { toast(x.message, 'error'); }
        } }) : null));
  }
  function head2(main, title, sub, right) {
    main.appendChild(el('div', { class: 'page-head' }, el('div', {}, el('h1', { text: title }), sub ? el('p', { text: sub }) : null), right ? el('div', { class: 'actions' }, right) : null));
  }

  // ---------------- tasks list ----------------
  const filterState = {};
  async function tasksList(main) {
    head(main, 'Tasks', 'Plans, posts, ads and every other approval item.', canCreate() ? el('button', { class: 'btn primary', text: '+ New task', onclick: () => newTaskModal() }) : null);
    const sel = (key, label, opts) => {
      const s = el('select', { 'aria-label': label, onchange: () => { filterState[key] = s.value; load(); } }, el('option', { value: '', text: label }), opts.map(([v, l]) => el('option', { value: v, text: l, selected: String(filterState[key] || '') === String(v) })));
      return s;
    };
    const q = el('input', { type: 'search', placeholder: 'Search title or ID…', value: filterState.q || '', oninput: debounce(() => { filterState.q = q.value; load(); }, 250) });
    const dt = (key, label) => { const i = el('input', { type: 'date', 'aria-label': label, title: label, value: filterState[key] || '', onchange: () => { filterState[key] = i.value; load(); } }); return i; };
    main.appendChild(el('div', { class: 'filters' }, q,
      sel('client', 'All clients', S.clients.map((c) => [c.id, c.name])),
      sel('type', 'All types', S.types.map((t) => [t.id, t.name])),
      sel('status', 'All statuses', Object.entries(S.meta.statuses)),
      sel('owner', 'All owners', S.users.filter((u) => u.role !== 'designer').map((u) => [u.id, u.name])),
      sel('designer', 'All designers', S.users.filter((u) => u.role === 'designer').map((u) => [u.id, u.name])),
      dt('from', 'From date'), dt('to', 'To date')));
    const host = el('div', { class: 'table-wrap' });
    main.appendChild(host);
    async function load() {
      const p = new URLSearchParams(Object.entries(filterState).filter(([, v]) => v));
      const r = await api('GET', '/api/tasks?' + p);
      clear(host).appendChild(r.tasks.length ? taskTable(r.tasks, ['code', 'client', 'title', 'date', 'owner', 'status', 'updated']) : el('div', { class: 'empty', text: 'No tasks match these filters.' }));
    }
    await load();
  }
  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

  function newTaskModal(clientId) {
    if (!canCreate()) return toast('Only content creators and admins create tasks.', 'error');
    const client = el('select', {}, el('option', { value: '', text: 'Choose client…' }), S.clients.filter((c) => c.active).map((c) => el('option', { value: c.id, text: c.name, selected: Number(clientId) === c.id })));
    const type = el('select', {}, el('option', { value: '', text: 'Choose type…' }), S.types.filter((t) => t.active).map((t) => el('option', { value: t.id, text: t.name + (t.kind === 'plan' ? ' (plan)' : '') })));
    const title = el('input', { type: 'text', placeholder: 'e.g. January Content Plan' });
    const date = el('input', { type: 'date' });
    const desc = el('p', { class: 'hint' });
    type.onchange = () => { const t = S.types.find((x) => String(x.id) === type.value); desc.textContent = t ? t.description : ''; };
    modal({
      title: 'New task',
      body: [field('Client', client, true), el('div', { class: 'field' }, el('label', { class: 'field-label' }, 'Task type', el('span', { class: 'req', text: '*' })), type, desc), field('Title', title, true), field('Date', date, false, 'Plan month start, publish date or deadline.')],
      actions: (close) => [el('button', { class: 'btn ghost', text: 'Cancel', onclick: close }), el('button', {
        class: 'btn primary', text: 'Create draft', onclick: async (e) => {
          e.target.disabled = true;
          try { const r = await api('POST', '/api/tasks', { client_id: client.value, type_id: type.value, title: title.value, due_date: date.value || null }); close(); go('#/tasks/' + r.id); }
          catch (x) { toast(x.message, 'error'); e.target.disabled = false; }
        },
      })],
    });
  }

  // ---------------- client-side view model (live preview mirror of lib/workflow.buildView) ----------------
  function assetView(a) {
    const v = { kind: a.kind, media: a.media, name: a.name, date: a.date || null };
    if (a.kind === 'file') v.src = '/api/files/' + a.fileId;
    else if (a.kind === 'drive') { v.preview = `https://drive.google.com/file/d/${a.driveId}/preview`; v.thumb = `https://drive.google.com/thumbnail?id=${a.driveId}&sz=w1600`; }
    else v.src = a.url;
    return v;
  }
  function itemView(t, values) {
    const v = { layout: t.layout, typeName: t.client_label || t.name, caption: null, captionLabel: 'Caption', assets: [], platforms: [], date: null, details: [] };
    for (const f of t.fields) {
      const val = values[f.key]; const label = f.client_label || f.label;
      if (f.type === 'caption') { if (t.show_caption && v.caption == null && val) { v.caption = val; v.captionLabel = label; } else if (t.show_caption && val) v.details.push({ label, value: val, internal: !f.client_visible }); }
      else if (f.type === 'assets') (val || []).forEach((a) => v.assets.push(assetView(a)));
      else if (f.type === 'platforms') { if (t.show_platform) v.platforms.push(...(val || [])); }
      else if (f.type === 'date') { if (t.show_date && t.layout !== 'dark_ad' && val) { if (!v.date) v.date = val; else v.details.push({ label, value: val }); } }
      else if (val) v.details.push({ label, value: val, internal: !f.client_visible });
      if (!f.client_visible && ['caption', 'assets', 'platforms', 'date'].includes(f.type)) { /* hidden roles still shown internally */ }
    }
    if (!t.show_date || t.layout === 'dark_ad') v.assets.forEach((a) => (a.date = null));
    return v;
  }
  const typeById = (id) => S.types.find((t) => t.id === Number(id));

  // ---------------- task detail ----------------
  async function taskDetail(main, id) {
    let d = await api('GET', '/api/tasks/' + id);
    let draft = JSON.parse(JSON.stringify(d.draft));
    let titleVal = d.task.title, dateVal = d.task.due_date || '';
    let dirty = false;
    const openItems = new Set();
    leaveGuard = () => dirty;

    function markDirty() { dirty = true; saveBtnState(); renderPreview(); }
    let saveBtn;
    const saveBtnState = () => { if (saveBtn) { saveBtn.disabled = !dirty; saveBtn.textContent = dirty ? 'Save draft' : 'Saved'; } };

    async function save() {
      d = await api('PUT', '/api/tasks/' + id, { title: titleVal, due_date: dateVal || null, draft });
      draft = JSON.parse(JSON.stringify(d.draft)); dirty = false; saveBtnState();
    }

    const previewHost = el('div');
    function renderPreview() {
      clear(previewHost);
      const t = d.type;
      const shellP = el('div', { class: 'preview-shell' });
      const items = t.kind === 'plan'
        ? (draft.items || []).map((it, i) => ({ id: it.id, n: i + 1, view: itemView(typeById(it.type_id) || d.itemTypes[it.type_id], it.values || {}) }))
        : [{ id: 'main', n: null, view: itemView(t, draft.values || {}) }];
      if (t.kind === 'plan') {
        const pv = itemView(t, draft.values || {});
        if (pv.details.length) shellP.appendChild(el('div', { class: 'preview-item' }, el('h5', { text: 'Plan overview' }), el('dl', { class: 'details' }, pv.details.map((x) => [el('dt', {}, x.label, x.internal ? el('span', { class: 'internal-tag', text: 'internal' }) : null), el('dd', { text: x.value })]))));
      }
      if (!items.length) shellP.appendChild(el('div', { class: 'empty', text: 'Add plan items to see the client preview.' }));
      items.forEach((it) => shellP.appendChild(el('div', { class: 'preview-item' }, it.n ? el('h5', { text: `Item ${String(it.n).padStart(2, '0')} of ${items.length}` }) : null, renderItem(it.view, { showInternal: true }))));
      previewHost.appendChild(shellP);
    }

    function render() {
      clear(main);
      const t = d.task, p = d.permissions;
      main.appendChild(el('a', { class: 'crumb', href: '#/tasks', text: '← Tasks' }));
      // header
      const actions = [];
      if (p.canEditAssets) {
        saveBtn = el('button', { class: 'btn', onclick: async () => { try { await save(); toast(p.assetsOnly ? 'Artwork saved' : 'Draft saved', 'ok'); render(); } catch (x) { toast(x.message, 'error'); } } });
        actions.push(saveBtn);
      }
      if (p.canMarkArtworkReady) actions.push(el('button', {
        class: 'btn primary', text: '✓ Artwork ready', onclick: async () => {
          if (dirty) { try { await save(); } catch (x) { return toast(x.message, 'error'); } }
          const note = await askNote({ title: 'Tell the creator the artwork is ready', label: 'Note (optional)', placeholder: 'e.g. Slides 2 and 4 updated with the new packaging', confirm: 'Notify creator' });
          if (note === null) return;
          try { await api('POST', `/api/tasks/${id}/artwork-ready`, { note }); toast(`${t.owner_name} was notified`, 'ok'); reload(); } catch (x) { toast(x.message, 'error'); }
        },
      }));
      if (p.canSubmit) {
        actions.push(el('button', {
          class: 'btn primary', text: t.current_version ? 'Resubmit for review' : 'Submit for review', onclick: async () => {
            const note = await askNote({ title: t.current_version ? `Resubmit as v${t.current_version + 1}` : 'Submit for review', label: 'Note for reviewers (optional)', placeholder: t.current_version ? 'What changed in this version?' : 'Anything the Head of Social Media should know?', confirm: 'Submit' });
            if (note === null) return;
            try { d = await api('POST', `/api/tasks/${id}/submit`, { title: titleVal, due_date: dateVal || null, draft, note }); dirty = false; toast(d.task.status === 'pending_am' ? 'Submitted to the Account Manager' : 'Submitted to Head of Social Media', 'ok'); refreshUnread(); reload(); }
            catch (x) { toast(x.message, 'error'); }
          },
        }));
      }
      if (p.canReview) {
        actions.push(el('button', {
          class: 'btn danger', text: 'Reject', onclick: async () => {
            const tags = cfg('feature_reject_tags') ? cfg('reject_tags') : null;
            const res = await askNote({ title: `Return to creator (${p.reviewStage})`, label: 'What needs to change?', required: true, confirm: 'Return to creator', danger: true, tags });
            if (res === null) return;
            const body = tags && tags.length ? { decision: 'reject', feedback: res.note, tag: res.tag } : { decision: 'reject', feedback: res };
            try { await api('POST', `/api/tasks/${id}/review`, body); toast('Returned to creator', 'ok'); reload(); } catch (x) { toast(x.message, 'error'); }
          },
        }));
        actions.push(el('button', {
          class: 'btn primary', text: p.reviewStage === 'Account Manager' ? 'Approve & send to client' : 'Approve', onclick: async () => {
            const fb = await askNote({ title: `Approve as ${p.reviewStage}`, label: cfg('require_approve_note') ? 'Comment' : 'Comment (optional)', required: cfg('require_approve_note'), confirm: 'Approve' });
            if (fb === null) return;
            try { await api('POST', `/api/tasks/${id}/review`, { decision: 'approve', feedback: fb }); toast(p.reviewStage === 'Account Manager' ? 'Published to the client portal' : 'Sent to Account Manager', 'ok'); reload(); } catch (x) { toast(x.message, 'error'); }
          },
        }));
      }
      if (p.canSplit) actions.push(el('button', {
        class: 'btn soft', text: 'Split rejected items → new task', onclick: async () => {
          if (!confirm('Client-approved items stay in this plan (marked Approved). Rejected items move to a new linked revision task. Continue?')) return;
          try { const r = await api('POST', `/api/tasks/${id}/split`); toast(`Created ${r.child_code}`, 'ok'); dirty = false; go('#/tasks/' + r.child_id); } catch (x) { toast(x.message, 'error'); }
        },
      }));
      if (p.canDelete) actions.push(el('button', { class: 'btn ghost', text: 'Delete draft', onclick: async () => { if (!confirm('Delete this draft permanently?')) return; await api('DELETE', '/api/tasks/' + id); dirty = false; go('#/tasks'); } }));

      main.appendChild(el('div', { class: 'task-head' },
        el('div', {},
          el('h1', {}, el('span', { class: 'mono', style: { fontSize: '15px' }, text: t.code }), t.title, badge(t.status, t.statusLabel)),
          el('div', { class: 'task-meta' },
            el('span', {}, 'Client ', el('a', { href: '#/clients/' + t.client_id }, el('b', { text: t.client_name }))),
            el('span', {}, 'Type ', el('b', { text: t.type_name })),
            el('span', {}, 'Owner ', el('b', { text: t.owner_name })),
            designerMeta(t, p),
            el('span', {}, 'Version ', el('b', { text: t.current_version ? 'v' + t.current_version : 'not submitted' })),
            t.published_version ? el('span', {}, 'Client sees ', el('b', { text: 'v' + t.published_version })) : null,
            d.client.account_manager ? el('span', {}, 'AM ', el('b', { text: d.client.account_manager })) : null,
            d.parent ? el('span', {}, 'Revision of ', el('a', { href: '#/tasks/' + d.parent.id, text: d.parent.code })) : null,
            d.children.length ? el('span', {}, 'Revisions ', d.children.map((c) => el('a', { href: '#/tasks/' + c.id, text: c.code + ' ' }))) : null)),
        el('div', { class: 'actions' }, actions)));
      saveBtnState();

      main.appendChild(stepper(t.status, d.audit));
      const note = latestNote(d);
      if (note) main.appendChild(note);

      // body
      const left = el('section', { class: 'panel' }, el('div', { class: 'panel-head' }, el('h2', { text: p.canEdit ? 'Content' : p.assetsOnly ? 'Artwork' : 'Content (read-only)' }),
        !p.canEdit ? el('span', { class: 'muted', style: { fontSize: '12px' }, text: p.assetsOnly ? 'You can add or replace artwork — captions and dates belong to the creator' : t.status === 'approved' ? 'Approved — locked' : 'Locked while in review' }) : null),
      el('div', { class: 'panel-body' }, editor(p.canEdit, p.canEditAssets)));
      const right = el('div', { class: 'stack' },
        el('section', { class: 'panel' }, el('div', { class: 'panel-head' }, el('h2', { text: 'Client preview' }), el('span', { class: 'muted', style: { fontSize: '12px' }, text: 'Internal-only fields are tagged' })), el('div', { class: 'panel-body' }, previewHost)),
        sideTabs());
      main.appendChild(el('div', { class: 'grid-2' }, left, right));
      renderPreview();
    }
    async function reload() { d = await api('GET', '/api/tasks/' + id); draft = JSON.parse(JSON.stringify(d.draft)); titleVal = d.task.title; dateVal = d.task.due_date || ''; dirty = false; render(); }

    function designerMeta(t, p) {
      if (!p.canAssignDesigner) return t.designer_name ? el('span', {}, 'Designer ', el('b', { text: t.designer_name })) : null;
      const designers = S.users.filter((u) => u.role === 'designer' && u.active);
      const sel = el('select', { class: 'inline-select', 'aria-label': 'Assigned designer', onchange: async () => {
        try { d = await api('POST', `/api/tasks/${id}/designer`, { designer_id: sel.value || null }); toast(sel.value ? `Assigned to ${sel.selectedOptions[0].text}` : 'Designer removed', 'ok'); render(); }
        catch (x) { toast(x.message, 'error'); }
      } }, el('option', { value: '', text: designers.length ? '— none —' : 'no designers yet' }), designers.map((u) => el('option', { value: u.id, text: u.name, selected: u.id === t.designer_id })));
      return el('span', {}, 'Designer ', sel);
    }
    function editor(editable, assetsEditable) {
      const wrap = el('div');
      const rules = d.client.rules;
      if (rules && (rules.notes || rules.banned.length)) wrap.appendChild(el('div', { class: 'banner-note blue', style: { marginBottom: '14px' } }, el('div', {},
        el('b', { text: `${d.client.name} — brand rules` }),
        rules.notes ? el('p', { dir: 'auto', text: rules.notes }) : null,
        rules.banned.length ? el('p', { dir: 'auto', text: 'Never write: ' + rules.banned.join(' · ') }) : null,
        el('p', { text: `Max caption length: ${rules.max_chars || cfg('caption_max_chars')} characters.` }))));
      const ti = el('input', { type: 'text', value: titleVal, disabled: !editable, oninput: () => { titleVal = ti.value; markDirty(); } });
      const di = el('input', { type: 'date', value: dateVal, disabled: !editable, onchange: () => { dateVal = di.value; markDirty(); } });
      wrap.append(el('div', { class: 'two' }, field('Title', ti, true), field('Date', di)));
      const t = d.type;
      draft.values = draft.values || {};
      const can = (f) => (f.type === 'assets' ? !!assetsEditable : editable);
      t.fields.forEach((f) => wrap.appendChild(fieldInput(f, draft.values, can(f), t)));
      if (t.kind === 'plan') {
        draft.items = draft.items || [];
        const list = el('div');
        const reviews = d.published ? d.published.reviews : {};
        const drawItems = () => {
          clear(list);
          if (!draft.items.length) list.appendChild(el('div', { class: 'empty', text: 'No items yet — add the first post, reel or ad below.' }));
          draft.items.forEach((it, i) => {
            const it_t = typeById(it.type_id) || d.itemTypes[it.type_id];
            const rv = reviews[it.id];
            const open = openItems.has(it.id) || draft.items.length === 1;
            const firstText = (it_t.fields.find((f) => f.type === 'caption' || f.type === 'text') || {}).key;
            const card = el('div', { class: 'item-card' + (rv ? ' ' + rv.decision : '') });
            const body = el('div', { class: 'item-body', hidden: !open });
            card.append(el('div', { class: 'item-top', onclick: (e) => { if (e.target.closest('button')) return; body.hidden = !body.hidden; body.hidden ? openItems.delete(it.id) : openItems.add(it.id); } },
              el('span', { class: 'idx', text: String(i + 1).padStart(2, '0') }),
              el('span', { class: 'nm' }, it_t.name, firstText && it.values[firstText] ? el('span', { class: 'muted', style: { fontWeight: 400 }, text: ' — ' + String(it.values[firstText]).slice(0, 60) }) : null),
              rv ? badge(rv.decision === 'approved' ? 'approved' : 'changes_requested', rv.decision === 'approved' ? 'Client approved' : 'Client: changes') : null,
              editable ? [
                el('button', { class: 'icon-btn', 'aria-label': 'Move up', text: '↑', disabled: i === 0, onclick: () => { [draft.items[i - 1], draft.items[i]] = [draft.items[i], draft.items[i - 1]]; markDirty(); drawItems(); } }),
                el('button', { class: 'icon-btn', 'aria-label': 'Move down', text: '↓', disabled: i === draft.items.length - 1, onclick: () => { [draft.items[i + 1], draft.items[i]] = [draft.items[i], draft.items[i + 1]]; markDirty(); drawItems(); } }),
                el('button', { class: 'icon-btn', 'aria-label': 'Remove item', text: '×', onclick: () => { if (confirm('Remove this item from the plan?')) { draft.items.splice(i, 1); markDirty(); drawItems(); } } })] : null),
            body);
            if (rv && rv.note) body.appendChild(el('div', { class: 'item-fb', dir: 'auto' }, el('b', { text: 'Client note: ' }), rv.note));
            it.values = it.values || {};
            it_t.fields.forEach((f) => body.appendChild(fieldInput(f, it.values, can(f), it_t)));
            list.appendChild(card);
          });
        };
        drawItems();
        wrap.append(el('h3', { style: { fontSize: '14px', margin: '18px 0 10px' }, text: `Plan items (${draft.items.length})` }), list);
        if (editable) {
          const pick = el('select', {}, S.types.filter((x) => x.kind === 'single' && x.active).map((x) => el('option', { value: x.id, text: x.name })));
          wrap.appendChild(el('div', { class: 'add-item' }, pick, el('button', {
            class: 'btn soft', text: '+ Add item', onclick: () => {
              const nid = Math.random().toString(16).slice(2, 14);
              draft.items.push({ id: nid, type_id: Number(pick.value), values: {} }); openItems.add(nid); markDirty(); drawItems();
              wrap.querySelector('h3').textContent = `Plan items (${draft.items.length})`;
            },
          })));
        }
      }
      return wrap;
    }

    function fieldInput(f, values, editable, type) {
      const lab = el('label', { class: 'field-label' }, f.label, f.required ? el('span', { class: 'req', text: '*' }) : null, !f.client_visible ? el('span', { class: 'internal-tag', text: 'internal' }) : null);
      let input;
      const v = values[f.key];
      const set = (val) => { values[f.key] = val; markDirty(); };
      switch (f.type) {
        case 'text': input = el('input', { type: 'text', value: v || '', disabled: !editable, dir: 'auto', oninput: (e) => set(e.target.value) }); break;
        case 'textarea': input = el('textarea', { rows: 3, value: v || '', disabled: !editable, dir: 'auto', oninput: (e) => set(e.target.value) }); break;
        case 'caption': {
          const cnt = el('span', { class: 'hint', text: `${(v || '').length} characters` });
          input = el('div', {}, el('textarea', { rows: 5, value: v || '', disabled: !editable, dir: 'auto', oninput: (e) => { cnt.textContent = `${e.target.value.length} characters`; set(e.target.value); } }), cnt);
          break;
        }
        case 'date': input = el('input', { type: 'date', value: v || '', disabled: !editable, onchange: (e) => set(e.target.value) }); break;
        case 'select': input = el('select', { disabled: !editable, onchange: (e) => set(e.target.value) }, el('option', { value: '', text: '—' }), (f.options || []).map((o) => el('option', { value: o, text: o, selected: v === o }))); break;
        case 'platforms': {
          const cur = new Set(v || []);
          input = el('div', { class: 'plat-picks' }, S.meta.platforms.map((pl) => el('label', {}, el('input', { type: 'checkbox', checked: cur.has(pl), disabled: !editable, onchange: (e) => { e.target.checked ? cur.add(pl) : cur.delete(pl); set([...cur]); } }), pl)));
          break;
        }
        case 'assets': input = assetsEditor(f, values, editable, type); break;
      }
      return el('div', { class: 'field' }, lab, input, f.help ? el('p', { class: 'hint', text: f.help }) : null);
    }

    function assetsEditor(f, values, editable, type) {
      values[f.key] = values[f.key] || [];
      const box = el('div', { class: 'assets-ed' });
      const draw = () => {
        clear(box);
        const arr = values[f.key];
        if (!arr.length) box.appendChild(el('div', { class: 'muted', style: { padding: '6px', fontSize: '13px' }, text: 'No files yet. Paste a Google Drive file link or upload.' }));
        arr.forEach((a, i) => {
          const av = assetView(a);
          const thumb = el('div', { class: 'asset-thumb' }, a.media === 'image' || (a.kind === 'file' && /^image/.test(a.mime || '')) || (a.kind === 'file' && a.media === 'image')
            ? el('img', { src: av.src || av.thumb, alt: '', referrerpolicy: 'no-referrer' }) : (a.kind === 'drive' ? 'DRIVE' : (a.media || 'LINK').toUpperCase()));
          box.appendChild(el('div', { class: 'asset-row' }, thumb,
            el('div', { style: { minWidth: 0 } }, el('div', { class: 'asset-name', text: a.name || 'File' }),
              el('div', { class: 'asset-sub' }, a.kind === 'drive' ? 'Google Drive · view-only preview' : a.kind === 'file' ? 'Uploaded' : 'External link',
                (f.per_asset_date || type.layout === 'stories') && type.show_date ? el('input', { type: 'date', value: a.date || '', disabled: !editable, 'aria-label': 'Frame date', onchange: (e) => { a.date = e.target.value || undefined; markDirty(); } }) : null)),
            editable ? el('div', { class: 'asset-tools' },
              el('button', { 'aria-label': 'Move up', text: '↑', disabled: i === 0, onclick: () => { [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]]; markDirty(); draw(); } }),
              el('button', { 'aria-label': 'Remove', text: '×', onclick: () => { arr.splice(i, 1); markDirty(); draw(); } })) : el('span')));
        });
        if (editable) {
          const url = el('input', { type: 'url', placeholder: 'https://drive.google.com/file/d/…' });
          const media = el('select', { 'aria-label': 'Media type', style: { width: '110px', height: '32px', fontSize: '13px' } }, [['auto', 'Auto'], ['image', 'Image'], ['video', 'Video'], ['pdf', 'PDF']].map(([vv, l]) => el('option', { value: vv, text: l })));
          const add = async () => {
            if (!url.value.trim()) return;
            try { const r = await api('POST', '/api/assets/check', { url: url.value.trim(), media: media.value === 'auto' ? undefined : media.value }); values[f.key].push(r.asset); markDirty(); draw(); }
            catch (x) { toast(x.message, 'error'); }
          };
          url.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
          const fileIn = el('input', { type: 'file', multiple: true, accept: (cfg('allowed_upload_types') || []).join(','), hidden: true, onchange: async () => {
            for (const file of fileIn.files) {
              toast(`Uploading ${file.name}…`);
              try {
                const r = await fetch('/api/files', { method: 'POST', headers: { 'x-bm': '1', 'content-type': file.type, 'x-file-name': encodeURIComponent(file.name) }, body: file });
                const j = await r.json(); if (!r.ok) throw new Error(j.error);
                values[f.key].push(j.asset); markDirty(); draw();
              } catch (x) { toast(`${file.name}: ${x.message}`, 'error'); }
            }
          } });
          box.appendChild(el('div', { class: 'asset-add' }, url, media, el('button', { class: 'btn sm soft', type: 'button', text: 'Add link', onclick: add }), el('button', { class: 'btn sm', type: 'button', text: 'Upload', onclick: () => fileIn.click() }), fileIn));
        }
      };
      draw();
      return box;
    }

    function sideTabs() {
      const tabs = [['activity', 'Activity'], ['client', 'Client feedback'], ['versions', `Versions (${d.versions.length})`], ['comments', 'Internal notes']];
      let cur = 'activity';
      const body = el('div');
      const bar = el('div', { class: 'tabs', role: 'tablist' });
      const draw = () => {
        [...bar.children].forEach((b) => b.classList.toggle('on', b.dataset.k === cur));
        clear(body);
        if (cur === 'activity') body.appendChild(activityFeed(d.audit, false));
        if (cur === 'versions') body.appendChild(d.versions.length ? el('div', { class: 'versions-list' }, d.versions.map((v) => el('button', { onclick: () => showVersion(v.version_no) },
          el('span', {}, el('b', { text: 'v' + v.version_no }), ' · ', v.submitted_by || '—', d.task.published_version === v.version_no ? el('span', { class: 'chip date', style: { marginLeft: '8px' }, text: 'client sees this' }) : null),
          el('span', { class: 'muted', text: fmtStamp(v.submitted_at) })))) : el('div', { class: 'empty', text: 'Nothing submitted yet. Each submission is kept as a version.' }));
        if (cur === 'client') body.appendChild(clientFeedback());
        if (cur === 'comments') body.appendChild(internalComments());
      };
      tabs.forEach(([k, l]) => bar.appendChild(el('button', { class: 'tab', role: 'tab', 'data-k': k, text: l, onclick: () => { cur = k; draw(); } })));
      draw();
      return el('section', { class: 'panel' }, bar, body);
    }
    function clientFeedback() {
      const rows = d.audit.filter((a) => a.actor_type === 'client');
      const comment = d.comments.find((c) => c.author_type === 'client' && c.version_no === d.task.published_version);
      if (!rows.length && !comment) return el('div', { class: 'empty', text: d.task.published_version ? 'The client has not responded yet.' : 'Not yet published to the client.' });
      return el('div', {}, comment ? el('div', { class: 'panel-body', style: { borderBottom: '1px solid var(--line)' } }, el('div', { class: 'field-label', text: `General comment · v${comment.version_no}` }), el('p', { dir: 'auto', style: { margin: '4px 0 0', whiteSpace: 'pre-wrap' }, text: comment.body })) : null,
        activityFeed(rows.map((r) => ({ ...r, feedback: r.item_id ? `[item ${itemIndex(r.item_id)}] ${r.feedback || ''}`.trim() : r.feedback })), false));
    }
    const itemIndex = (itemId) => { const i = (d.draft.items || []).findIndex((x) => x.id === itemId); return i >= 0 ? String(i + 1).padStart(2, '0') : itemId; };
    function internalComments() {
      const ta = el('textarea', { rows: 2, placeholder: 'Internal note for the team — never visible to the client' });
      const list = d.comments.filter((c) => c.internal);
      return el('div', { class: 'panel-body' }, el('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-end', marginBottom: '12px' } }, ta,
        el('button', { class: 'btn sm primary', text: 'Post', onclick: async () => { if (!ta.value.trim()) return; try { d = await api('POST', `/api/tasks/${id}/comments`, { body: ta.value }); render(); } catch (x) { toast(x.message, 'error'); } } })),
      list.length ? el('ul', { class: 'feed' }, list.map((c) => el('li', {}, el('span', { class: 'pip' }), el('div', {}, el('div', { class: 't' }, el('b', { text: c.author_name })), el('div', { class: 's', text: fmtAgo(c.created_at) + (c.version_no ? ` · v${c.version_no}` : '') }), el('div', { class: 'fb', dir: 'auto', text: c.body }))))) : el('p', { class: 'muted', text: 'No internal notes yet.' }));
    }
    async function showVersion(n) {
      const v = await api('GET', `/api/tasks/${id}/versions/${n}`);
      modal({
        title: `${d.task.code} · v${n} · ${fmtStamp(v.submitted_at)}`, wide: true,
        body: el('div', { class: 'preview-shell' }, v.view.details.length ? el('div', { class: 'preview-item' }, el('dl', { class: 'details' }, v.view.details.map((x) => [el('dt', { text: x.label }), el('dd', { text: x.value })]))) : null,
          v.view.items.map((it, i) => el('div', { class: 'preview-item' }, v.view.kind === 'plan' ? el('h5', {}, `Item ${String(i + 1).padStart(2, '0')}`, v.reviews[it.id] ? [' · ', v.reviews[it.id].decision === 'approved' ? 'client approved' : 'client: changes — ' + (v.reviews[it.id].note || '')] : null) : null, renderItem(it, { showInternal: true })))),
        actions: (close) => [el('button', { class: 'btn', text: 'Close', onclick: close })],
      });
    }

    render();
  }

  function stepper(status, audit) {
    const order = ['draft', 'pending_hsm', 'pending_am', 'pending_client', 'approved'];
    const names = ['Draft', 'Head of Social Media', 'Account Manager', 'Client review', 'Approved'];
    let idx = order.indexOf(status);
    let bad = -1;
    const hsmSkipped = !cfg('require_hsm') && !audit.some((a) => a.action.startsWith('hsm_'));
    if (status === 'changes_requested') {
      const last = audit.find((a) => /rejected|requested_changes/.test(a.action));
      bad = last ? (last.action.startsWith('hsm') ? 1 : last.action.startsWith('am') ? 2 : 3) : 0;
      idx = bad;
    }
    return el('div', { class: 'stepper' }, names.map((n, i) => el('div', { class: 'step ' + (i === bad ? 'bad' : i < idx || (status === 'approved' && i === 4) ? 'done' : i === idx ? 'now' : '') },
      el('span', { class: 'num', text: i === 1 && hsmSkipped ? '–' : i < idx || (status === 'approved') ? '✓' : i === bad ? '!' : i + 1 }), i === bad ? n + ' — returned' : i === 1 && hsmSkipped ? n + ' (off)' : n)));
  }

  function latestNote(d) {
    const t = d.task;
    if (t.status === 'changes_requested') {
      const r = d.audit.find((a) => /rejected|requested_changes/.test(a.action));
      if (r) return el('div', { class: 'banner-note red' }, el('div', {}, el('b', { text: `Returned by ${r.actor_name} · ${fmtAgo(r.created_at)}` }), el('p', { dir: 'auto', text: r.feedback || '' }),
        d.permissions.canEdit ? el('p', { text: 'Edit the content below, then resubmit — it will go through both internal approvals again.' }) : null));
    }
    if (t.status === 'pending_client') return el('div', { class: 'banner-note blue' }, el('div', {}, el('b', { text: `Live in ${d.client.name}'s portal (v${t.published_version})` }), el('p', { text: 'Waiting for the client to approve, reject or comment.' })));
    if (t.status === 'approved') return el('div', { class: 'banner-note green' }, el('div', {}, el('b', { text: `Approved by the client (v${t.published_version})` })));
    return null;
  }

  // ---------------- notifications ----------------
  async function notifications(main) {
    const r = await api('GET', '/api/notifications');
    head(main, 'Notifications', 'Actions that need your attention.', el('button', { class: 'btn', text: 'Mark all read', onclick: async () => { await api('POST', '/api/notifications/read', { all: true }); S.unread = 0; route(); } }));
    if (!r.notifications.length) return main.appendChild(el('div', { class: 'panel' }, el('div', { class: 'empty', text: 'You are all caught up.' })));
    main.appendChild(el('div', { class: 'panel' }, el('ul', { class: 'feed' }, r.notifications.map((n) => el('li', { style: { background: n.read_at ? '' : '#f4fbf8', cursor: 'pointer' }, onclick: async () => { await api('POST', '/api/notifications/read', { ids: [n.id] }); refreshUnread(); if (n.task_id) go('#/tasks/' + n.task_id); } },
      el('span', { class: 'pip ' + (/rejected/.test(n.event) ? 'reject' : /approved|published/.test(n.event) ? 'approve' : /client/.test(n.event) ? 'client' : 'submit') }),
      el('div', {}, el('div', { class: 't', dir: 'auto' }, n.read_at ? n.message : el('b', { text: n.message })), el('div', { class: 's', text: fmtAgo(n.created_at) + (n.code ? ' · ' + n.code : '') })))))));
  }

  // ---------------- admin: task type builder ----------------
  const FIELD_LABEL = { text: 'Short text', textarea: 'Long text', caption: 'Caption', assets: 'Artwork / Drive link', platforms: 'Platform', date: 'Publish date', select: 'Dropdown' };
  async function typeBuilder(main, selId) {
    const r = await api('GET', '/api/task-types');
    S.types = r.types;
    head(main, 'Task type builder', 'Configure task types, fields and preview layouts — no code changes needed.', el('button', { class: 'btn primary', text: '+ New task type', onclick: () => go('#/settings/types/new') }));
    const blank = { name: '', description: '', client_label: '', kind: 'single', layout: 'static', show_caption: true, show_date: true, show_platform: true, active: true, fields: [] };
    const cur = selId === 'new' ? blank : JSON.parse(JSON.stringify(S.types.find((t) => String(t.id) === String(selId)) || S.types[0] || blank));
    let dirty = false;
    leaveGuard = () => dirty;
    const list = el('section', { class: 'panel type-list' }, S.types.map((t) => el('button', { class: t.id === cur.id ? 'on' : '', onclick: () => go('#/settings/types/' + t.id) },
      el('div', { class: 'tl-n' }, t.name, !t.active ? el('span', { class: 'muted', text: ' (inactive)' }) : null), el('div', { class: 'tl-s', text: `${t.kind === 'plan' ? 'Plan' : BM.LAYOUT_NAME[t.layout]} · ${t.fields.length} fields` }))),
    selId === 'new' ? el('button', { class: 'on' }, el('div', { class: 'tl-n', text: 'New task type' })) : null);
    const editorHost = el('section', { class: 'panel' });
    const previewHost = el('section', { class: 'panel' });
    main.appendChild(el('div', { class: 'builder' }, list, editorHost, previewHost));
    const touch = () => { dirty = true; drawPreview(); };

    function drawEditor() {
      clear(editorHost);
      const inp = (k, ph) => el('input', { type: 'text', value: cur[k] || '', placeholder: ph || '', oninput: (e) => { cur[k] = e.target.value; touch(); } });
      const kind = el('select', { onchange: (e) => { cur.kind = e.target.value; cur.layout = cur.kind === 'plan' ? 'plan' : 'static'; touch(); drawEditor(); } }, [['single', 'Single item'], ['plan', 'Plan (many items, reviewed slide by slide)']].map(([v, l]) => el('option', { value: v, text: l, selected: cur.kind === v })));
      const layout = el('select', { disabled: cur.kind === 'plan', onchange: (e) => { cur.layout = e.target.value; touch(); } }, (cur.kind === 'plan' ? ['plan'] : S.meta.layouts.filter((l) => l !== 'plan')).map((l) => el('option', { value: l, text: BM.LAYOUT_NAME[l], selected: cur.layout === l })));
      const tog = (k, l) => el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: cur[k], onchange: (e) => { cur[k] = e.target.checked; touch(); } }), l);
      const fieldsBox = el('div');
      const drawFields = () => {
        clear(fieldsBox);
        fieldsBox.appendChild(el('div', { class: 'frow', style: { opacity: .7 } }, el('div', { class: 'frow-top' }, el('span'), el('b', { text: 'Title' }), el('span', { class: 'locked', text: 'Short text' }), el('span', { class: 'locked', text: 'always required' }))));
        cur.fields.forEach((f, i) => {
          const opts = el('div', { class: 'frow-opts' },
            el('input', { type: 'text', placeholder: 'Client-facing label (optional)', value: f.client_label || '', oninput: (e) => { f.client_label = e.target.value; touch(); } }),
            el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: f.required, onchange: (e) => { f.required = e.target.checked; touch(); } }), 'Required'),
            el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: f.client_visible !== false, onchange: (e) => { f.client_visible = e.target.checked; touch(); } }), 'Visible to client'),
            f.type === 'assets' ? el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: !!f.per_asset_date, onchange: (e) => { f.per_asset_date = e.target.checked; touch(); } }), 'Date per file') : null,
            f.type === 'select' ? el('input', { type: 'text', placeholder: 'Options, comma separated', value: (f.options || []).join(', '), oninput: (e) => { f.options = e.target.value.split(',').map((s) => s.trim()).filter(Boolean); touch(); } }) : null);
          fieldsBox.appendChild(el('div', { class: 'frow' },
            el('div', { class: 'frow-top' },
              el('div', { class: 'ord' },
                el('button', { 'aria-label': 'Move up', text: '▲', disabled: i === 0, onclick: () => { [cur.fields[i - 1], cur.fields[i]] = [cur.fields[i], cur.fields[i - 1]]; touch(); drawFields(); } }),
                el('button', { 'aria-label': 'Move down', text: '▼', disabled: i === cur.fields.length - 1, onclick: () => { [cur.fields[i + 1], cur.fields[i]] = [cur.fields[i], cur.fields[i + 1]]; touch(); drawFields(); } })),
              el('input', { type: 'text', value: f.label, 'aria-label': 'Field label', oninput: (e) => { f.label = e.target.value; touch(); } }),
              el('select', { 'aria-label': 'Field type', onchange: (e) => { f.type = e.target.value; touch(); drawFields(); } }, S.meta.fieldTypes.map((ft) => el('option', { value: ft, text: FIELD_LABEL[ft], selected: f.type === ft }))),
              el('button', { class: 'icon-btn', 'aria-label': 'Remove field', text: '×', onclick: () => { cur.fields.splice(i, 1); touch(); drawFields(); } })),
            opts));
        });
      };
      drawFields();
      const palette = el('div', { class: 'palette' }, Object.entries(FIELD_LABEL).map(([ft, l]) => el('button', { onclick: () => { cur.fields.push({ label: l, type: ft, required: false, client_visible: true, options: ft === 'select' ? ['Option A', 'Option B'] : undefined }); touch(); drawFields(); } }, '+ ' + l)));
      editorHost.append(
        el('div', { class: 'panel-head' }, el('h2', { text: cur.id ? 'Edit task type' : 'New task type' }), el('button', {
          class: 'btn primary', text: 'Save task type', onclick: async (e) => {
            e.target.disabled = true;
            try {
              const res = cur.id ? await api('PUT', '/api/task-types/' + cur.id, cur) : await api('POST', '/api/task-types', cur);
              dirty = false; toast('Task type saved', 'ok'); go('#/settings/types/' + res.type.id); if (String(selId) === String(res.type.id)) route();
            } catch (x) { toast(x.message, 'error'); e.target.disabled = false; }
          },
        })),
        el('div', { class: 'panel-body' },
          el('div', { class: 'two' }, field('Name', inp('name', 'e.g. UGC video'), true), field('Client-facing label', inp('client_label', 'Optional — e.g. "Ad"'))),
          field('Description', inp('description', 'Shown to the team when creating a task')),
          el('div', { class: 'two' }, field('Kind', kind), field('Preview layout', layout, false, cur.kind === 'plan' ? 'Plans show each item with its own type\'s layout.' : null)),
          el('div', { class: 'toggles' }, tog('show_caption', 'Show caption'), tog('show_date', 'Show dates'), tog('show_platform', 'Show platforms'), tog('active', 'Active')),
          el('div', { class: 'field-label', style: { marginBottom: '8px' }, text: 'Available fields — click to add' }), palette, fieldsBox));
    }
    function drawPreview() {
      clear(previewHost);
      const mock = (f) => {
        const ctrl = { text: el('input', { type: 'text', disabled: true }), textarea: el('textarea', { rows: 2, disabled: true }), caption: el('textarea', { rows: 3, disabled: true }), assets: el('button', { class: 'btn sm', text: '[ Add link ]', disabled: true }), platforms: el('div', { class: 'plat-picks' }, ['Facebook', 'Instagram', 'TikTok'].map((p) => el('label', { text: p }))), date: el('input', { type: 'date', disabled: true }), select: el('select', { disabled: true }, el('option', { text: (f.options || [])[0] || 'Select' })) }[f.type];
        return el('div', { class: 'field' }, el('label', { class: 'field-label' }, f.label || '(untitled)', f.required ? el('span', { class: 'req', text: '*' }) : null, f.client_visible === false ? el('span', { class: 'internal-tag', text: 'internal' }) : null), ctrl);
      };
      const hidden = [];
      if (!cur.show_caption) hidden.push('captions'); if (!cur.show_date || cur.layout === 'dark_ad') hidden.push('dates'); if (!cur.show_platform) hidden.push('platforms');
      previewHost.append(el('div', { class: 'panel-head' }, el('h2', { text: 'Task form preview' })),
        el('div', { class: 'panel-body form-preview' }, el('div', { class: 'field' }, el('label', { class: 'field-label' }, 'Task title', el('span', { class: 'req', text: '*' })), el('input', { type: 'text', disabled: true })),
          cur.fields.map(mock), cur.kind === 'plan' ? el('div', { class: 'empty', style: { border: '1px dashed var(--line-2)', borderRadius: '8px' }, text: '+ Plan items (any single type)' }) : null,
          el('p', { class: 'hint' }, `Client preview: ${BM.LAYOUT_NAME[cur.layout]} layout`, hidden.length ? ` · hides ${hidden.join(', ')}` : '', '. Fields tagged “internal” never reach the client.')));
    }
    drawEditor(); drawPreview();
  }

  // ---------------- admin: users ----------------
  async function usersPage(main) {
    await refreshLookups();
    head(main, 'Team & roles', 'Role-based access is enforced on the server for every request.', el('button', { class: 'btn primary', text: '+ Add team member', onclick: addUser }));
    main.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
      el('thead', {}, el('tr', {}, ['Name', 'Email', 'Role', 'Status', ''].map((h) => el('th', { text: h })))),
      el('tbody', {}, S.users.map((u) => {
        const locked = u.id === S.me.id || (u.role === 'owner' && !isOwner());
        const role = el('select', { style: { width: '210px' }, disabled: locked }, Object.entries(S.meta.roles).filter(([k]) => k !== 'owner' || isOwner() || u.role === 'owner').map(([k, l]) => el('option', { value: k, text: l, selected: u.role === k })));
        const save = async (patch) => { try { const r = await api('PUT', '/api/users/' + u.id, { name: u.name, role: role.value, active: u.active, ...patch }); if (r.password) showSecret(`New password for ${u.name}`, null, r.password); else toast('Saved', 'ok'); usersPage(main); } catch (x) { toast(x.message, 'error'); } };
        role.onchange = () => save({});
        return el('tr', {}, el('td', { style: { fontWeight: 600 }, text: u.name }), el('td', { class: 'mono', text: u.email }), el('td', {}, role),
          el('td', {}, badge(u.active ? 'approved' : 'draft', u.active ? 'Active' : 'Disabled')),
          el('td', {}, !locked ? el('div', { class: 'actions' },
            cfg('staff_password_required') ? el('button', { class: 'btn sm', text: 'Reset password', onclick: () => confirm(`Reset ${u.name}'s password?`) && save({ resetPassword: true }) }) : null,
            el('button', { class: 'btn sm ' + (u.active ? 'danger' : ''), text: u.active ? 'Disable' : 'Enable', onclick: () => save({ active: !u.active }) })) : el('span', { class: 'muted', text: u.id === S.me.id ? 'you' : 'owner only' })));
      })))));
    function addUser() {
      const name = el('input', { type: 'text' }), email = el('input', { type: 'email' });
      const role = el('select', {}, Object.entries(S.meta.roles).filter(([k]) => k !== 'owner' || isOwner()).map(([k, l]) => el('option', { value: k, text: l, selected: k === 'creator' })));
      modal({
        title: 'Add team member', body: [field('Name', name, true), field('Work email', email, true), field('Role', role, true)],
        actions: (close) => [el('button', { class: 'btn ghost', text: 'Cancel', onclick: close }), el('button', {
          class: 'btn primary', text: 'Create', onclick: async () => {
            try { const r = await api('POST', '/api/users', { name: name.value, email: email.value, role: role.value }); close(); showSecret(`Temporary password for ${name.value}`, null, r.password); usersPage(main); }
            catch (x) { toast(x.message, 'error'); }
          },
        })],
      });
    }
  }

  window.addEventListener('beforeunload', (e) => { if (leaveGuard && leaveGuard()) { e.preventDefault(); e.returnValue = ''; } });
  boot();
})();
