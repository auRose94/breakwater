// Breakwater — logic smoke tests (node test/smoke.test.js)
// Covers the pure core: policy prompts + verdict parsing, heuristics, settings policy merge.
'use strict';
require('../src/core/util.js');
require('../src/core/heuristics.js');
require('../src/core/policy.js');
require('../src/core/settings.js');
require('../src/core/classifier.js');
require('../src/core/memory.js');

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

console.log('policy:');
const sys = BW.policy.buildSystemPrompt({ mode: 'items', settings: BW.settings.DEFAULTS, lessons: ['Lesson one.'] });
check('system prompt mentions central distinction', /CENTRAL DISTINCTION/.test(sys));
check('system prompt injects lessons', /Lesson one\./.test(sys));
check('system prompt lists all categories', sys.includes('transphobia') && sys.includes('hate_organizing'));
check('system prompt stays compact (budget)', sys.length < 3200, `was ${sys.length} chars`);

const raw = '```json\n{"items":[{"i":0,"label":"collapse","score":0.9,"categories":["transphobia"],"kind":"harassment","reason":"attack"},{"i":1,"label":"allow","score":0.1,"categories":[],"kind":"news","reason":"reporting"}]}\n```';
const parsed = BW.policy.parseVerdicts(raw, 3);
check('parses fenced JSON verdicts', parsed[0].label === 'collapse' && parsed[0].score === 0.9);
check('missing item defaults to allow', parsed[2].label === 'allow' && parsed[2].source === 'llm-missing');

const garbled = 'Sorry, here are the items: {"i":0,"label":"hide","score":1,"categories":["harassment"],"kind":"harassment","reason":"threats"} — hope that helps!';
const parsed2 = BW.policy.parseVerdicts(garbled, 1);
check('recovers verdicts from chatty output', parsed2[0].label === 'hide');

console.log('heuristics:');
check('kiwifarms is hide', BW.heuristics.domainVerdict('https://kiwifarms.net/threads/whatever').label === 'hide');
check('subdomain matching works', BW.heuristics.domainVerdict('https://www.gab.com/someone').label === 'warn');
check('4chan /pol/ path-blocked', BW.heuristics.domainVerdict('https://boards.4chan.org/pol/thread/1').label === 'collapse');
check('4chan other boards untouched', BW.heuristics.domainVerdict('https://boards.4chan.org/g/")' ) === null);
check('unknown domain returns null', BW.heuristics.domainVerdict('https://wikipedia.org') === null);
BW.heuristics.setCustomLists({ block: [{ domain: 'terfwatch.example', why: 'test entry' }], warn: [] });
check('custom list merged', BW.heuristics.domainVerdict('https://terfwatch.example/post').label === 'hide');
check('slur collapses without LLM', BW.heuristics.textVerdict('shut up you tranny').label === 'collapse');
const trig = BW.heuristics.textVerdict('this is just about biological male athletes');
check('dogwhistle escalates to LLM (never acts alone)', !!trig && trig.escalate === true);
check('innocent text returns null', BW.heuristics.textVerdict('I love this community, thank you all') === null);
check('country Niger is not a slur hit', BW.heuristics.textVerdict('relief flights to Niger continue') === null);
check('Nigeria is not a slur hit', BW.heuristics.textVerdict('fieldwork in Nigeria wrapped up') === null);
// Assembled at runtime — the tone rule keeps literal slurs out of fixtures.
const geminated = ['n', 'i', 'g', 'g', 'e', 'r'].join('');
check('geminated slur form still collapses', BW.heuristics.textVerdict('eat dirt ' + geminated).label === 'collapse');
const geminatedLeet = ['n', '1', 'g', 'g', 'a', 's'].join('');
check('leet geminated form still collapses', BW.heuristics.textVerdict('eat dirt ' + geminatedLeet).label === 'collapse');

