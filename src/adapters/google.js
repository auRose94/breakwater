// Breakwater — Google Search adapter: Shinigami-Eyes-style verdict badges on results.
// Domain verdicts come from local memory + the seeded lists; optional LLM lookup for
// unknown domains is OFF by default (saves budget, and a bare domain is a weak signal).
(function (BW) {
  'use strict';

  const DOT = {
    allow: { bg: '#1a7f5a', title: 'Breakwater: OK' },
    warn: { bg: '#e0a800', title: 'Breakwater: caution' },
    collapse: { bg: '#c0392b', title: 'Breakwater: hostile' },
    hide: { bg: '#c0392b', title: 'Breakwater: hostile' }
  };

  BW.adapterGoogle = {
    id: 'google',

    enabled(settings) {
      return settings.sites.google;
    },

    collect(root) {
      const out = [];
      const seen = new Set();
      for (const h3 of root.querySelectorAll('#search h3')) {
        const a = h3.closest('a');
        if (!a || !a.href) continue;
        const container = a.closest('div.g, div[data-hveid]') || a;
        if (container.dataset.bw || seen.has(a.href)) continue;
        seen.add(a.href);
        out.push({
          id: BW.util.uid(),
          el: container,
          anchor: a,
          titleEl: h3,
          kind: 'site',
          text: BW.util.normText(h3.textContent),
          author: '',
          url: a.href
        });
      }
      return out;
    },

    apply(candidate, verdict, settings) {
      const el = candidate.el;
      const dotInfo = DOT[verdict.label] || DOT.warn;
      const dot = document.createElement('span');
      dot.setAttribute('data-bw-dot', '1');
      dot.title = `${dotInfo.title}${verdict.reason ? ' — ' + verdict.reason : ''} [${candidate.url}]`;
      dot.style.cssText = `display:inline-block;width:10px;height:10px;border-radius:50%;background:${dotInfo.bg};margin:0 6px;vertical-align:middle;cursor:help;`;
      const titleEl = candidate.titleEl;
      if (titleEl && titleEl.parentElement) titleEl.parentElement.insertBefore(dot, titleEl);
      if (verdict.label === 'hide' || verdict.label === 'collapse') {
        el.style.borderLeft = '3px solid #c0392b';
        el.style.paddingLeft = '6px';
        el.style.opacity = '0.75';
      } else if (verdict.label === 'warn') {
        el.style.borderLeft = '3px solid #e0a800';
        el.style.paddingLeft = '6px';
      }
    }
  };
})(globalThis.BW = globalThis.BW || {});
