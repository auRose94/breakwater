// Breakwater — YouTube adapter: comments + recommended-video sidebar.
// NOTE: YouTube's DOM drifts; every selector here lives in SELECTORS so fixes are one-line edits.
(function (BW) {
  'use strict';

  const SELECTORS = {
    commentThread: 'ytd-comment-thread',
    commentText: '#content-text',
    commentAuthor: '#author-text',
    recItem: 'ytd-compact-video-renderer, ytd-video-renderer',
    recTitle: '#video-title',
    recLink: 'a#thumbnail'
  };

  BW.adapterYoutube = {
    id: 'youtube',

    enabled(settings) {
      return settings.sites.youtube;
    },

    collect(root) {
      const out = [];

      // Comments
      for (const el of root.querySelectorAll(SELECTORS.commentThread)) {
        if (el.dataset.bw) continue;
        const textEl = el.querySelector(SELECTORS.commentText);
        const authorEl = el.querySelector(SELECTORS.commentAuthor);
        const text = BW.util.normText(textEl ? textEl.textContent : '');
        if (!text) continue;
        out.push({
          id: BW.util.uid(),
          el,
          kind: 'comment',
          text,
          author: BW.util.normText(authorEl ? authorEl.textContent : ''),
          url: location.href
        });
      }

      // Recommendations / search results (sidebar + end-screen cards)
      for (const el of root.querySelectorAll(SELECTORS.recItem)) {
        if (el.dataset.bw) continue;
        const titleEl = el.querySelector(SELECTORS.recTitle);
        const linkEl = el.querySelector(SELECTORS.recLink);
        const title = BW.util.normText(titleEl ? titleEl.textContent : '');
        if (!title) continue;
        const href = linkEl && linkEl.getAttribute('href') ? location.origin + linkEl.getAttribute('href') : '';
        out.push({ id: BW.util.uid(), el, kind: 'post', text: title, author: '', url: href });
      }
      return out;
    },

    apply(candidate, verdict, settings) {
      const mode = verdict.label; // 'warn' | 'collapse' | 'hide'
      const el = candidate.el;
      const meta = {
        domain: 'youtube.com',
        author: candidate.author,
        kind: candidate.kind,
        snippet: candidate.text
      };

      if (candidate.kind === 'comment') {
        // Hide the comment body + its replies; leave the thread slot for the banner.
        const contentEls = [
          el.querySelector(SELECTORS.commentText),
          el.querySelector('ytd-comment-replies-renderer'),
          el.querySelector('#expander')
        ].filter(Boolean);
        BW.ui.attach(el, mode, verdict, meta, contentEls);
        return;
      }

      // Recommendation card: blank the title/thumbnail and show the banner in its place.
      const contentEls = Array.from(el.querySelectorAll('#dismissible, ytd-thumbnail, #video-title')).filter(Boolean);
      BW.ui.attach(el, mode, verdict, meta, contentEls.length ? contentEls : [el]);
    }
  };
})(globalThis.BW = globalThis.BW || {});
