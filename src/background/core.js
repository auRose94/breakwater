// Breakwater — shared background logic (ONE file, TWO browsers).
// Chrome/Chromium: loaded via importScripts from service-worker.js (MV3 service worker).
// Firefox: loaded via manifest.background.scripts into the background page — no
// importScripts needed, DOMParser is native, and chrome.offscreen is simply never
// touched (extractHtml routes around it when DOMParser exists).

// ---- install ------------------------------------------------------------------
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'bw-scan-link',
    title: 'Breakwater: scan this link',
    contexts: ['link']
  });
  chrome.contextMenus.create({
    id: 'bw-scan-page',
    title: 'Breakwater: scan this page',
    contexts: ['page']
  });
  scheduleKeepAlive().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  scheduleKeepAlive().catch(() => {});
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'bw-keepalive') {
    warmupModel().catch((e) => BW.util.log('keepalive warmup failed:', e.message));
  }
});

// ---- local engine: warm-up + keep-loaded ---------------------------------------
// Ollama unloads a model after ~5 idle minutes by default, so the FIRST classification
// of a session eats the model-load time. With a keepAlive duration set on the provider,
// we warm the model up immediately and pin it by re-warming on an alarm at half the
// keep-alive period. Works with Ollama's native API; other engines fall back to a
// tiny OpenAI-style request (which triggers their JIT loader).
async function warmupModel(cfg) {
  const settings = await BW.settings.load();
  const provider = cfg || BW.settings.activeProvider(settings);
  if (!provider || provider.type !== 'openai' || !provider.model) throw new Error('configure an OpenAI-compatible provider first');
  const base = BW.classifier.nativeBaseOf(provider.baseUrl);
  const keepAlive = provider.keepAlive || '5m';

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 120000); // model load can take a while
    const res = await fetch(base + '/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: provider.model, prompt: '', stream: false, keep_alive: keepAlive }),
      signal: ctrl.signal
    });
    clearTimeout(timer);
    if (res.ok) return { ok: true, via: 'ollama native', model: provider.model, keepAlive };
    if (res.status !== 404) throw new Error(`engine responded ${res.status}`);
  } catch (e) {
    // The engine answered with a real HTTP error → don't mask it.
    if (/engine responded/.test(String(e.message))) throw e;
    // 404 or unreachable native API → not Ollama-shaped; fall through to the generic path.
  }
  await BW.classifier.callOpenAI(provider, 'Reply with the single word: ok.', 'ping', 5);
  return { ok: true, via: 'openai micro-request', model: provider.model, keepAlive: 'engine default' };
}

async function modelStatus(cfg) {
  const settings = await BW.settings.load();
  const provider = cfg || BW.settings.activeProvider(settings);
  if (!provider) throw new Error('no provider configured');
  const base = BW.classifier.nativeBaseOf(provider.baseUrl);
  try {
    const res = await fetch(base + '/api/ps');
    if (!res.ok) return { supported: false };
    const data = await res.json();
    const models = (data.models || []).map((m) => m.name || m.model).filter(Boolean);
    const loaded = models.some((n) => n === provider.model || n.startsWith(provider.model + ':') || provider.model.startsWith(n + ':'));
    return { supported: true, loaded, models };
  } catch {
    return { supported: false };
  }
}

async function scheduleKeepAlive() {
  const settings = await BW.settings.load();
  const provider = BW.settings.activeProvider(settings);
  const parsed = provider && provider.type === 'openai' ? BW.classifier.parseKeepAlive(provider.keepAlive) : null;
  if (!parsed) {
    // Not every browser returns a promise from alarms.clear — guard the call, not just the result.
    try {
      const cleared = chrome.alarms.clear('bw-keepalive');
      if (cleared && typeof cleared.catch === 'function') await cleared.catch(() => {});
    } catch {
      /* clearing is best-effort */
    }
    return null;
  }
  // Pinned models need no refreshing, just one warm-up; otherwise ping at half the TTL.
  const period = parsed.forever ? 360 : Math.max(1, Math.floor(parsed.minutes / 2));
  chrome.alarms.create('bw-keepalive', { periodInMinutes: period });
  warmupModel().catch((e) => BW.util.log('warmup failed:', e.message));
  return { periodMinutes: period, forever: parsed.forever };
}

