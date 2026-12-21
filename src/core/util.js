// Breakwater — shared utilities. Classic script, extension-wide via global BW namespace.
(function (BW) {
  'use strict';

  BW.util = {
    // Debug channel: logs unless BW._debug === false (set from settings.debug in content/main.js).
    log(...args) {
      if (BW._debug === false) return;
      try {
        console.log('%c🛡 Breakwater', 'color:#3aa981;font-weight:700', ...args);
      } catch {
        /* logging must never break the page */
      }
    },

    async sha256(str) {
      const data = new TextEncoder().encode(str);
      const digest = await crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    },

    normText(s) {
      return (s || '').replace(/\s+/g, ' ').trim();
    },

    truncate(s, n) {
      s = BW.util.normText(s);
      return s.length > n ? s.slice(0, n - 1) + '…' : s;
    },

    // Pure scan gate: only plain http(s) URLs may enter the scan pipeline. javascript:,
    // data:, mailto:, chrome:, file: etc. are rejected before any fetch happens.
    // Locked by test/smoke.test.js ("scan safety gate").
    isScannableUrl(url) {
      return /^https?:\/\//i.test(String(url || ''));
    },

    hostnameOf(url) {
      try {
        return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
      } catch {
        return '';
      }
    },

    debounce(fn, ms) {
      let t;
      return (...args) => {
        clearTimeout(t);
        t = setTimeout(() => fn(...args), ms);
      };
    },

    clamp(n, lo, hi) {
      return Math.min(hi, Math.max(lo, n));
    },

    todayKey() {
      return new Date().toISOString().slice(0, 10);
    },

    uid() {
      return crypto.randomUUID ? crypto.randomUUID() : 'id-' + Math.random().toString(36).slice(2);
    },

    // Minimal HTML -> text for environments without DOMParser (e.g. MV3 service worker fallback).
    stripHtml(html) {
      return BW.util.normText(
        String(html)
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/g, ' ')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
      );
    }
  };
})(globalThis.BW = globalThis.BW || {});
