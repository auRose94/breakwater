// Breakwater — settings (defaults, load/save via chrome.storage.local).
(function (BW) {
  'use strict';

  const DEFAULTS = {
    paused: false,
    // Per-site enable switches. facebook/tiktok arrive later (adapters are stubs today).
    // generic = opt-in page-text scanning of any site (see genericScan below).
    sites: { youtube: true, x: true, google: true, facebook: false, tiktok: false, generic: false },
    // Generic page scan: reads the page's own visible text, block by block, as the user
    // sees it. domains: empty allowlist = every site; non-empty = only those (www/subdomains ok).
    // minChars/maxBlocks are the budget guards for endless feeds.
    genericScan: { minChars: 40, maxBlocks: 60, domains: [] },
    providers: [], // [{id, type:'openai'|'anthropic', label, baseUrl, apiKey, model}]
    activeProviderId: null,
    // Rough daily cap on characters sent to the classifier API (cost guard). Heuristics still run when exceeded.
    budgetCharsPerDay: 300000,
    // Category -> default action when the classifier flags it.
    // off = ignore | warn = show with header | collapse = hidden, expandable | hide = replaced with placeholder
    categories: {
      transphobia: 'collapse',
      homophobia: 'collapse',
      islamophobia: 'collapse',
      antisemitism: 'collapse',
      racism: 'collapse',
      xenophobia: 'collapse',
      misogyny: 'warn',
      anti_left: 'warn',
      ableism: 'collapse',
      harassment: 'hide',
      hate_organizing: 'hide',
      fearmongering: 'warn'
    },
    ads: {
      politicalFearmongering: 'hide', // us-vs-them / minority-targeting political ads
      militaryRecruitment: 'collapse' // military ads default to collapsed, not deleted
    },
    newsMode: 'warn', // how to treat heavy-but-legitimate news ABOUT hostility: allow | warn
    llmDomainLookup: false, // classify bare domains in Google results via LLM (uses budget)
    debug: true, // [Breakwater] console logging on content pages — flip off in settings once we're stable
    firstRun: true
  };

  BW.settings = {
    DEFAULTS,

    async load() {
      const stored = await chrome.storage.local.get('settings');
      return BW.settings.merge(DEFAULTS, stored.settings || {});
    },

    async save(settings) {
      await chrome.storage.local.set({ settings });
      return settings;
    },

    async patch(partial) {
      const current = await BW.settings.load();
      const next = BW.settings.merge(current, partial);
      await BW.settings.save(next);
      return next;
    },

    // Shallow-merge for top level + one level deep for known nested maps.
    merge(base, over) {
      const out = { ...base };
      for (const [k, v] of Object.entries(over || {})) {
        if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
          out[k] = { ...base[k], ...v };
        } else {
          out[k] = v;
        }
      }
      return out;
    },

    activeProvider(settings) {
      return (settings.providers || []).find((p) => p.id === settings.activeProviderId) || null;
    },

    // Severity rank for merging classifier labels with per-category user policy.
    rank(label) {
      return { allow: 0, warn: 1, collapse: 2, hide: 3 }[label] ?? 0;
    },

    // Apply the user's per-category policy on top of a raw classifier verdict.
    applyPolicy(verdict, settings) {
      let label = verdict.label || 'allow';
      if (verdict.kind === 'ad') {
        // Ads obey the ad policy rather than the per-category matrix.
        const adPol = verdict.categories && verdict.categories.some((c) => c === 'military_recruitment')
          ? settings.ads.militaryRecruitment
          : settings.ads.politicalFearmongering;
        if (BW.settings.rank(adPol) > BW.settings.rank(label)) label = adPol;
        if (adPol === 'allow') return { ...verdict, label: 'allow', effectiveLabel: 'allow' };
      }
      if (verdict.kind === 'news') {
        // Heavy news is governed by newsMode and is NEVER deleted, whatever the model says.
        if (BW.settings.rank(settings.newsMode) < BW.settings.rank(label)) {
          label = settings.newsMode === 'hide' ? 'warn' : settings.newsMode;
        }
      }
      for (const cat of verdict.categories || []) {
        const pol = (settings.categories || {})[cat];
        if (!pol) continue;
        if (pol === 'off') return { ...verdict, label: 'allow', effectiveLabel: 'allow' };
        if (BW.settings.rank(pol) > BW.settings.rank(label)) label = pol;
      }
      return { ...verdict, label, effectiveLabel: label };
    }
  };
})(globalThis.BW = globalThis.BW || {});