// ---- message router --------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((e) => sendResponse({ ok: false, error: e.message }));
  return true; // async
});

async function handleMessage(msg, sender) {
  switch (msg.type) {
    case 'bw.classify':
      return classifyRequest(msg.items);

    case 'bw.feedback': {
      const p = msg.payload || {};
      // Scan-derived feedback arrives with the URL; pin it to the scan cache's hash so
      // dedupe and the verdict cache agree on identity.
      if (!p.hash && p.url) p.hash = await BW.util.sha256(p.url);
      return BW.memory.addFeedback(p);
    }

    case 'bw.scanUrl':
      return scanUrl(msg.url);

    case 'bw.scanUrlStream': {
      // Progress flows over the bw-scan:<scanId> port; this reply just confirms the start.
      runScan(msg.url, msg.scanId).catch(() => {});
      return { started: true };
    }

    case 'bw.blockSite':
      return blockSite(msg.url, msg.why);

    case 'bw.memoryStats':
      return BW.memory.memoryStats();

    case 'bw.dedupeMemory':
      return BW.memory.dedupeFeedback();

    case 'bw.getConfig': {
      const settings = await BW.settings.load();
      return { settings, budget: await BW.classifier.budgetState(settings) };
    }

    case 'bw.getLists': {
      await ensureCustomLists();
      return {
        block: BW.heuristics.lists.BLOCK_DOMAINS.concat(customLists.block),
        warn: BW.heuristics.lists.WARN_DOMAINS.concat(customLists.warn)
      };
    }

    case 'bw.setSettings': {
      // Return the settings object itself (not an envelope) — callers assign this reply directly.
      const next = await BW.settings.patch(msg.patch);
      scheduleKeepAlive().catch(() => {}); // provider may have changed
      return next;
    }

    case 'bw.warmup':
      return warmupModel(msg.cfg);

    case 'bw.modelStatus':
      return modelStatus(msg.cfg);

    case 'bw.memoryExport':
      return BW.memory.exportAll();

    case 'bw.memoryImport':
      await BW.memory.importAll(msg.data);
      return { imported: true };

    case 'bw.memoryWipe':
      await BW.memory.wipe();
      return { wiped: true };

    case 'bw.recentFeedback':
      return BW.memory.recentFeedback(msg.limit || 50);

    case 'bw.distill': {
      const settings = await BW.settings.load();
      const events = await BW.memory.recentFeedback(60);
      if (!events.length) return { lessons: await BW.memory.getLessons(12), note: 'no feedback events yet' };
      const provider = BW.settings.activeProvider(settings);
      if (!provider) throw new Error('connect a provider first');
      const raw =
        provider.type === 'anthropic'
          ? await BW.classifier.callAnthropic(provider, 'You distill content-filter feedback into durable lessons.', BW.policy.buildDistillPrompt(events), 600)
          : await BW.classifier.callOpenAI(provider, 'You distill content-filter feedback into durable lessons.', BW.policy.buildDistillPrompt(events), 600);
      // Pull the lessons array out of the raw JSON ourselves (parseVerdicts is item-shaped).
      const m = (raw || '').match(/\{[\s\S]*\}/);
      let lessons = [];
      if (m) {
        try {
          lessons = (JSON.parse(m[0]).lessons || []).filter((l) => typeof l === 'string').slice(0, 10);
        } catch {
          /* fall through with empty */
        }
      }
      if (lessons.length) await BW.memory.replaceLessons(lessons);
      return { lessons: await BW.memory.getLessons(12), note: lessons.length ? 'memory distilled' : 'model returned no lessons; memory unchanged' };
    }

    case 'bw.testProvider': {
      const settings = await BW.settings.load();
      const cfg = msg.cfg || BW.settings.activeProvider(settings);
      if (!cfg) throw new Error('no provider configured');
      const system = BW.policy.buildSystemPrompt({ mode: 'items', settings, lessons: [] });
      const user = BW.policy.buildItemsPrompt([
        { kind: 'comment', text: msg.sample || 'This is a harmless test sentence about everyday life.' }
      ]);
      const raw =
        cfg.type === 'anthropic'
          ? await BW.classifier.callAnthropic(cfg, system, user, 300)
          : await BW.classifier.callOpenAI(cfg, system, user, 300);
      return BW.policy.parseVerdicts(raw, 1)[0];
    }

    default:
      throw new Error('unknown message type: ' + (msg && msg.type));
  }
}

