// Breakwater — in-page banner UI (shadow DOM isolated from page styles).
// The user is always in control: warn = visible + header, collapse = hidden + expandable, hide = placeholder + show-anyway.
// Every banner carries 👍/👎 — feedback lands in local memory and teaches future classifications.
(function (BW) {
  'use strict';

  const STYLE = `
    :host { all: initial; }
    .bw-banner { font: 13px/1.45 system-ui, sans-serif; border-radius: 10px; padding: 10px 12px;
      display: flex; flex-direction: column; gap: 6px; margin: 6px 0; }
    .bw-banner.warn   { background: #fff6e0; color: #6b5200; border: 1px solid #eedcae; }
    .bw-banner.collapse { background: #f1f4f6; color: #2e4457; border: 1px dashed #b9cbd9; }
    .bw-banner.hide   { background: #fdecec; color: #7c2626; border: 1px solid #f0c4c4; }
    .bw-line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .bw-chip { font-weight: 700; font-size: 11px; letter-spacing: .04em; text-transform: uppercase;
      padding: 2px 8px; border-radius: 99px; }
    .warn .bw-chip { background: #ffe9b3; }
    .collapse .bw-chip { background: #dde7ee; }
    .hide .bw-chip { background: #f6cdcd; }
    .bw-reason { flex: 1; min-width: 0; }
    .bw-btns { display: flex; gap: 6px; }
    button { all: unset; cursor: pointer; font: inherit; font-size: 12px; padding: 3px 10px;
      border-radius: 7px; background: rgba(0,0,0,.07); }
    button:hover { background: rgba(0,0,0,.14); }
    .bw-meta { font-size: 11px; opacity: .65; }
  `;

  const COPY = {
    warn: { chip: 'Heads up', verb: 'Breakwater flagged the tone of this — your call.' },
    collapse: { chip: 'Hidden for you', verb: 'Hidden — this attacked or dehumanized people.' },
    hide: { chip: 'Blocked', verb: 'Blocked — this crossed the line (slurs, threats, or organizing).' }
  };

  function buildBanner(mode, verdict, meta) {
    const host = document.createElement('div');
    host.setAttribute('data-bw-banner', '1');
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLE;
    shadow.appendChild(style);

    const copy = COPY[mode] || COPY.collapse;
    const wrap = document.createElement('div');
    wrap.className = 'bw-banner ' + mode;
    wrap.innerHTML = `
      <div class="bw-line">
        <span class="bw-chip">${copy.chip}</span>
        <span class="bw-reason">${escapeHtml(verdict.reason || copy.verb)}</span>
        <span class="bw-btns">
          <button data-act="toggle">${mode === 'warn' ? 'why?' : 'expand'}</button>
          <button data-act="good" title="Verdict was right — reinforce it">👍</button>
          <button data-act="bad" title="Verdict was wrong — reveal and teach it">👎</button>
        </span>
      </div>
      <div class="bw-meta" hidden>
        ${verdict.categories && verdict.categories.length ? escapeHtml(verdict.categories.join(', ')) + ' · ' : ''}score ${Math.round((verdict.score || 0) * 100)}% · via ${escapeHtml(verdict.source || 'ai')}
      </div>`;
    shadow.appendChild(wrap);

    const metaRow = wrap.querySelector('.bw-meta');
    wrap.querySelector('[data-act="toggle"]').addEventListener('click', (e) => {
      if (mode === 'warn') {
        metaRow.hidden = !metaRow.hidden;
        e.target.textContent = metaRow.hidden ? 'why?' : 'hide';
      } else {
        host.dispatchEvent(new CustomEvent('bw-toggle', { bubbles: true, composed: true }));
      }
    });
    wrap.querySelector('[data-act="good"]').addEventListener('click', () => sendFeedback('agree', verdict, meta, host));
    wrap.querySelector('[data-act="bad"]').addEventListener('click', () => sendFeedback('overturn', verdict, meta, host));
    return host;
  }

  function escapeHtml(s) {
    return BW.util.esc ? BW.util.esc(s) : String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function sendFeedback(action, verdict, meta, host) {
    // One-shot: a double-press or a page re-render mid-click must not create duplicate memory rows.
    if (host.dataset.bwSent) return;
    host.dataset.bwSent = '1';
    chrome.runtime.sendMessage({
      type: 'bw.feedback',
      payload: {
        hash: null,
        domain: meta.domain || null,
        author: meta.author || null,
        kind: meta.kind || 'other',
        verdictLabel: verdict.label,
        userAction: action,
        snippet: BW.util.truncate(meta.snippet || '', 220)
      }
    }).catch(() => {});
    if (action === 'overturn') host.dispatchEvent(new CustomEvent('bw-overturn', { bubbles: true, composed: true }));
    const good = host.shadowRoot.querySelector('[data-act="good"]');
    const bad = host.shadowRoot.querySelector('[data-act="bad"]');
    const btn = action === 'agree' ? good : bad;
    if (btn) btn.textContent = action === 'agree' ? '👍 noted' : '👎 noted — revealed';
    if (good) good.disabled = true;
    if (bad) bad.disabled = true;
  }

  // mode: 'warn' | 'collapse' | 'hide'
  // contentEls: elements to hide when collapse/hide. anchor: where the banner goes.
  // opts.insertBefore: place the banner directly before this element (inside anchor)
  // instead of at the top — the generic adapter uses it to sit next to a text block.
  BW.ui = {
    attach(anchor, mode, verdict, meta, contentEls, opts) {
      BW.util.log('banner:', mode, '|', (verdict.categories || []).join(','), '|', verdict.reason || '');
      const banner = buildBanner(mode, verdict, meta);
      const before = (opts && opts.insertBefore) || anchor.firstChild;
      anchor.insertBefore(banner, before);
      const show = () => (contentEls || []).forEach((el) => (el.style.display = ''));
      const stow = () => (contentEls || []).forEach((el) => (el.style.display = 'none'));

      if (mode !== 'warn') stow();
      let expanded = mode === 'warn';
      banner.addEventListener('bw-toggle', () => {
        expanded = !expanded;
        expanded ? show() : stow();
        banner.shadowRoot.querySelector('[data-act="toggle"]').textContent = expanded ? 'collapse' : 'expand';
      });
      banner.addEventListener('bw-overturn', () => {
        show();
        banner.remove();
        if (anchor.dataset) anchor.dataset.bwOverturned = '1';
      });
      return banner;
    }
  };
})(globalThis.BW = globalThis.BW || {});
