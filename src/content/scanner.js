// Breakwater — the DOM scanner engine. MutationObserver -> adapter.collect() -> batched
// classify -> adapter.apply(). Skips anything the user already overturned this session.
(function (BW) {
  'use strict';

  BW.scanner = {
    start(adapter, settings) {
      if (BW._started || !adapter) return;
      BW._started = true;
      BW._settings = settings;
      const root = document.body || document.documentElement;
      if (!root) return;
      const tick = BW.util.debounce(() => BW.scanner._collect(adapter), 350);
      new MutationObserver(tick).observe(root, { childList: true, subtree: true });
      BW.scanner._collect(adapter);
    },

    _collect(adapter) {
      const settings = BW._settings;
      if (!settings || settings.paused) return;
      let candidates;
      try {
        candidates = adapter.collect(document);
      } catch (e) {
        BW.util.log(adapter.id + ': collect failed (DOM shape changed?):', e && e.message);
        return; // DOM shape changed under us — try again on the next mutation.
      }
      const fresh = candidates.filter((c) => c && c.el && c.el.dataset && !c.el.dataset.bw && !c.el.dataset.bwOverturned);
      if (!fresh.length) return;
      BW.util.log(`${adapter.id}: scanning ${fresh.length} new item(s)`);
      for (const c of fresh) c.el.dataset.bw = 'pending';

      const payload = fresh.map((c) => ({
        id: c.id,
        kind: c.kind,
        text: c.text || '',
        author: c.author || '',
        url: c.url || ''
      }));

      // If the request fails, un-mark the batch so the next mutation retries them —
      // a stranded 'pending' would mean those items are never filtered again this page.
      const releasePending = () => {
        for (const c of fresh) {
          if (c.el.isConnected && c.el.dataset.bw === 'pending') delete c.el.dataset.bw;
        }
      };

      chrome.runtime
        .sendMessage({ type: 'bw.classify', items: payload })
        .then((res) => {
          if (!res || !res.ok || !res.data) {
            BW.util.log('classify request failed:', res && res.error);
            releasePending();
            return;
          }
          const counts = { allow: 0, warn: 0, collapse: 0, hide: 0 };
          for (const c of fresh) {
            const verdict = res.data.results[c.id];
            if (!c.el.isConnected) continue;
            if (!verdict || verdict.label === 'allow') {
              counts.allow++;
              c.el.dataset.bw = 'done';
              continue;
            }
            counts[verdict.label] = (counts[verdict.label] || 0) + 1;
            try {
              adapter.apply(c, verdict, settings);
            } catch (e) {
              BW.util.log('apply failed on', c.kind, ':', e && e.message);
            }
            c.el.dataset.bw = 'done';
          }
          BW.util.log(
            `verdicts — ${counts.allow} allow, ${counts.warn} warn, ${counts.collapse} collapse, ${counts.hide} hide`
          );
        })
        .catch((e) => {
          BW.util.log('classify request failed:', e && e.message);
          releasePending();
        });
    }
  };
})(globalThis.BW = globalThis.BW || {});
