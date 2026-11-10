#!/usr/bin/env node
// Breakwater — zero-dependency build for the Firefox package.
// One codebase, two browsers: copies the shared source into dist/breakwater-firefox
// with the Firefox manifest (background page instead of service worker), injecting
// the version from manifest.json so the two can never drift.
//
//   node tools/build.js
//
// Chrome/Brave/Edge/Opera don't need a build — load the repo root unpacked as-is.
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const outDir = path.join(root, 'dist', 'breakwater-firefox');

const chromeManifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const ffManifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.firefox.json'), 'utf8'));
ffManifest.version = chromeManifest.version; // single source of truth

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// Copy the shared tree, skipping Chrome-only bits and non-runtime dirs.
const SKIP = new Set(['dist', 'tools', 'test', 'node_modules', '.git']);
function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}
copyDir(root, outDir);

// Chrome-only files have no meaning in the Firefox package.
for (const p of ['src/background/service-worker.js', 'src/offscreen']) {
  const abs = path.join(outDir, p);
  fs.rmSync(abs, { recursive: true, force: true });
}

fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(ffManifest, null, 2) + '\n');
fs.writeFileSync(path.join(root, 'manifest.firefox.json'), JSON.stringify(ffManifest, null, 2) + '\n');

console.log(`built dist/breakwater-firefox (v${ffManifest.version})`);
console.log('load it via about:debugging#/runtime/this-firefox -> Load Temporary Add-on');
console.log('pick dist/breakwater-firefox/manifest.json');