async function classifyRequest(items) {
  await ensureCustomLists();
  const settings = await BW.settings.load();
  if (!Array.isArray(items)) return { results: {} };
  const map = await BW.classifier.classify(items, settings);
  const results = {};
  for (const [id, verdict] of map) results[id] = verdict;
  await bumpStats(map);
  return { results };
}

async function bumpStats(map) {
  const { stats } = await chrome.storage.local.get('stats');
  const today = BW.util.todayKey();
  const row = stats && stats.date === today ? stats : { date: today, warned: 0, collapsed: 0, hidden: 0 };
  for (const v of map.values()) {
    if (v.label === 'warn') row.warned += 1;
    else if (v.label === 'collapse') row.collapsed += 1;
    else if (v.label === 'hide') row.hidden += 1;
  }
  await chrome.storage.local.set({ stats: row });
}

// ---- link scanning -------------------------------------------------------------
const SCAN_CACHE_PREFIX = 'scan:';

// Custom block/warn lists from the options page, merged into heuristics at classify time.
let customLists = { block: [], warn: [] };
let customListsLoaded = null;

async function ensureCustomLists() {
  if (!customListsLoaded) {
    customListsLoaded = chrome.storage.local
      .get('customLists')
      .then(({ customLists: cl }) => {
        customLists = cl || { block: [], warn: [] };
        BW.heuristics.setCustomLists(customLists);
      })
      .catch(() => {
        // A failed read must not poison the cache — retry on the next classify.
        customListsLoaded = null;
      });
  }
  await customListsLoaded;
}

// Options saves custom lists straight to chrome.storage — without this listener the
// worker keeps serving stale lists until it restarts (forever on Firefox's background page).
if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.customLists) return;
    const cl = changes.customLists.newValue || { block: [], warn: [] };
    customLists = cl;
    customListsLoaded = Promise.resolve();
    BW.heuristics.setCustomLists(cl);
  });
}

// Block an entire domain: adds to the user's block list (shown in Settings → lists),
// updates the in-memory heuristics, and caches a hostile verdict for the scanned URL.
async function blockSite(url, why) {
  const domain = BW.util.hostnameOf(url);
  if (!domain) throw new Error('could not find a domain for that link');
  await ensureCustomLists();
  if (customLists.block.some((d) => d.domain === domain)) {
    return { domain, alreadyBlocked: true };
  }
  customLists.block.push({ domain, why: why || `Blocked manually on ${BW.util.todayKey()}` });
  await chrome.storage.local.set({ customLists });
  BW.heuristics.setCustomLists(customLists);
  const hash = await BW.util.sha256(url);
  BW.memory
    .putVerdict(
      hash,
      { label: 'hide', score: 1, categories: ['site_block'], kind: 'site', reason: `You blocked ${domain}.`, source: 'feedback' },
      { source: 'feedback' }
    )
    .catch((e) => BW.util.log('verdict cache write failed:', e && e.message));
  return { domain, blocked: true };
}

