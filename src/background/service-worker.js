// Breakwater — CHROME/CHROMIUM entry point (service worker).
// All logic lives in src/background/core.js (shared with Firefox's background page,
// which loads the same core files through manifest.background.scripts instead).
importScripts(
  '../core/util.js',
  '../core/extract.js',
  '../core/settings.js',
  '../core/heuristics.js',
  '../core/policy.js',
  '../core/memory.js',
  '../core/classifier.js',
  'core.js'
);
