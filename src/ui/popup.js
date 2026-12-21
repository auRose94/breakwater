// Breakwater — popup: status, pause, site toggles, budget, quick link scan.
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  async function send(msg) {
    const res = await chrome.runtime.sendMessage(msg);
    if (!res || !res.ok) throw new Error(res && res.error ? res.error : 'extension error');
    return res.data;
  }

  const CHIP = { allow: ['ok', 'Looks safe'], warn: ['warn', 'Caution'], collapse: ['bad', 'Hostile'], hide: ['bad', 'Hostile'] };

  function verdictCard(v) {
    // Failures are NOT verdicts — never render as "safe".
    const unclassified = v.source === 'error' || v.source === 'none';
    const [cls, label] = unclassified ? ['none', "Couldn't classify"] : CHIP[v.label] || CHIP.warn;
    return `<div class="verdict-card ${cls}">
      <strong>${label}</strong>${v.reason ? ' — ' + escapeHtml(v.reason) : ''}
      ${v.title ? '<div class="muted">' + escapeHtml(v.title) + '</div>' : ''}
      ${v.categories && v.categories.length ? '<div class="muted">' + escapeHtml(v.categories.join(', ')) + (v.cached ? ' · from memory' : '') + '</div>' : ''}
    </div>`;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  // Firefox MV3 starts extensions with host permissions UNGRANTED — no content scripts,
  // no link scanning, no provider fetches. Chrome grants them at install. Detect and
  // offer the one-click grant; without it the extension looks completely dead on Firefox.
  async function checkPermissions() {
    try {
      const ok = await chrome.permissions.contains({ origins: ['<all_urls>'] });
      $('permBar').style.display = ok ? 'none' : 'block';
      return ok;
    } catch {
      $('permBar').style.display = 'none';
      return true;
    }
  }

  $('permBtn').addEventListener('click', async () => {
    try {
      const granted = await chrome.permissions.request({ origins: ['<all_urls>'] });
      if (granted) {
        await checkPermissions();
        refresh();
      }
    } catch {
      /* must run from a user gesture — this handler is one */
    }
  });

  async function refresh() {
    const { settings, budget } = await send({ type: 'bw.getConfig' });

    $('mode').textContent = settings.paused
      ? 'Paused — nothing is filtered'
      : settings.activeProviderId
        ? 'Filtering with AI'
        : 'Heuristics only — connect an AI provider in Settings';
    $('pause').classList.toggle('on', !settings.paused);

    const { stats } = await chrome.storage.local.get('stats');
    const today = new Date().toISOString().slice(0, 10);
    const s = stats && stats.date === today ? stats : { warned: 0, collapsed: 0, hidden: 0 };
    $('stWarn').textContent = s.warned;
    $('stCollapse').textContent = s.collapsed;
    $('stHide').textContent = s.hidden;

    const pct = Math.min(100, Math.round((budget.used / Math.max(1, budget.cap)) * 100));
    $('budgetBar').style.width = pct + '%';
    $('budgetText').textContent = budget.exceeded ? 'AI budget reached — heuristics only' : `AI budget ${pct}%`;

    const siteRows = [];
    for (const site of ['youtube', 'x', 'google', 'generic']) {
      const on = settings.sites[site];
      siteRows.push(`<button data-site="${site}" style="border-color:${on ? 'var(--accent)' : 'var(--border)'}">${on ? '●' : '○'} ${site}</button>`);
    }
    $('sites').innerHTML = siteRows.join('');
    $('sites')
      .querySelectorAll('button')
      .forEach((b) =>
        b.addEventListener('click', async () => {
          const site = b.dataset.site;
          await send({ type: 'bw.setSettings', patch: { sites: { [site]: !settings.sites[site] } } });
          refresh();
        })
      );
  }

  $('pause').addEventListener('click', async () => {
    const { settings } = await send({ type: 'bw.getConfig' });
    await send({ type: 'bw.setSettings', patch: { paused: !settings.paused } });
    refresh();
  });

  $('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());

  $('scanBtn').addEventListener('click', () => startScan($('scanInput').value.trim()));

  // Live-progress scan: stages stream over a bw-scan:<scanId> port as they happen —
  // no more waiting blind for the whole pipeline.
  function startScan(url) {
    if (!url) return;
    const scanId = 'pop-' + Date.now() + '-' + Math.floor(Math.random() * 1e6);
    const port = chrome.runtime.connect({ name: 'bw-scan:' + scanId });
    const out = $('scanOut');
    out.innerHTML = '<div class="muted" id="bw-progress">Scanning…</div>';
    port.onMessage.addListener((msg) => {
      if (msg.type === 'stage') {
        const el = document.getElementById('bw-progress');
        if (el) el.textContent = '▸ ' + msg.stage + (msg.detail ? ' — ' + msg.detail : '') + '…';
      } else if (msg.type === 'done') {
        port.disconnect();
        renderScanResult(msg.verdict);
      } else if (msg.type === 'error') {
        port.disconnect();
        out.innerHTML = `<div class="verdict-card none">Couldn't classify — ${escapeHtml(msg.message)}</div>`;
      }
    });
    send({ type: 'bw.scanUrlStream', url, scanId }).catch(() => {
      port.disconnect();
      out.innerHTML = `<div class="verdict-card none">Couldn't start the scan — is the background service running?</div>`;
    });
  }

  function renderScanResult(verdict) {
    const out = $('scanOut');
    out.innerHTML = verdictCard(verdict);
    // Block-site action alongside the verdict — with an are-you-sure, as everywhere else.
    if (verdict.url && verdict.source !== 'error' && verdict.source !== 'none') {
      let domain = '';
      try {
        domain = new URL(verdict.url).hostname.replace(/^www\./, '');
      } catch {
        domain = '';
      }
      const b = document.createElement('button');
      b.textContent = '⛔ Block this site';
      b.style.marginTop = '6px';
      b.onclick = async () => {
        if (!confirm(`Block ${domain || 'this site'} everywhere in Breakwater?\n(Scan it first from the card above if you want to verify. Undo: Settings → lists.)`)) return;
        try {
          const res = await send({ type: 'bw.blockSite', url: verdict.url });
          b.textContent = res.alreadyBlocked ? `already blocked: ${res.domain}` : `✓ blocked ${res.domain}`;
          b.disabled = true;
        } catch (e) {
          b.textContent = 'failed: ' + e.message;
        }
      };
      out.appendChild(b);
    }
  }

  checkPermissions().then(() => refresh()).catch(() => {});
})();