async function scanUrl(url, onStage) {
  if (!/^https?:\/\//i.test(url || '')) throw new Error('only http(s) links can be scanned');
  await ensureCustomLists();
  const stage = (s, d) => onStage && onStage(s, d);

  // 1. cache
  stage('checking memory');
  const hash = await BW.util.sha256(url);
  const cached = await BW.memory.getVerdicts([hash]);
  if (cached[hash]) {
    stage('memory hit');
    return { ...cached[hash], url, cached: true };
  }

  // 2. heuristics on the domain
  const hv = BW.heuristics.domainVerdict(url);
  if (hv) {
    stage('list match');
    BW.memory.putVerdict(hash, hv, { source: 'heuristic' }).catch(() => {});
    return { ...hv, url, cached: false };
  }

  // 3. fetch + extract + classify
  stage('fetching page');
  const extracted = await fetchPageText(url, 4, stage);
  const settings = await BW.settings.load();
  const provider = BW.settings.activeProvider(settings);
  stage('asking model', provider ? provider.model : 'no provider configured');
  const map = await BW.classifier.classify(
    [{ id: 'site', kind: 'site', text: `${extracted.title}\n\n${extracted.description}\n\n${extracted.text}`, url }],
    settings
  );
  const verdict = map.get('site') || { label: 'allow', score: 0, categories: [], kind: 'site', reason: 'unclassified', source: 'llm' };
  // Failure verdicts (provider error, no provider, budget) are NOT verdicts — don't cache them.
  if (verdict.source !== 'error' && verdict.source !== 'none') {
    BW.memory.putVerdict(hash, verdict, { source: 'llm' }).catch(() => {});
  }
  stage('done');
  return { ...verdict, url, title: extracted.title, cached: false };
}

async function fetchPageText(url, redirectsLeft = 4, onStage) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  let res;
  try {
    res = await fetch(url, { signal: ctrl.signal, redirect: 'follow', credentials: 'omit' });
  } catch (e) {
    clearTimeout(timer);
    throw new Error('could not fetch page: ' + e.message);
  }
  clearTimeout(timer);

  const ct = res.headers.get('content-type') || '';
  if (!/text\/html|text\/plain|application\/xhtml/i.test(ct)) {
    return { title: '', description: 'non-HTML resource (' + ct + ')', text: '' };
  }
  const buf = await res.arrayBuffer();
  const capped = buf.byteLength > 3_000_000 ? buf.slice(0, 3_000_000) : buf;
  if (onStage) onStage('page fetched', Math.round(capped.byteLength / 1024) + ' KB');
  const html = new TextDecoder('utf-8').decode(capped);
  const extracted = await extractHtml(html);
  if (onStage) onStage('text extracted', extracted.text.length + ' chars');
  extracted.title = extracted.title || BW.util.hostnameOf(url);
  return extracted;
}

async function extractHtml(html) {
  // Firefox background pages have DOMParser natively -> shared extractor directly.
  // Chrome's service worker has no DOM -> offscreen document -> shared extractor.
  // Both fall back to regex stripping if everything else fails.
  if (typeof DOMParser !== 'undefined') return BW.extract.fromHtml(html);
  try {
    const parsed = await offscreenExtract(html);
    if (parsed) return parsed;
  } catch {
    /* fall through to the regex fallback */
  }
  return BW.extract.fromHtmlFallback(html);
}

// ---- offscreen document (DOMParser lives here; MV3 service workers have no DOM) ------
let offscreenReady = null;

