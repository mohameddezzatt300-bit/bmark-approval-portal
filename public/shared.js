/* Shared UI helpers for the dashboard and the client portal. No innerHTML with data — everything goes through el(). */
(function () {
  'use strict';

  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k === 'style' && typeof v === 'object') Object.assign(n.style, v);
        else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === 'value') n.value = v;
        else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'multiple' || k === 'required') n[k] = !!v;
        else n.setAttribute(k, v === true ? '' : v);
      }
    }
    append(n, kids);
    return n;
  }
  function append(n, kids) {
    for (const k of kids.flat(Infinity)) {
      if (k == null || k === false) continue;
      n.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
    }
    return n;
  }
  const clear = (n) => { while (n.firstChild) n.removeChild(n.firstChild); return n; };

  async function api(method, url, body) {
    const opts = { method, headers: { 'x-bm': '1' }, credentials: 'same-origin' };
    if (body !== undefined) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const r = await fetch(url, opts);
    let data = null;
    try { data = await r.json(); } catch { /* empty */ }
    if (!r.ok) { const e = new Error((data && data.error) || 'Request failed'); e.status = r.status; throw e; }
    return data;
  }

  // ---------- dates ----------
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function fmtDate(d, withDay) {
    if (!d) return '—';
    const [y, m, dd] = d.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, dd));
    return (withDay ? DAYS[dt.getUTCDay()] + ', ' : '') + dd + ' ' + MONTHS[m - 1] + (withDay ? '' : ' ' + y);
  }
  function fmtAgo(iso) {
    if (!iso) return '';
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    if (s < 86400 * 7) return Math.floor(s / 86400) + ' d ago';
    const d = new Date(iso);
    return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
  }
  const fmtStamp = (iso) => { const d = new Date(iso); return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear() + ', ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

  // ---------- toast + modal ----------
  function toast(msg, kind) {
    let host = document.getElementById('toasts');
    if (!host) { host = el('div', { id: 'toasts', 'aria-live': 'polite' }); document.body.appendChild(host); }
    const t = el('div', { class: 'toast ' + (kind || '') }, msg);
    host.appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, kind === 'error' ? 5200 : 3000);
  }
  function modal({ title, body, actions, wide }) {
    const prev = document.activeElement;
    const close = () => { back.remove(); document.removeEventListener('keydown', onKey); if (prev) prev.focus(); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const card = el('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      el('div', { class: 'modal-head' }, el('h3', { text: title }), el('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close, text: '×' })),
      el('div', { class: 'modal-body' }, body),
      actions ? el('div', { class: 'modal-actions' }, actions(close)) : null);
    const back = el('div', { class: 'modal-back', onmousedown: (e) => { if (e.target === back) close(); } }, card);
    document.body.appendChild(back);
    document.addEventListener('keydown', onKey);
    const f = card.querySelector('textarea, input, select, .btn.primary');
    if (f) setTimeout(() => f.focus(), 30);
    return close;
  }
  // A dialog that asks for a (possibly required) note and resolves with it, or null when cancelled.
  function askNote({ title, label, placeholder, required, confirm, danger, hint, tags }) {
    return new Promise((resolve) => {
      const ta = el('textarea', { rows: 5, placeholder: placeholder || '', 'aria-label': label });
      const err = el('p', { class: 'field-error', hidden: true });
      let done = false, tag = null;
      const tagBox = tags && tags.length ? el('div', { class: 'tag-pick', role: 'radiogroup', 'aria-label': 'Reason' }, tags.map((t) => el('button', {
        type: 'button', class: 'tag-opt', role: 'radio', 'aria-checked': 'false', text: t,
        onclick: (e) => { tag = t; [...e.target.parentNode.children].forEach((b) => { b.classList.toggle('on', b === e.target); b.setAttribute('aria-checked', b === e.target ? 'true' : 'false'); }); },
      }))) : null;
      const close = modal({
        title,
        body: [tagBox ? [el('label', { class: 'field-label', text: 'Reason *' }), tagBox] : null, el('label', { class: 'field-label' }, label, required ? el('span', { class: 'req', text: ' *' }) : null), ta, hint ? el('p', { class: 'hint', text: hint }) : null, err],
        actions: (closeFn) => [
          el('button', { class: 'btn ghost', text: 'Cancel', onclick: () => { closeFn(); if (!done) resolve(null); } }),
          el('button', {
            class: 'btn ' + (danger ? 'danger' : 'primary'), text: confirm || 'Submit',
            onclick: () => {
              const v = ta.value.trim();
              if (tagBox && !tag) { err.hidden = false; err.textContent = 'Pick a reason.'; return; }
              if (required && !v) { err.hidden = false; err.textContent = 'This is required.'; ta.focus(); return; }
              done = true; closeFn(); resolve(tagBox ? { note: v, tag } : v);
            },
          }),
        ],
      });
      void close;
    });
  }

  // ---------- status ----------
  const STATUS_TONE = { draft: 'neutral', pending_hsm: 'amber', pending_am: 'amber', pending_client: 'blue', changes_requested: 'red', approved: 'green', pending: 'blue', changes: 'red', revision: 'neutral' };
  const badge = (key, label) => el('span', { class: 'badge tone-' + (STATUS_TONE[key] || 'neutral') }, el('i'), label);

  // ---------- preview renderer ----------
  function assetEl(a, opts = {}) {
    const fit = opts.fit || 'contain';
    if (a.kind === 'drive') {
      if (a.media === 'image') {
        const img = el('img', { src: a.thumb, alt: a.name || 'Artwork', loading: 'lazy', style: { objectFit: fit }, referrerpolicy: 'no-referrer' });
        img.addEventListener('error', () => img.replaceWith(driveFrame(a)), { once: true });
        return img;
      }
      return driveFrame(a);
    }
    const src = a.src;
    if (a.media === 'image') return el('img', { src, alt: a.name || 'Artwork', loading: 'lazy', style: { objectFit: fit } });
    if (a.media === 'video') return el('video', { src, controls: true, playsinline: true, preload: 'metadata' });
    if (a.media === 'pdf') return el('iframe', { src, title: a.name || 'PDF', class: 'pdf-frame' });
    return el('a', { class: 'link-asset', href: src, target: '_blank', rel: 'noopener noreferrer' }, '↗ ', a.name || 'Open link');
  }
  function driveFrame(a) {
    return el('iframe', { src: a.preview, title: a.name || 'Drive preview', allow: 'autoplay', referrerpolicy: 'no-referrer', loading: 'lazy', class: 'drive-frame' });
  }

  function slider(assets, ratioClass) {
    let i = 0;
    const stage = el('div', { class: 'frame ' + ratioClass });
    const count = el('span', { class: 'slide-count' });
    const dots = el('div', { class: 'dots' });
    const prev = el('button', { class: 'nav-arrow left', 'aria-label': 'Previous slide', text: '‹' });
    const next = el('button', { class: 'nav-arrow right', 'aria-label': 'Next slide', text: '›' });
    const show = () => {
      clear(stage).appendChild(assetEl(assets[i]));
      count.textContent = `${i + 1} / ${assets.length}`;
      [...dots.children].forEach((d, k) => d.classList.toggle('on', k === i));
      prev.disabled = i === 0; next.disabled = i === assets.length - 1;
    };
    assets.forEach((_, k) => dots.appendChild(el('button', { class: 'dot', 'aria-label': 'Slide ' + (k + 1), onclick: () => { i = k; show(); } })));
    prev.onclick = () => { if (i > 0) { i--; show(); } };
    next.onclick = () => { if (i < assets.length - 1) { i++; show(); } };
    const wrap = el('div', { class: 'slider' }, stage, assets.length > 1 ? [prev, next, el('div', { class: 'slider-foot' }, dots, count)] : null);
    show();
    return wrap;
  }

  const LAYOUT_NAME = { static: 'Static post', carousel: 'Carousel', reel: 'Reel / video', stories: 'Stories', banner: 'Banner', dark_ad: 'Dark ad', plan: 'Plan' };

  function renderMedia(item) {
    const assets = item.assets || [];
    if (!assets.length) return el('div', { class: 'frame ratio-45 empty-art' }, el('span', { text: 'No artwork attached yet' }));
    switch (item.layout) {
      case 'stories':
        return el('div', { class: 'stories' }, assets.map((a, k) => el('figure', { class: 'story' },
          el('div', { class: 'frame ratio-916' }, assetEl(a, { fit: 'cover' })),
          el('figcaption', {}, el('b', { text: `Story ${k + 1}` }), a.date ? ' · ' + fmtDate(a.date, true) : ''))));
      case 'reel': return slider(assets, 'ratio-916');
      case 'banner': return slider(assets, 'ratio-wide');
      default: return slider(assets, 'ratio-45');
    }
  }

  function renderCopy(item, opts = {}) {
    const meta = el('div', { class: 'meta-row' },
      el('span', { class: 'chip type', text: item.typeName || LAYOUT_NAME[item.layout] }),
      (item.platforms || []).map((p) => el('span', { class: 'chip', text: p })),
      item.date ? el('span', { class: 'chip date', text: '📅 ' + fmtDate(item.date, true) }) : null,
      item.layout === 'dark_ad' ? el('span', { class: 'chip muted', text: 'Not published on page' }) : null);
    const caption = item.caption != null
      ? el('div', { class: 'caption-block' }, el('h4', { text: item.captionLabel || 'Caption' }), el('p', { class: 'caption', dir: 'auto', text: item.caption }))
      : (item.layout === 'banner' || item.layout === 'stories') ? null : el('div', { class: 'caption-block' }, el('h4', { text: 'Caption' }), el('p', { class: 'muted', text: 'No caption.' }));
    const details = (item.details || []).length ? el('dl', { class: 'details' }, item.details.map((d) => [
      el('dt', {}, d.label, d.internal && opts.showInternal ? el('span', { class: 'internal-tag', text: 'internal' }) : null),
      el('dd', { dir: 'auto', text: d.value })])) : null;
    return el('div', { class: 'pv-copy' }, meta, caption, details);
  }

  function renderItem(item, opts) {
    return el('div', { class: 'pv layout-' + item.layout }, el('div', { class: 'pv-media' }, renderMedia(item)), renderCopy(item, opts));
  }

  window.BM = { el, append, clear, api, fmtDate, fmtAgo, fmtStamp, toast, modal, askNote, badge, renderItem, renderMedia, renderCopy, assetEl, LAYOUT_NAME };
})();
