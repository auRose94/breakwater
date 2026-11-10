// Breakwater — X/Twitter adapter: timeline + replies + promoted posts.
// Promoted posts are classified with kind='ad' so the ad policy applies (political fear ads
// default to hidden; military recruitment defaults to collapsed — both user-tunable).
// NOTE: X redesigns often; selectors are centralized here for one-line fixes.
(function (BW) {
  'use strict';

  const SELECTORS = {
    article: 'article[data-testid="tweet"]',
    text: '[data-testid="tweetText"]',
    author: 'a[href^="/"] span',
    promoted: '[data-testid="placementTracking"]'
  };

  BW.adapterX = {
    id: 'x',

    enabled(settings) {
      return settings.sites.x;
    },

    collect(root) {
      const out = [];
      for (const el of root.querySelectorAll(SELECTORS.article)) {
        if (el.dataset.bw) continue;
        const textEl = el.querySelector(SELECTORS.text);
        const text = BW.util.normText(textEl ? textEl.textContent : '');
        const isAd = !!el.querySelector(SELECTORS.promoted);
        if (!text && !isAd) continue;
        let author = '';
        const authorA = el.querySelector('a[href^="/"][role="link"]');
        if (authorA) author = BW.util.normText(authorA.textContent).split('·')[0];
        out.push({
          id: BW.util.uid(),
          el,
          kind: isAd ? 'ad' : 'post',
          text: text || (isAd ? 'promoted post' : ''),
          author,
          url: location.href
        });
      }
      return out;
    },

    apply(candidate, verdict, settings) {
      const el = candidate.el;
      const mode = verdict.label;
      const meta = {
        domain: 'x.com',
        author: candidate.author,
        kind: candidate.kind,
        snippet: candidate.text
      };
      const contentEls = Array.from(
        el.querySelectorAll('[data-testid="tweetText"], [data-testid="attachments"], img[src^="blob:"], video')
      ).filter(Boolean);
      // Ads: collapse the whole cell so the promoted content doesn't leave a shell.
      if (candidate.kind === 'ad' && (mode === 'hide' || mode === 'collapse')) {
        const cell = el.parentElement && el.parentElement.parentElement ? el.parentElement.parentElement : el;
        BW.ui.attach(cell, mode, verdict, meta, [el]);
        return;
      }
      BW.ui.attach(el, mode, verdict, meta, contentEls.length ? contentEls : [el]);
    }
  };
})(globalThis.BW = globalThis.BW || {});
