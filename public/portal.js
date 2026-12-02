/* Client portal: private link + password, view-only review, approve / reject / comment. */
(function () {
  'use strict';
  const { el, clear, api, fmtDate, fmtAgo, toast, askNote, badge, renderItem } = window.BM;
  const root = document.getElementById('root');
  const slug = location.pathname.split('/')[2];
  let clientName = '';
  let keyHandler = null;

  async function boot() {
    let info;
    try { info = await api('GET', `/api/portal/${encodeURIComponent(slug)}/info`); }
    catch { return gate(null); }
    clientName = info.name;
    document.title = `${info.name} · Content approval`;
    if (info.maintenance) return maintenanceView(info.maintenance);
    if (!info.signedIn) return gate(info.name);
    window.addEventListener('hashchange', route);
    route();
  }

  function maintenanceView(msg) {
    clear(root).appendChild(el('div', { class: 'gate' }, el('div', { class: 'gate-card' },
      el('div', { class: 'mark' }, el('img', { src: '/brand/symbol.png', alt: 'B-Mark' }), 'B-MARK · CLIENT APPROVAL'),
      el('h1', { text: 'Back shortly' }), el('p', { dir: 'auto', text: msg }))));
  }
  function gate(name) {
    if (!name) {
      clear(root).appendChild(el('div', { class: 'gate' }, el('div', { class: 'gate-card' }, el('div', { class: 'mark' }, el('img', { src: '/brand/symbol.png', alt: 'B-Mark' }), 'B-MARK · CLIENT APPROVAL'), el('h1', { text: 'Link not active' }), el('p', { text: 'This review link is no longer active. Please contact your B-Mark account manager for a new one.' }))));
      return;
    }
    const pw = el('input', { type: 'password', autocomplete: 'current-password', 'aria-label': 'Password', required: true });
    const err = el('p', { class: 'field-error', hidden: true });
    const btn = el('button', { class: 'btn primary lg', type: 'submit', style: { width: '100%' }, text: 'Open my review space' });
    clear(root).appendChild(el('div', { class: 'gate' }, el('div', { class: 'gate-card' },
      el('div', { class: 'mark' }, el('img', { src: '/brand/symbol.png', alt: 'B-Mark' }), 'B-MARK · CLIENT APPROVAL'),
      el('h1', { text: name }),
      el('p', { text: 'Enter the password your account manager shared with you.' }),
      el('form', {
        onsubmit: async (e) => {
          e.preventDefault(); btn.disabled = true; err.hidden = true;
          try { await api('POST', `/api/portal/${encodeURIComponent(slug)}/login`, { password: pw.value }); boot(); }
          catch (x) { err.textContent = x.message; err.hidden = false; btn.disabled = false; pw.select(); }
        },
      }, el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Password' }), pw), err, btn))));
    pw.focus();
  }

  function frame() {
    const content = el('main', { class: 'wrap' });
    clear(root).append(
      el('header', { class: 'topbar' }, el('div', { class: 'topbar-in' },
        el('a', { class: 'mark', href: '#/' }, el('img', { src: '/brand/logo-white.png', alt: 'B-Mark Digital' }), el('span', { text: 'CLIENT APPROVAL' })),
        el('div', { class: 'right' }, el('span', { class: 'who', text: clientName }),
          el('button', { text: 'Sign out', onclick: async () => { await api('POST', '/api/portal/logout'); location.hash = ''; gate(clientName); } })))),
      content);
    return content;
  }

  async function route() {
    if (keyHandler) { document.removeEventListener('keydown', keyHandler); keyHandler = null; }
    const m = location.hash.match(/^#\/t\/(\d+)/);
    const main = frame();
    main.appendChild(el('p', { class: 'muted', text: 'Loading…' }));
    try { if (m) await review(main, m[1]); else await home(main); }
    catch (e) {
      if (e.status === 401) return gate(clientName);
      if (e.status === 503) return maintenanceView(e.message);
      clear(main).append(el('a', { class: 'back', href: '#/', text: '← All content' }), el('p', { text: e.message }));
    }
    window.scrollTo(0, 0);
  }

  // ---------- home ----------
  async function home(main) {
    const d = await api('GET', '/api/portal/tasks');
    const pending = d.tasks.filter((t) => t.status.key === 'pending');
    const unread = new Set(d.notifications.filter((n) => !n.read_at).map((n) => n.task_id));
    clear(main).append(
      el('div', { class: 'hello' }, el('div', { class: 'eyebrow', text: 'Content approval' }), el('h1', {}, 'Welcome, ', el('em', { text: d.client.name })), el('p', { dir: 'auto', text: d.portal.welcome })),
      el('div', { class: 'summary' },
        el('span', { class: 'pill' + (pending.length ? ' hot' : '') }, el('b', { text: pending.length }), 'waiting for your review'),
        el('span', { class: 'pill' }, el('b', { text: d.tasks.filter((t) => t.status.key === 'approved').length }), 'approved'),
        el('span', { class: 'pill' }, el('b', { text: d.tasks.filter((t) => ['changes', 'revision'].includes(t.status.key)).length }), 'with B-Mark for changes')));
    if (!d.tasks.length) { main.appendChild(el('div', { class: 'list' }, el('p', { class: 'muted', style: { padding: '28px', textAlign: 'center', margin: 0 }, text: 'Nothing to review yet. We will notify you when new content is ready.' }))); main.appendChild(support(d.portal)); return; }
    main.appendChild(el('div', { class: 'list', role: 'list' },
      el('div', { class: 'list-row head' }, el('span', { text: 'Task ID' }), el('span', { text: 'Content' }), el('span', { text: 'Date' }), el('span', { text: 'Status' }), el('span')),
      d.tasks.map((t) => el('a', { class: 'list-row' + (unread.has(t.id) ? ' new' : ''), href: '#/t/' + t.id, role: 'listitem' },
        el('span', { class: 'mono c-id', text: t.code }),
        el('span', {}, el('div', { class: 'ttl', dir: 'auto', text: t.title }), el('div', { class: 'typ', text: t.type + (unread.has(t.id) ? ' · new' : '') })),
        el('span', { class: 'c-date', text: fmtDate(t.date) }),
        el('span', { class: 'c-st' }, badge(t.status.key, t.status.label)),
        el('span', { class: 'arrow', text: '›' })))));
    main.appendChild(support(d.portal));
  }
  function support(p) {
    if (!p.whatsapp && !p.email) return el('span');
    const wa = p.whatsapp ? 'https://wa.me/' + p.whatsapp.replace(/[^0-9]/g, '') : null;
    return el('div', { class: 'support' }, el('span', { text: 'Questions about your content?' }),
      wa ? el('a', { class: 'btn soft', href: wa, target: '_blank', rel: 'noopener noreferrer', text: '💬 Message us on WhatsApp' }) : null,
      p.email ? el('a', { class: 'btn ghost', href: 'mailto:' + p.email, text: p.email }) : null);
  }

  // ---------- review ----------
  async function review(main, id) {
    let d = await api('GET', '/api/portal/tasks/' + id);
    let idx = 0;
    const isPlan = d.view.kind === 'plan';
    const firstOpen = isPlan ? d.view.items.findIndex((it) => !d.reviews[it.id]) : 0;
    if (firstOpen > 0) idx = firstOpen;
    let bar = null;

    const act = async (fn) => { try { d = await fn(); draw(); } catch (x) { toast(x.message, 'error'); if (x.status === 409) { d = await api('GET', '/api/portal/tasks/' + id); draw(); } } };

    function draw() {
      clear(main);
      if (bar) { bar.remove(); bar = null; }
      main.appendChild(el('a', { class: 'back', href: '#/', text: '← All content' }));
      const item = d.view.items[idx];
      main.appendChild(el('div', { class: 'rv-head' },
        el('div', {}, el('h1', { dir: 'auto', text: d.title }),
          el('div', { class: 'rv-sub' }, el('span', { class: 'mono', text: d.code }), el('span', { text: d.view.typeName }), d.date ? el('span', { text: fmtDate(d.date) }) : null, badge(d.status.key, d.status.label)))));

      if (d.view.details.length) main.appendChild(el('details', { class: 'overview', open: true }, el('summary', { text: 'About this ' + (isPlan ? 'plan' : 'content') }),
        el('dl', { class: 'details' }, d.view.details.map((x) => [el('dt', { text: x.label }), el('dd', { dir: 'auto', text: x.value })]))));

      if (isPlan && d.view.items.length > 1) {
        main.appendChild(el('div', { class: 'rail', role: 'tablist', 'aria-label': 'Plan items' }, d.view.items.map((it, i) => {
          const rv = d.reviews[it.id];
          return el('button', { class: (i === idx ? 'on ' : '') + (rv ? rv.decision : ''), role: 'tab', 'aria-selected': i === idx ? 'true' : 'false', title: `${it.typeName}${rv ? ' — ' + (rv.decision === 'approved' ? 'approved' : 'changes needed') : ''}`, onclick: () => { idx = i; draw(); }, text: String(i + 1).padStart(2, '0') });
        })));
      }

      const rv = isPlan ? d.reviews[item.id] : null;
      const plats = item.platforms.length ? ' • ' + item.platforms.join(' / ') : '';
      const stage = el('section', { class: 'stage' },
        isPlan ? el('div', { class: 'stage-top' }, el('span', { class: 'count', text: `ITEM ${String(idx + 1).padStart(2, '0')} OF ${String(d.view.items.length).padStart(2, '0')}${plats}` }),
          rv ? badge(rv.decision === 'approved' ? 'approved' : 'changes', rv.decision === 'approved' ? 'You approved this' : 'Changes needed') : null) : null,
        renderItem(item),
        rv && rv.decision === 'rejected' && rv.note ? el('div', { class: 'item-state rejected', dir: 'auto' }, el('b', { text: 'Your note: ' }), rv.note) : null);

      if (isPlan) {
        const nav = el('div', { class: 'stage-nav' },
          el('div', { class: 'grp' },
            el('button', { class: 'btn', text: '← Previous', disabled: idx === 0, onclick: () => { idx--; draw(); } }),
            el('button', { class: 'btn soft', text: 'Next →', disabled: idx === d.view.items.length - 1, onclick: () => { idx++; draw(); } })),
          d.canAct ? el('div', { class: 'grp' },
            el('button', {
              class: 'btn danger', text: rv && rv.decision === 'rejected' ? 'Edit change request' : 'Request changes', onclick: async () => {
                const note = await askNote({ title: `Changes for item ${String(idx + 1).padStart(2, '0')}`, label: 'What should change on this item?', placeholder: 'Please explain what needs to change…', required: true, confirm: 'Save note', danger: true });
                if (note === null) return;
                await act(() => api('POST', `/api/portal/tasks/${id}/items/${item.id}`, { decision: 'rejected', note }));
              },
            }),
            el('button', {
              class: 'btn primary', text: rv && rv.decision === 'approved' ? '✓ Approved' : 'Approve this item', disabled: rv && rv.decision === 'approved', onclick: async () => {
                await act(() => api('POST', `/api/portal/tasks/${id}/items/${item.id}`, { decision: 'approved' }));
                if (idx < d.view.items.length - 1) { idx++; draw(); }
              },
            })) : null);
        stage.appendChild(nav);
      }
      main.appendChild(stage);

      if (!d.canAct) main.appendChild(outcome());
      if (d.portal.allowComments) main.appendChild(commentBox());

      if (d.canAct) {
        bar = isPlan ? planBar() : singleBar();
        document.body.appendChild(bar);
      }
    }

    function outcome() {
      if (d.status.key === 'approved') return el('div', { class: 'result ok' }, el('b', { text: 'Approved — thank you!' }), el('p', { text: d.decision ? `Recorded ${fmtAgo(d.decision.created_at)}.` : '' }));
      if (d.status.key === 'changes') return el('div', { class: 'result no' }, el('b', { text: 'Your feedback was sent to B-Mark' }), d.decision && d.decision.feedback ? el('p', { dir: 'auto', text: d.decision.feedback }) : null, el('p', { text: 'We will share an updated version here once it is ready.' }));
      return el('div', { class: 'result info' }, el('b', { text: 'B-Mark is preparing an updated version' }), el('p', { text: 'You are viewing the latest version you received. The update will appear here automatically.' }));
    }

    function singleBar() {
      return el('div', { class: 'decision-bar' }, el('div', { class: 'decision-in' },
        el('div', { class: 'progress', text: 'Ready for your decision' }),
        el('div', { class: 'grp', style: { display: 'flex', gap: '8px' } },
          el('button', {
            class: 'btn danger lg', text: 'Reject', onclick: async () => {
              const note = await askNote({ title: 'Reject this content', label: 'Reason for rejection', placeholder: 'Please explain what needs to change…', required: true, confirm: 'Submit rejection', danger: true });
              if (note === null) return;
              await act(() => api('POST', `/api/portal/tasks/${id}/reject`, { note }));
              toast('Sent to B-Mark', 'ok');
            },
          }),
          el('button', {
            class: 'btn primary lg', text: 'Approve', onclick: async () => {
              if (!confirm('Approve this content? Your approval will be recorded.')) return;
              await act(() => api('POST', `/api/portal/tasks/${id}/approve`)); toast('Approved — thank you!', 'ok');
            },
          }))));
    }

    function planBar() {
      const items = d.view.items;
      const ok = items.filter((it) => d.reviews[it.id] && d.reviews[it.id].decision === 'approved').length;
      const no = items.filter((it) => d.reviews[it.id] && d.reviews[it.id].decision === 'rejected').length;
      return el('div', { class: 'decision-bar' }, el('div', { class: 'decision-in' },
        el('div', { class: 'progress' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { class: 'g', style: { width: (ok / items.length) * 100 + '%' } }), el('i', { class: 'r', style: { width: (no / items.length) * 100 + '%' } })),
          `${ok} of ${items.length} approved${no ? ` · ${no} need changes` : ''}`),
        el('div', { class: 'grp', style: { display: 'flex', gap: '8px' } },
          no ? el('button', {
            class: 'btn danger lg', text: `Send feedback (${no})`, onclick: async () => {
              const note = await askNote({ title: 'Send your feedback to B-Mark', label: 'Anything else to add? (optional)', hint: `${no} item(s) marked “changes needed”${ok ? ` and ${ok} approved` : ''}. Your item notes are included.`, confirm: 'Send to B-Mark' });
              if (note === null) return;
              await act(() => api('POST', `/api/portal/tasks/${id}/send-feedback`, { note })); toast('Feedback sent', 'ok');
            },
          }) : null,
          el('button', {
            class: 'btn primary lg', text: d.portal.allowApproveAll || ok === items.length ? 'Approve entire plan' : `Approve plan (${ok}/${items.length} items approved)`,
            disabled: !!no || (!d.portal.allowApproveAll && ok < items.length),
            title: no ? 'Some items are marked “changes needed”' : !d.portal.allowApproveAll && ok < items.length ? 'Approve every item first' : '', onclick: async () => {
              if (!confirm(`Approve all ${items.length} items in this plan?`)) return;
              await act(() => api('POST', `/api/portal/tasks/${id}/approve`)); toast('Plan approved — thank you!', 'ok');
            },
          }))));
    }

    function commentBox() {
      const has = d.comment;
      const ta = el('textarea', { rows: 3, dir: 'auto', placeholder: 'Share a general thought about this ' + (isPlan ? 'plan' : 'content') + '…', value: has ? has.body : '' });
      const box = el('section', { class: 'comment-box' },
        el('h3', { text: 'General comment' }),
        el('p', { class: 'sub', text: 'One comment on the whole ' + (isPlan ? 'plan' : 'item') + '. This is not an approval or a rejection.' }));
      if (has) {
        const edit = el('button', { class: 'btn sm', text: 'Edit comment', onclick: () => { saved.replaceWith(form); edit.remove(); ta.focus(); } });
        const saved = el('div', {}, el('div', { class: 'saved', dir: 'auto', text: has.body }), el('span', { class: 'muted', style: { fontSize: '12px' }, text: 'Sent ' + fmtAgo(has.updated_at) + ' ' }), edit);
        box.appendChild(saved);
      }
      const form = el('div', {}, ta, el('div', { style: { marginTop: '8px', display: 'flex', justifyContent: 'flex-end' } }, el('button', {
        class: 'btn dark', text: has ? 'Update comment' : 'Send comment', onclick: async () => {
          if (!ta.value.trim()) return ta.focus();
          await act(() => api('POST', `/api/portal/tasks/${id}/comment`, { body: ta.value })); toast('Comment sent', 'ok');
        },
      })));
      if (!has) box.appendChild(form);
      return box;
    }

    keyHandler = (e) => {
      if (!isPlan || e.target.closest('input, textarea, select') || document.querySelector('.modal-back')) return;
      if (e.key === 'ArrowRight' && idx < d.view.items.length - 1) { idx++; draw(); }
      if (e.key === 'ArrowLeft' && idx > 0) { idx--; draw(); }
    };
    document.addEventListener('keydown', keyHandler);
    window.addEventListener('hashchange', () => { if (bar) { bar.remove(); bar = null; } }, { once: true });
    draw();
  }

  boot();
})();
