// Breakwater — HTML → readable text extraction, shared by every environment:
//  - Firefox background pages have DOMParser natively -> fromHtml
//  - Chrome's service worker has no DOM -> offscreen document -> fromHtml (same code)
//  - no DOMParser at all -> fromHtmlFallback (tag stripping)
(function (BW) {
  'use strict';

  BW.extract = {
    fromHtml(html) {
      if (typeof DOMParser === 'undefined') return BW.extract.fromHtmlFallback(html);
      const doc = new DOMParser().parseFromString(String(html), 'text/html');
      // Strip inline event handlers BEFORE parsing — good hygiene on untrusted input, and
      // silences Brave's CSP log about on* attributes in the parsed (inert) document.
      doc.querySelectorAll('[onclick],[onload],[onerror],[onmouseover]').forEach((n) => {
        for (const attr of Array.from(n.attributes)) if (/^on/i.test(attr.name)) n.removeAttribute(attr.name);
      });
      // Strip known-noise subtrees before reading text.
      doc.querySelectorAll('script,style,noscript,svg,nav,header,footer,aside,form,iframe').forEach((n) => n.remove());

      const titleEl = doc.querySelector('title');
      const title = titleEl ? titleEl.textContent.trim() : '';
      const metaDesc = doc.querySelector('meta[name="description"], meta[property="og:description"]');
      const description = metaDesc ? metaDesc.getAttribute('content') || '' : '';

      // Pick the textiest container as the "main" region; fall back to body.
      let best = doc.body;
      let bestScore = 0;
      for (const el of doc.querySelectorAll('main,article,div,section')) {
        const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
        const score = text.length / (1 + el.querySelectorAll('div,section,article').length * 0.6);
        if (score > bestScore && text.length > 200) {
          bestScore = score;
          best = el;
        }
      }
      const text = ((best && best.textContent) || '').replace(/\s+/g, ' ').trim();
      return { title, description, text: text.slice(0, 6000) };
    },

    // Minimal HTML -> text for environments without DOMParser (e.g. MV3 service worker fallback).
    fromHtmlFallback(html) {
      const s = String(html);
      const head = s.slice(0, 8000);
      const title = (head.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
      const desc = (head.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i) ||
        head.match(/<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i) || [])[1] || '';
      const body = s.slice(head.length > 4000 ? 4000 : 0, 400000);
      return {
        title: BW.util.stripHtml(title),
        description: BW.util.stripHtml(desc),
        text: BW.util.truncate(BW.util.stripHtml(body), 5000)
      };
    }
  };
})(globalThis.BW = globalThis.BW || {});
