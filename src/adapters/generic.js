// Breakwater — generic page-scan adapter ("hybrid mode"): the page's own rendered text,
// block by block, as the user sees it — no per-site selectors, no link fetching. Blocks
// flow through the same heuristics -> LLM pipeline as the tuned adapters, so the
// news-vs-attack contract (applyPolicy) and every banner affordance apply here too.
// Opt-in via settings.sites.generic; infinite scroll works through the scanner's
// MutationObserver — new content is collected as it loads.
(function (BW) {
  'use strict';

  // The DOM phase gathers mechanical facts; ALL decisions (thresholds, caps, zone and
  // nesting rules) live in selectBlocks — pure and unit-tested in test/smoke.test.js.
  const BROAD_SELECTOR =
    'p, li, blockquote, pre, td, th, dd, dt, figcaption, h1, h2, h3, h4, h5, h6, div, section, article, main, aside, span';

  const SKIP_ZONE = [
    'nav', 'form', 'script', 'style', 'noscript', 'svg', 'canvas', 'iframe', 'select',
    '[role="navigation"]', '[role="form"]', '[role="banner"]', '[role="contentinfo"]',
    '[role="search"]', '[aria-hidden="true"]', '[data-bw-banner]', '[contenteditable]',
    'input', 'textarea', 'button'
  ].join(', ');

  // The element's OWN direct text (not its descendants') — this is what makes nested
  // containers fall out naturally: a <div> wrapping paragraphs has almost no direct text.
  function ownText(el) {
    let t = '';
    for (const n of el.childNodes) if (n.nodeType === 3) t += n.nodeValue;
    return BW.util.normText(t);
  }

  // Pure decision layer. cands: [{el, text, skipZone, nested}] in document order.
  function selectBlocks(cands, opts) {
    const minChars = (opts && opts.minChars) || 40;
    const maxBlocks = (opts && opts.maxBlocks) || 60;
    const out = [];
    for (const c of cands || []) {
      if (out.length >= maxBlocks) break;
      if (!c || c.skipZone || c.nested) continue;
      if (typeof c.text !== 'string' || c.text.length < minChars) continue;
      out.push(c);
    }
    return out;
  }

  // Pure: empty allowlist = every site; otherwise exact/subdomain match, www-insensitive.
  function domainAllowed(settings, hostname) {
    const host = String(hostname || '').toLowerCase().replace(/^www\./, '');
    if (!host) return false;
    const list = ((settings && settings.genericScan) || {}).domains;
    if (!Array.isArray(list) || !list.length) return true;
    return list.some((d) => {
      const dom = String(d || '').toLowerCase().replace(/^www\./, '');
      return !!dom && (host === dom || host.endsWith('.' + dom));
    });
  }

  BW.generic = { selectBlocks, domainAllowed };

  BW.adapterGeneric = {
    id: 'generic',

    enabled(settings) {
      return !!(settings && settings.sites && settings.sites.generic);
    },

    collect(root) {
      const s = BW._settings || {};
      const g = s.genericScan || {};
      const minChars = Number(g.minChars) || 40;
      const maxBlocks = Number(g.maxBlocks) || 60;

      // 1. Mechanical: elements whose own direct text clears the floor, are actually
      //    visible, and are not inside an already-processed BW block.
      const texts = new Map();
      for (const el of root.querySelectorAll(BROAD_SELECTOR)) {
        const t = ownText(el);
        if (t.length < minChars) continue;
        if (el.dataset && (el.dataset.bw || el.closest('[data-bw]'))) continue;
        if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) continue;
        texts.set(el, t);
      }

      // 2. Mechanical: innermost wins — an outer block containing qualifying inner
      //    blocks would swallow their banners, so drop the outer one.
      const nested = new Set();
      for (const el of texts.keys()) {
        for (let p = el.parentElement; p; p = p.parentElement) {
          if (texts.has(p)) nested.add(p);
        }
      }

      // 3. Facts out, decisions in (pure, tested).
      const cands = [];
      for (const [el, t] of texts) {
        cands.push({ el, text: t, skipZone: !!el.closest(SKIP_ZONE), nested: nested.has(el) });
      }

      return selectBlocks(cands, { minChars, maxBlocks }).map((c) => ({
        id: BW.util.uid(),
        el: c.el,
        kind: 'other',
        text: c.text,
        author: '',
        url: location.href
      }));
    },

    apply(candidate, verdict) {
      const el = candidate.el;
      const parent = el.parentElement;
      if (!parent) return;
      const meta = {
        domain: BW.util.hostnameOf(location.href),
        author: '',
        kind: 'other',
        snippet: candidate.text
      };
      // Banner lands directly above the offending block; the block is what gets
      // collapsed/hidden (and restored by expand / 👎).
      BW.ui.attach(parent, verdict.label, verdict, meta, [el], { insertBefore: el });
    }
  };
})(globalThis.BW = globalThis.BW || {});