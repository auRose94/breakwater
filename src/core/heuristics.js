// Breakwater — heuristic first pass: free, instant, auditable. The LLM only sees what lands here as unknown.
//
// Design rules baked in:
//  - Domain verdicts are seeds, deliberately small. Community/imported lists are the real source of scale.
//  - Phrase triggers NEVER act alone — they only escalate an item to the LLM.
//  - Explicit slurs collapse directly (low false-positive risk), and the user's 👎 overturns them.
(function (BW) {
  'use strict';

  // Whole-domain verdicts. `why` is shown to the user — every entry must be able to justify itself.
  const BLOCK_DOMAINS = [
    { domain: 'kiwifarms.net', why: 'Documented harassment forum that organizes campaigns against trans people.' },
    { domain: '8kun.top', why: 'Imageboard with documented organized hate and harassment activity.' },
    { domain: '8chan.moe', why: 'Imageboard with documented organized hate and harassment activity.' },
    { domain: 'stormfront.org', why: 'Long-documented white nationalist forum.' },
    { domain: 'dailystormer.name', why: 'Neo-Nazi publication.' },
    { domain: 'amren.com', why: 'White nationalist publication (documented by hate-watch researchers).' },
    { domain: 'vdare.com', why: 'Anti-immigrant hate site (documented by hate-watch researchers).' }
  ];

  const WARN_DOMAINS = [
    { domain: 'gab.com', why: 'Platform with heavy far-right extremist presence; expect hostility.' },
    { domain: 'truthsocial.com', why: 'Platform with heavy far-right presence; expect hostility.' },
    { domain: 'infowars.com', why: 'Conspiracy/fearmongering outlet with long record of targeting groups.' },
    { domain: 'gatewaypundit.com', why: 'Outlet with a record of pushing conspiracy and anti-minority fear content.' },
    { domain: 'thepostmillennial.com', why: 'Outlet with heavy anti-trans campaigning coverage.' },
    { domain: 'reduxx.ai', why: 'Outlet focused on anti-trans coverage.' },
    { domain: 'breitbart.com', why: 'Outlet with a record of inflammatory anti-minority coverage.' },
    { domain: 'dailywire.com', why: 'Outlet with a record of anti-trans and culture-war fear content.' }
  ];

  // Path-scoped patterns (blocked only on the specific path, not the whole site).
  const BLOCK_PATTERNS = [
    { re: /^https?:\/\/(boards\.)?4chan\.org\/pol(\/|$)/i, why: '4chan /pol/ — documented haven for organized hate.' },
    { re: /^https?:\/\/(boards\.)?4chan\.org\/b(\/|$)/i, why: '4chan /b/ — harassment board.' }
  ];

  // Explicit slurs / dehumanizing terms -> collapse WITHOUT an LLM call. Feedback can overturn.
  // The n-word forms require the geminated "gg" — a single-g match would also catch
  // the country "Niger", and news about it must never be collapsed.
  const SLUR_RE = /\b(tr[a@]nn?y|troons?\b|shemales?\b|f[a4]gg?o?t?s?\b|retards?\b|kikes?\b|n[i1]gg[ae]r?s?\b|trannies)\b/i;

  // Phrase triggers -> escalate to LLM only. Never act on these alone; context decides.
  const TRIGGER_RE = /\b(groomer|grooming|biological (male|female|man|woman)|gender ideolog(y|ist|s)|autogynephilia|rapid[- ]onset gender dysphoria|rogd|surgical mutilation|chemical castration|men in (women'?s?|female) (sports|bathrooms?|spaces)|protect women'?s? sports|transing|social contagion|mental illness.{0,30}(trans|gender))\b/i;

  // User/community lists imported via the options page (stored in chrome.storage, loaded by the SW).
  const custom = { block: [], warn: [] };

  function setCustomLists(lists) {
    custom.block = Array.isArray(lists && lists.block) ? lists.block : [];
    custom.warn = Array.isArray(lists && lists.warn) ? lists.warn : [];
  }

  function matchDomain(list, host) {
    for (const d of list) {
      if (d.domain && (host === d.domain || host.endsWith('.' + d.domain))) return d;
    }
    return null;
  }

  function domainVerdict(url) {
    const host = BW.util.hostnameOf(url);
    if (!host) return null;
    const blockHit = matchDomain(BLOCK_DOMAINS.concat(custom.block), host);
    if (blockHit) return { label: 'hide', categories: ['hate_organizing'], kind: 'site', reason: blockHit.why || 'On your block list.', source: 'heuristic' };
    const warnHit = matchDomain(WARN_DOMAINS.concat(custom.warn), host);
    if (warnHit) return { label: 'warn', categories: ['fearmongering'], kind: 'site', reason: warnHit.why || 'On your warn list.', source: 'heuristic' };
    for (const p of BLOCK_PATTERNS) {
      if (p.re.test(url)) return { label: 'collapse', categories: ['hate_organizing'], kind: 'site', reason: p.why, source: 'heuristic' };
    }
    return null;
  }

  function textVerdict(text) {
    const t = text || '';
    if (SLUR_RE.test(t)) {
      return { label: 'collapse', categories: ['harassment'], kind: 'other', reason: 'Contains a slur.', source: 'heuristic' };
    }
    if (TRIGGER_RE.test(t)) {
      // Not a verdict — a flag for the LLM to look at carefully.
      return { escalate: true, source: 'heuristic' };
    }
    return null;
  }

  BW.heuristics = {
    domainVerdict,
    textVerdict,
    setCustomLists,
    lists: { BLOCK_DOMAINS, WARN_DOMAINS, BLOCK_PATTERNS }
  };
})(globalThis.BW = globalThis.BW || {});