console.log('policy merge (settings.applyPolicy):');
const D = BW.settings.DEFAULTS;
check('news about hostility never hides', BW.settings.applyPolicy({ label: 'hide', categories: [], kind: 'news' }, D).label === 'warn');
check('transphobia upgraded to collapse', BW.settings.applyPolicy({ label: 'warn', categories: ['transphobia'], kind: 'opinion_attack' }, D).label === 'collapse');
check('hate_organizing upgraded to hide', BW.settings.applyPolicy({ label: 'collapse', categories: ['hate_organizing'], kind: 'hate_organizing' }, D).label === 'hide');
check('category off means allow', BW.settings.applyPolicy({ label: 'hide', categories: ['misogyny'], kind: 'other' }, { ...D, categories: { ...D.categories, misogyny: 'off' } }).label === 'allow');
check('military ad collapsed by default', BW.settings.applyPolicy({ label: 'allow', categories: ['military_recruitment'], kind: 'ad' }, D).label === 'collapse');
check('political fear ad hidden by default', BW.settings.applyPolicy({ label: 'warn', categories: ['fearmongering'], kind: 'ad' }, D).label === 'hide');

console.log('endpoint normalization:');
check('openai bare domain', BW.classifier.normalizeEndpoint('openai', 'https://api.openai.com') === 'https://api.openai.com/v1/chat/completions');
check('openai with /v1', BW.classifier.normalizeEndpoint('openai', 'https://api.openai.com/v1') === 'https://api.openai.com/v1/chat/completions');
check('openai full path passthrough', BW.classifier.normalizeEndpoint('openai', 'https://api.openai.com/v1/chat/completions') === 'https://api.openai.com/v1/chat/completions');
check('ollama local', BW.classifier.normalizeEndpoint('openai', 'http://localhost:11434/v1') === 'http://localhost:11434/v1/chat/completions');
check('anthropic bare', BW.classifier.normalizeEndpoint('anthropic', 'https://api.anthropic.com') === 'https://api.anthropic.com/v1/messages');
check('scheme-less localhost gets http://', BW.classifier.normalizeEndpoint('openai', 'localhost:11434/v1') === 'http://localhost:11434/v1/chat/completions');
check('scheme-less localhost bare port', BW.classifier.normalizeEndpoint('openai', 'localhost:1234') === 'http://localhost:1234/v1/chat/completions');
check('scheme-less 127.0.0.1 gets http://', BW.classifier.normalizeEndpoint('openai', '127.0.0.1:11434/v1') === 'http://127.0.0.1:11434/v1/chat/completions');
check('scheme-less remote host gets https://', BW.classifier.normalizeEndpoint('openai', 'openrouter.ai/api/v1') === 'https://openrouter.ai/api/v1/chat/completions');
check('explicit scheme never second-guessed', BW.classifier.normalizeEndpoint('openai', 'http://box.lan:1234/v1') === 'http://box.lan:1234/v1/chat/completions');

console.log('local engine (warm-up support):');
check('native base strips /v1', BW.classifier.nativeBaseOf('http://localhost:11434/v1') === 'http://localhost:11434');
check('native base handles scheme-less', BW.classifier.nativeBaseOf('localhost:11434/v1') === 'http://localhost:11434');
check('native base on bare host keeps port', BW.classifier.nativeBaseOf('http://127.0.0.1:11500/') === 'http://127.0.0.1:11500');
check('parseKeepAlive 30m', BW.classifier.parseKeepAlive('30m').minutes === 30);
check('parseKeepAlive 2h', BW.classifier.parseKeepAlive('2h').minutes === 120);
check('parseKeepAlive -1 pins forever', BW.classifier.parseKeepAlive('-1').forever === true);
check('parseKeepAlive blank = off', BW.classifier.parseKeepAlive('') === null);
check('parseKeepAlive garbage = off', BW.classifier.parseKeepAlive('banana') === null);
check('parseKeepAlive bare number = minutes', BW.classifier.parseKeepAlive('45').minutes === 45);

