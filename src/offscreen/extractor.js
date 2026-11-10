// Breakwater — offscreen document: the only extension context with DOMParser in MV3.
// Receives fetched HTML from the service worker, returns readable text.
(function () {
  'use strict';

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== 'bw.extract') return false;
    try {
      sendResponse({
        type: 'bw.extracted',
        requestId: msg.requestId,
        data: extract(msg.html || '')
      });
    } catch (e) {
      sendResponse({ type: 'bw.extracted', requestId: msg.requestId, error: e.message });
    }
    return false;
  });

  function extract(html) {
    // Strip inline event handlers BEFORE parsing — good hygiene on untrusted input, and
    // silences Brave's CSP log about on* attributes in the parsed (inert) document.
    const safe = String(html).replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    const doc = new DOMParser().parseFromString(safe, 'text/html');
    // Strip known-noise subtrees before reading text.
    doc.querySelectorAll('script,style,noscript,svg,nav,header,footer,aside,form,iframe').forEach((n) => n.remove());

    const title = doc.querySelector('title') ? doc.querySelector('title').textContent.trim() : '';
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
  }
})();