async function offscreenExtract(html) {
  await ensureOffscreen();
  const requestId = BW.util.uid();
  const reply = new Promise((resolve, reject) => {
    const listener = (msg) => {
      if (msg && msg.type === 'bw.extracted' && msg.requestId === requestId) {
        chrome.runtime.onMessage.removeListener(listener);
        if (msg.error) reject(new Error(msg.error));
        else resolve(msg.data);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    setTimeout(() => {
      chrome.runtime.onMessage.removeListener(listener);
      reject(new Error('extractor timeout'));
    }, 8000);
  });
  chrome.runtime.sendMessage({ type: 'bw.extract', requestId, html }).catch(() => {});
  return reply;
}

async function ensureOffscreen() {
  if (offscreenReady) return offscreenReady;
  offscreenReady = (async () => {
    try {
      await chrome.offscreen.createDocument({
        url: 'src/offscreen/extractor.html',
        reasons: ['DOM_PARSER'],
        justification: 'Extract readable text from fetched pages for classification.'
      });
    } catch (e) {
      if (!/already exists|single document/i.test(e.message || '')) throw e;
    }
  })();
  offscreenReady.catch(() => {
    offscreenReady = null;
  });
  return offscreenReady;
}

// ---- scan progress plumbing ---------------------------------------------------------
// Scans stream their stages ("checking memory" → "fetching page" → "asking model" →
// done) over a runtime Port named bw-scan:<scanId>. The context-menu overlay and the
// popup both attach to that port, so results render the moment they exist — not when
// the whole pipeline finishes.
const scanPorts = new Map(); // scanId -> Port

chrome.runtime.onConnect.addListener((port) => {
  if (!port.name || !port.name.startsWith('bw-scan:')) return;
  const id = port.name.slice(8);
  scanPorts.set(id, port);
  port.onDisconnect.addListener(() => scanPorts.delete(id));
});

function broadcastStage(scanId, stage, detail) {
  const port = scanPorts.get(scanId);
  if (!port) return;
  try {
    port.postMessage({ type: 'stage', stage, detail: detail || '' });
  } catch {
    scanPorts.delete(scanId);
  }
}

async function runScan(url, scanId) {
  try {
    const verdict = await scanUrl(url, (stage, detail) => broadcastStage(scanId, stage, detail));
    const port = scanPorts.get(scanId);
    if (port) {
      port.postMessage({ type: 'done', verdict });
      scanPorts.delete(scanId);
    }
    return verdict;
  } catch (e) {
    const port = scanPorts.get(scanId);
    if (port) {
      port.postMessage({ type: 'error', message: e.message });
      scanPorts.delete(scanId);
    }
    throw e;
  }
}

// ---- context menu ----------------------------------------------------------------
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const url = info.linkUrl || info.pageUrl || (tab && tab.url);
  if (!url) return;
  const scanId = 'ctx-' + Date.now() + '-' + Math.floor(Math.random() * 1e6);
  if (tab && tab.id) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: showScanOverlay,
        args: [url, scanId]
      });
    } catch {
      // Page refuses injection (chrome://, web store, etc.) — the scan still runs and caches.
      return runScan(url, scanId).catch(() => {});
    }
  }
  runScan(url, scanId).catch(() => {});
});