console.log('memory dedupe contract:');
const fk = (o) => BW.memory.feedbackKey({ hash: null, domain: null, author: null, verdictLabel: null, userAction: 'agree', snippet: '', ...o });
const k1 = fk({ url: undefined, snippet: 'https://x.example/a' });
check('same url+action+verdict = same key', fk({ snippet: 'https://x.example/a' }) === k1);
check('different action = different key', fk({ userAction: 'overturn', snippet: 'https://x.example/a' }) !== k1);
check('different verdict = different key', fk({ verdictLabel: 'warn', snippet: 'https://x.example/a' }) !== k1);
check('whitespace-only snippet differences collapse', fk({ snippet: '  same  ' }) === fk({ snippet: 'same' }));

console.log('generic page scan (pure layers):');
require('../src/adapters/generic.js');
const sel = BW.generic.selectBlocks;
const blk = (text, extra) => ({ el: null, text, skipZone: false, nested: false, ...extra });
check('min chars floor drops short blocks', sel([blk('too short'), blk('x'.repeat(45))], { minChars: 40 }).length === 1);
check('skip zones are never scanned', sel([blk('x'.repeat(45), { skipZone: true })], { minChars: 40 }).length === 0);
check('innermost wins: nested outer blocks dropped', sel([blk('x'.repeat(45), { nested: true }), blk('y'.repeat(45))], { minChars: 40 }).length === 1);
check('max blocks caps a pass (budget guard)', sel([blk('a'.repeat(45)), blk('b'.repeat(45)), blk('c'.repeat(45))], { minChars: 40, maxBlocks: 2 }).length === 2);
check('document order preserved', sel([blk('a'.repeat(45)), blk('b'.repeat(45))], { minChars: 40 }).map((c) => c.text[0]).join('') === 'ab');
const dom = (domains) => ({ genericScan: { domains } });
check('empty allowlist = every site', BW.generic.domainAllowed(dom([]), 'anything.example') === true);
check('exact domain allowed', BW.generic.domainAllowed(dom(['news.example']), 'news.example') === true);
check('subdomains of allowed domain', BW.generic.domainAllowed(dom(['news.example']), 'm.news.example') === true);
check('www-insensitive', BW.generic.domainAllowed(dom(['news.example']), 'www.NEWS.example') === true);
check('other domains rejected', BW.generic.domainAllowed(dom(['news.example']), 'notnews.example.org') === false);
check('generic adapter off unless sites.generic', BW.adapterGeneric.enabled({ sites: { generic: false } }) === false && BW.adapterGeneric.enabled({ sites: { generic: true } }) === true);

console.log('scan safety gate:');
check('http is scannable', BW.util.isScannableUrl('http://example.com/x') === true);
check('https is scannable', BW.util.isScannableUrl('https://example.com/x') === true);
check('javascript: is rejected', BW.util.isScannableUrl('javascript:void(0)') === false);
check('data: is rejected', BW.util.isScannableUrl('data:text/html,hi') === false);
check('mailto: is rejected', BW.util.isScannableUrl('mailto:someone@example.com') === false);
check('chrome: is rejected', BW.util.isScannableUrl('chrome://settings') === false);
check('empty and null are rejected', BW.util.isScannableUrl('') === false && BW.util.isScannableUrl(null) === false);

// Source-level contract pins: properties that must survive refactors of core.js.
// A scan is an anonymous, GET-only read — it can never act as the user.
console.log('scan privacy contract (source pins):');
const fs = require('fs');
const coreSrc = fs.readFileSync(require('path').join(__dirname, '..', 'src', 'background', 'core.js'), 'utf8');
check('scan fetch omits user credentials', /credentials: 'omit'/.test(coreSrc));
check('scan gate uses the tested pure function', /BW\.util\.isScannableUrl\(url\)/.test(coreSrc));
check('page fetch never POSTs to the scanned site', !/fetchPageText[\s\S]*?method: 'POST'/.test(coreSrc.slice(coreSrc.indexOf('async function fetchPageText'), coreSrc.indexOf('async function extractHtml'))));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
