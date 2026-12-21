// Breakwater — settings layer regression test (node test/settings.test.js)
// Locks the v0.1.1 contract: bw.setSettings / patch() return THE settings object,
// never an envelope. The v0.1.0 bug: options.js assigned the reply of
// `bw.setSettings` (which was `{settings:…}`) directly to its `settings` variable,
// so settings.providers became undefined and every provider button threw.
'use strict';

// Minimal mock of the chrome.storage.local surface that settings.js touches.
const mem = new Map();
globalThis.chrome = {
  storage: {
    local: {
      async get(key) {
        return { [key]: mem.get(key) };
      },
      async set(obj) {
        for (const [k, v] of Object.entries(obj)) mem.set(k, v);
      }
    }
  }
};

require('../src/core/settings.js');
const BW = globalThis.BW;

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  ✓ ' + name);
  } else {
    fail++;
    console.log('  ✗ ' + name + (extra ? ' — ' + extra : ''));
  }
}

(async () => {
  console.log('settings layer:');

  const s1 = await BW.settings.load();
  check('load returns settings object with providers array', Array.isArray(s1.providers));
  check('load includes defaults (categories, ads)', !!(s1.categories && s1.ads));
  check('firstRun defaults true', s1.firstRun === true);
  check('generic page scan off by default', s1.sites.generic === false && s1.genericScan.minChars === 40 && Array.isArray(s1.genericScan.domains));

  // The exact call the options page boot makes on a fresh install:
  const s2 = await BW.settings.patch({ firstRun: false });
  check('patch returns THE settings object (not {settings:…})', !s2.settings && s2.firstRun === false);
  check('patch preserved providers', Array.isArray(s2.providers));
  check('patch preserved category matrix', !!(s2.categories && s2.categories.transphobia === 'collapse'));

  const s3 = await BW.settings.patch({
    providers: [{ id: 'p1', type: 'openai', baseUrl: 'http://x/v1', apiKey: 'k', model: 'm' }],
    activeProviderId: 'p1'
  });
  check('providers replace wholesale', s3.providers.length === 1 && s3.activeProviderId === 'p1');
  check('activeProvider finds it', BW.settings.activeProvider(s3) && BW.settings.activeProvider(s3).id === 'p1');
  check('patch merges one level deep (ads kept)', !!(s3.ads && s3.ads.politicalFearmongering));

  const s4 = await BW.settings.load();
  check('patch persisted to storage', s4.providers.length === 1 && s4.firstRun === false);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('test crashed:', e);
  process.exit(1);
});