// Injected into the page as an isolated-world function — self-contained overlay.
// Starts as a LIVE PROGRESS card (stages stream in over the bw-scan:<scanId> port),
// then morphs into the verdict card with block-site confirm. Buttons are one-shot;
// the auto-dismiss resets on every stage and interaction.
function showScanOverlay(url, scanId) {
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const COLORS = {
    allow: ['#e6f4ee', '#1a7f5a', '✓'],
    warn: ['#fff4dd', '#8a6100', '⚠'],
    collapse: ['#fdeaea', '#a13030', '✕'],
    hide: ['#fdeaea', '#a13030', '✕'],
    unclassified: ['#ececec', '#6b6252', '?']
  };

  if (document.getElementById('bw-scan-overlay')) document.getElementById('bw-scan-overlay').remove();
  const host = document.createElement('div');
  host.id = 'bw-scan-overlay';
  host.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;font-family:system-ui,sans-serif;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      .card{border-radius:12px;padding:14px 16px;width:330px;box-shadow:0 8px 30px rgba(0,0,0,.25);font-size:14px;line-height:1.4}
      .head{display:flex;align-items:center;gap:8px;font-weight:700;font-size:15px;margin-bottom:6px}
      .mark{width:22px;height:22px;border-radius:50%;background:#333;color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:13px;flex:none}
      .reason{opacity:.9}
      .meta{margin-top:8px;font-size:12px;opacity:.7;word-break:break-all}
      .row{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}
      button{flex:1;min-width:70px;border:0;border-radius:8px;padding:7px 0;background:rgba(0,0,0,.08);color:inherit;font:inherit;cursor:pointer;white-space:nowrap}
      button:hover{background:rgba(0,0,0,.15)}
      button:disabled{opacity:.5;cursor:default}
      .bw-danger{background:rgba(161,48,48,.16)}
      .bw-note{margin-top:8px;font-size:13px;font-weight:600}
      .stage{margin-top:6px;font-size:12.5px;opacity:.85}
      .stage b{opacity:1}
      .spin{display:inline-block;width:12px;height:12px;border:2px solid rgba(0,0,0,.2);border-top-color:#333;border-radius:50%;animation:bwspin 1s linear infinite;vertical-align:-2px;margin-right:6px}
      @keyframes bwspin{to{transform:rotate(360deg)}}
    </style>
    <div class="card" id="bw-card" style="background:#f1f4f6;color:#2e4457"></div>`;
  document.documentElement.appendChild(host);

  const card = shadow.getElementById('bw-card');
  const send = (msg) => chrome.runtime.sendMessage(msg);
  let verdict = { url };
  let removeTimer = setTimeout(() => host.remove(), 60000); // scanning can be slow; every stage resets this
  const bump = () => {
    clearTimeout(removeTimer);
    removeTimer = setTimeout(() => host.remove(), 20000);
  };

  const stages = [];
  function renderProgress() {
    const lines = stages.slice(-4).map((s, i, a) => (i === a.length - 1 ? `<div class="stage"><span class="spin"></span><b>${esc(s)}</b></div>` : `<div class="stage" style="opacity:.5">✓ ${esc(s)}</div>`));
    card.innerHTML = `
      <div class="head"><span class="mark">🛡</span>Breakwater is scanning…</div>
      <div class="meta" style="word-break:break-all">${esc(url)}</div>
      ${lines.join('')}`;
  }

  function headline(v) {
    const unc = v.source === 'error' || v.source === 'none';
    return unc
      ? "Couldn't classify — not a safety verdict"
      : v.label === 'allow'
        ? 'No problems seen'
        : v.label === 'warn'
          ? 'Caution'
          : 'Hostile site';
  }

  function renderVerdict(blockedNote) {
    bump();
    let domain = '';
    try {
      domain = new URL(verdict.url || '').hostname.replace(/^www\./, '');
    } catch {
      domain = '';
    }
    const unc = verdict.source === 'error' || verdict.source === 'none';
    const [bg, fg, mark] = COLORS[unc ? 'unclassified' : verdict.label] || COLORS.warn;
    card.style.background = bg;
    card.style.color = fg;
    const cats = verdict.categories && verdict.categories.length ? ' · ' + esc(verdict.categories.join(', ')) : '';
    card.innerHTML = `
      <div class="head"><span class="mark" style="background:${fg};color:${bg}">${mark}</span>${esc(headline(verdict))}</div>
      <div class="reason">${esc(verdict.reason || '')}</div>
      ${blockedNote ? `<div class="bw-note">⛔ ${esc(blockedNote)}</div>` : ''}
      <div class="meta">${esc(verdict.url || '')}${verdict.cached ? ' · from memory' : ''}${cats}</div>
      <div class="row">
        ${unc ? '' : '<button id="bw-good">👍 correct</button><button id="bw-bad">👎 wrong</button><button id="bw-block" class="bw-danger">⛔ block site</button>'}
        <button id="bw-close">close</button>
      </div>`;
    const good = shadow.getElementById('bw-good');
    const bad = shadow.getElementById('bw-bad');
    const block = shadow.getElementById('bw-block');
    shadow.getElementById('bw-close').onclick = () => host.remove();
    const feedback = (action, btn, other) => {
      if (btn.dataset.done) return; // one-shot: no duplicate memory rows
      btn.dataset.done = '1';
      if (other) other.disabled = true;
      btn.textContent = action === 'agree' ? '👍 noted' : '👎 noted';
      send({
        type: 'bw.feedback',
        payload: {
          hash: null,
          url: verdict.url || '',
          domain: domain || null,
          verdictLabel: verdict.label,
          userAction: action,
          snippet: verdict.url || '',
          kind: 'site'
        }
      }).catch(() => {});
    };
    if (good) good.onclick = () => feedback('agree', good, bad);
    if (bad) bad.onclick = () => feedback('overturn', bad, good);
    if (block) block.onclick = () => renderBlockConfirm('');
  }

  function renderBlockConfirm(note, scanning) {
    bump();
    let domain = '';
    try {
      domain = new URL(verdict.url || '').hostname.replace(/^www\./, '');
    } catch {
      domain = '';
    }
    card.style.background = '#fdeaea';
    card.style.color = '#7c2626';
    card.innerHTML = `
      <div class="head">⛔ Block ${esc(domain || 'this site')}?</div>
      <div class="reason">Every page on this domain will be hidden in Breakwater — everywhere, not just this link. Undo in Settings → lists.</div>
      ${note ? `<div class="bw-note">${esc(note)}</div>` : ''}
      <div class="row">
        <button id="bw-scanfirst" ${scanning ? 'disabled' : ''}>${scanning ? 'scanning…' : '🔍 scan it first'}</button>
        <button id="bw-yes" class="bw-danger">block it</button>
        <button id="bw-cancel">cancel</button>
      </div>`;
    shadow.getElementById('bw-scanfirst').onclick = () => {
      renderBlockConfirm('', true);
      send({ type: 'bw.scanUrl', url: verdict.url })
        .then((res) => {
          if (res && res.ok) {
            verdict = res.data; // fresh (or cached) scan — the confirm panel now shows it
            renderBlockConfirm(`Scan result: ${verdict.label} — ${verdict.reason || 'no note'}`, false);
          } else {
            renderBlockConfirm('scan failed: ' + ((res && res.error) || 'unknown'), false);
          }
        })
        .catch(() => renderBlockConfirm('scan failed — is the provider reachable?', false));
    };
    shadow.getElementById('bw-yes').onclick = () => {
      send({ type: 'bw.blockSite', url: verdict.url })
        .then((res) => {
          if (res && res.ok) {
            const r = res.data;
            renderVerdict(r.alreadyBlocked ? `Already blocked: ${r.domain}` : `Now blocked everywhere: ${r.domain}`);
          } else {
            renderBlockConfirm('blocking failed: ' + ((res && res.error) || 'unknown'), false);
          }
        })
        .catch(() => renderBlockConfirm('blocking failed — try again', false));
    };
    shadow.getElementById('bw-cancel').onclick = () => renderVerdict('');
  }

  // Live stages from the background worker.
  const port = chrome.runtime.connect({ name: 'bw-scan:' + scanId });
  port.onMessage.addListener((msg) => {
    bump();
    if (msg.type === 'stage') {
      stages.push(msg.stage + (msg.detail ? ' — ' + msg.detail : ''));
      renderProgress();
    } else if (msg.type === 'done') {
      verdict = msg.verdict;
      renderVerdict('');
    } else if (msg.type === 'error') {
      verdict = { label: 'warn', reason: 'Scan failed: ' + msg.message, source: 'error', url };
      renderVerdict('');
    }
  });
  port.onDisconnect.addListener(() => {
    // If the worker died mid-scan, fail visibly rather than spinning forever.
    if (!verdict.label) {
      verdict = { label: 'warn', reason: 'Scan interrupted — try again.', source: 'error', url };
      renderVerdict('');
    }
  });
  renderProgress();
}
