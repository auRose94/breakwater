// Breakwater — options page logic.
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  async function send(msg) {
    const res = await chrome.runtime.sendMessage(msg);
    if (!res || !res.ok) throw new Error(res && res.error ? res.error : 'extension error');
    return res.data;
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  const CAT_LABELS = {
    transphobia: 'Transphobia',
    homophobia: 'Homophobia',
    islamophobia: 'Islamophobia',
    antisemitism: 'Antisemitism',
    racism: 'Racism',
    xenophobia: 'Anti-immigrant',
    misogyny: 'Misogyny',
    anti_left: 'Anti-leftist smears',
    ableism: 'Ableism',
    harassment: 'Harassment & slurs',
    hate_organizing: 'Hate organizing',
    fearmongering: 'Fear-mongering'
  };

  const ACTIONS = ['off', 'warn', 'collapse', 'hide'];

  let settings = null;
  let editingProvider = null; // null = new

  // ---- providers --------------------------------------------------------
  function renderProviders() {
    const sel = $('providerSelect');
    const providers = (settings && settings.providers) || [];
    sel.innerHTML =
      providers
        .map((p) => `<option value="${p.id}" ${p.id === settings.activeProviderId ? 'selected' : ''}>${esc(p.label)} (${esc(p.model)})</option>`)
        .join('') || '<option value="">— none —</option>';
    sel.onchange = async () => {
      settings = await send({ type: 'bw.setSettings', patch: { activeProviderId: sel.value || null } });
    };
  }

  function showProviderForm(p) {
    editingProvider = p ? p.id : null;
    $('providerForm').style.display = 'block';
    $('pType').value = p ? p.type : 'openai';
    $('pLabel').value = p ? p.label : '';
    $('pUrl').value = p ? p.baseUrl : '';
    $('pKey').value = p ? p.apiKey : '';
    $('pModel').value = p ? p.model : '';
    $('pKeep').value = p ? p.keepAlive || '' : '';
    $('providerMsg').textContent = '';
  }

  $('addProvider').onclick = () => showProviderForm(null);
  $('editProvider').onclick = () => {
    if (!settings) return; // boot still in flight
    const p = (settings.providers || []).find((x) => x.id === $('providerSelect').value);
    if (p) showProviderForm(p);
  };
  $('delProvider').onclick = async () => {
    if (!settings) return;
    const id = $('providerSelect').value;
    if (!id) return;
    const providers = (settings.providers || []).filter((x) => x.id !== id);
    settings = await send({ type: 'bw.setSettings', patch: { providers, activeProviderId: providers.length ? providers[0].id : null } });
    renderProviders();
    $('providerForm').style.display = 'none';
  };

  document.querySelectorAll('a[data-url]').forEach((a) =>
    a.addEventListener('click', (e) => {
      e.preventDefault();
      $('pUrl').value = a.dataset.url;
    })
  );

  $('saveProvider').onclick = async () => {
    if (!settings) {
      $('providerMsg').textContent = 'settings still loading — try again in a second';
      return;
    }
    const cfg = {
      type: $('pType').value,
      label: $('pLabel').value.trim() || 'provider',
      baseUrl: $('pUrl').value.trim(),
      apiKey: $('pKey').value,
      model: $('pModel').value.trim(),
      keepAlive: $('pKeep').value.trim()
    };
    if (!cfg.baseUrl || !cfg.model) {
      $('providerMsg').textContent = 'base URL and model are required';
      return;
    }
    const existing = settings.providers || [];
    let providers;
    if (editingProvider) {
      providers = existing.map((p) => (p.id === editingProvider ? { ...p, ...cfg } : p));
    } else {
      const p = { ...cfg, id: 'p-' + Date.now() };
      providers = [...existing, p];
      settings = await send({ type: 'bw.setSettings', patch: { providers, activeProviderId: p.id } });
      renderProviders();
      $('providerForm').style.display = 'none';
      return;
    }
    settings = await send({ type: 'bw.setSettings', patch: { providers } });
    renderProviders();
    $('providerForm').style.display = 'none';
  };

  $('testProvider').onclick = async () => {
    $('providerMsg').textContent = 'testing…';
    try {
      const cfg = {
        type: $('pType').value,
        baseUrl: $('pUrl').value.trim(),
        apiKey: $('pKey').value,
        model: $('pModel').value.trim(),
        keepAlive: $('pKeep').value.trim()
      };
      const v = await send({ type: 'bw.testProvider', cfg });
      $('providerMsg').textContent = `✓ works — verdict: ${v.label} (${v.reason || 'no note'})`;
    } catch (e) {
      $('providerMsg').textContent = '✗ ' + e.message;
    }
  };

  // Ask the local engine to load the model into memory now, so the first classification
  // doesn't eat the load time. Ollama-native first; generic OpenAI micro-request fallback.
  $('warmupBtn').onclick = async () => {
    $('providerMsg').textContent = 'asking the engine to load the model… (first load can take a minute)';
    try {
      const cfg = {
        type: $('pType').value,
        baseUrl: $('pUrl').value.trim(),
        apiKey: $('pKey').value,
        model: $('pModel').value.trim(),
        keepAlive: $('pKeep').value.trim()
      };
      const r = await send({ type: 'bw.warmup', cfg });
      const st = await send({ type: 'bw.modelStatus', cfg }).catch(() => null);
      const extra = st && st.supported ? (st.loaded ? ' · engine confirms it is loaded' : ' · engine did not report it loaded yet') : '';
      $('providerMsg').textContent = `✓ model ready (${r.via}${r.keepAlive && r.via.indexOf('native') >= 0 ? ', keep ' + r.keepAlive : ''})${extra}`;
    } catch (e) {
      $('providerMsg').textContent = '✗ ' + e.message;
    }
  };

  // ---- category matrix ---------------------------------------------------
  function renderCategories() {
    const t = $('categoryTable');
    t.innerHTML =
      `<tr><th>Category</th>${ACTIONS.map((a) => `<th>${a}</th>`).join('')}</tr>` +
      Object.keys(settings.categories)
        .map((cat) => {
          const cur = settings.categories[cat];
          return (
            `<tr><td>${CAT_LABELS[cat] || cat}</td>` +
            ACTIONS.map((a) => `<td><input type="radio" name="cat-${cat}" value="${a}" ${cur === a ? 'checked' : ''} /></td>`).join('') +
            '</tr>'
          );
        })
        .join('');
    t.querySelectorAll('input[type="radio"]').forEach((r) =>
      r.addEventListener('change', async () => {
        settings = await send({ type: 'bw.setSettings', patch: { categories: { [r.name.slice(4)]: r.value } } });
      })
    );
  }

  $('newsMode').onchange = async (e) => {
    settings = await send({ type: 'bw.setSettings', patch: { newsMode: e.target.value } });
  };
  $('adPol').onchange = async (e) => {
    settings = await send({ type: 'bw.setSettings', patch: { ads: { politicalFearmongering: e.target.value } } });
  };
  $('adMil').onchange = async (e) => {
    settings = await send({ type: 'bw.setSettings', patch: { ads: { militaryRecruitment: e.target.value } } });
  };
  $('budget').onchange = async (e) => {
    settings = await send({ type: 'bw.setSettings', patch: { budgetCharsPerDay: Number(e.target.value) || 300000 } });
  };

  // ---- generic page scan ---------------------------------------------------
  $('saveGeneric').onclick = async () => {
    const domains = $('genericDomains').value
      .split('\n')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    settings = await send({
      type: 'bw.setSettings',
      patch: {
        sites: { generic: $('genericEnabled').checked },
        genericScan: {
          domains,
          minChars: Number($('genericMinChars').value) || 40,
          maxBlocks: Number($('genericMaxBlocks').value) || 60
        }
      }
    });
    $('genericMsg').textContent = 'saved — applies on the next page load';
    setTimeout(() => ($('genericMsg').textContent = ''), 4000);
  };

  function renderGeneric() {
    const g = (settings && settings.genericScan) || {};
    $('genericEnabled').checked = !!(settings && settings.sites && settings.sites.generic);
    $('genericDomains').value = (g.domains || []).join('\n');
    $('genericMinChars').value = g.minChars || 40;
    $('genericMaxBlocks').value = g.maxBlocks || 60;
  }

  // ---- lists ---------------------------------------------------------------
  let BW_LISTS = { block: [], warn: [] };

  function renderLists() {
    const fmt = (list) => list.map((d) => `${d.domain} | ${d.why || ''}`).join('\n');
    $('blockList').value = fmt(BW_LISTS.block);
    $('warnList').value = fmt(BW_LISTS.warn);
  }

  function parseList(text) {
    const out = [];
    for (const line of text.split('\n')) {
      const l = line.trim();
      if (!l || l.startsWith('//') || l.startsWith('#')) continue;
      try {
        if (l.startsWith('[')) {
          const arr = JSON.parse(l);
          out.push(...arr);
          continue;
        }
      } catch {
        /* fall through to line format */
      }
      const [domain, why] = l.split('|');
      if (domain && domain.trim()) out.push({ domain: domain.trim().toLowerCase(), why: (why || '').trim() });
    }
    return out;
  }

  // Custom lists persist in storage; the background worker merges them into heuristics at classify time.
  // Seed entries (ships-with-code) are stripped on save — they can't be removed from the editor.
  $('saveLists').onclick = async () => {
    const parsed = {
      block: parseList($('blockList').value),
      warn: parseList($('warnList').value)
    };
    const keepCustom = (parsedList, seedList) => {
      const seedDomains = new Set(seedList.map((d) => d.domain));
      return parsedList.filter((d) => !seedDomains.has(d.domain));
    };
    const stored = {
      block: keepCustom(parsed.block, BW_LISTS.block),
      warn: keepCustom(parsed.warn, BW_LISTS.warn)
    };
    await chrome.storage.local.set({ customLists: stored });
    $('listsMsg').textContent = 'saved — active on the next page load';
    setTimeout(() => ($('listsMsg').textContent = ''), 4000);
  };

  // ---- memory ------------------------------------------------------------
  $('distill').onclick = async () => {
    $('memMsg').textContent = 'distilling…';
    try {
      const r = await send({ type: 'bw.distill' });
      $('memMsg').textContent = r.note + ' — ' + r.lessons.length + ' lessons active';
    } catch (e) {
      $('memMsg').textContent = e.message;
    }
  };

  $('exportMem').onclick = async () => {
    const data = await send({ type: 'bw.memoryExport' });
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'breakwater-memory-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
  };

  $('importMem').onclick = () => $('importFile').click();
  $('importFile').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      await send({ type: 'bw.memoryImport', data });
      $('memMsg').textContent = 'imported ✓';
      renderFeedback();
    } catch (err) {
      $('memMsg').textContent = 'import failed: ' + err.message;
    }
  };

  $('wipeMem').onclick = async () => {
    if (!confirm('Erase ALL local memory (verdicts, feedback, lessons)? This cannot be undone.')) return;
    await send({ type: 'bw.memoryWipe' });
    $('memMsg').textContent = 'memory erased';
    renderFeedback();
  };

  $('dedupeMem').onclick = async () => {
    $('memMsg').textContent = 'cleaning…';
    try {
      const r = await send({ type: 'bw.dedupeMemory' });
      $('memMsg').textContent = `removed ${r.removed} duplicate${r.removed === 1 ? '' : 's'} · ${r.kept} unique notes kept`;
      renderFeedback();
      renderStats();
    } catch (e) {
      $('memMsg').textContent = 'clean failed: ' + e.message;
    }
  };

  async function renderStats() {
    try {
      const st = await send({ type: 'bw.memoryStats' });
      $('memStats').textContent = `${st.verdicts} cached verdicts · ${st.feedback} feedback notes · ${st.lessons} lessons — all on this device`;
    } catch {
      /* stats are cosmetic */
    }
  }

  async function renderFeedback() {
    const rows = await send({ type: 'bw.recentFeedback', limit: 25 });
    $('feedbackTable').innerHTML =
      `<tr><th>when</th><th>verdict</th><th>you</th><th>snippet</th></tr>` +
      rows
        .map((r) => {
          const when = new Date(r.ts).toLocaleString();
          const verdict = r.verdictLabel || '—';
          const action = r.userAction === 'agree' ? '<span class="chip ok">agreed</span>' : '<span class="chip bad">overturned</span>';
          return `<tr><td>${esc(when)}</td><td>${esc(verdict)}</td><td>${action}</td><td class="muted">${esc(r.snippet || '')}</td></tr>`;
        })
        .join('');
  }

  // ---- test console ---------------------------------------------------------
  $('runTest').onclick = async () => {
    const val = $('testText').value.trim();
    if (!val) return;
    $('testMsg').textContent = 'classifying…';
    const isUrl = /^https?:\/\//i.test(val);
    try {
      let verdict;
      if (isUrl) {
        verdict = await send({ type: 'bw.scanUrl', url: val });
      } else {
        const res = await send({ type: 'bw.classify', items: [{ id: 't', kind: 'post', text: val }] });
        verdict = res.results.t;
      }
      $('testMsg').textContent = '';
      const unclassified = verdict.source === 'error' || verdict.source === 'none';
      const cls = unclassified ? 'none' : { allow: 'allow', warn: 'warn', collapse: 'bad', hide: 'bad' }[verdict.label] || 'warn';
      const names = { allow: 'Looks safe', warn: 'Caution', collapse: 'Would be hidden', hide: 'Would be blocked' };
      const headline = unclassified ? "Couldn't classify — not a safety verdict" : names[verdict.label] || verdict.label;
      $('testOut').innerHTML = `<div class="verdict-card ${cls}">
        <strong>${headline}</strong> — ${esc(verdict.reason || 'no note')}
        <div class="muted">${esc((verdict.categories || []).join(', '))} · score ${Math.round((verdict.score || 0) * 100)}% · via ${esc(verdict.source || 'ai')}</div>
      </div>`;
    } catch (e) {
      $('testMsg').textContent = e.message;
    }
  };

  // ---- boot ------------------------------------------------------------------
  (async () => {
    settings = (await send({ type: 'bw.getConfig' })).settings;
    BW_LISTS = await send({ type: 'bw.getLists' });
    // Version comes from the manifest so it can never drift from the extension card again.
    $('versionLabel').textContent = `Breakwater v${chrome.runtime.getManifest().version}`;
    renderProviders();
    renderCategories();
    renderGeneric();
    renderLists();
    renderFeedback();
    renderStats();
    $('newsMode').value = settings.newsMode;
    $('adPol').value = settings.ads.politicalFearmongering;
    $('adMil').value = settings.ads.militaryRecruitment;
    $('budget').value = settings.budgetCharsPerDay;
    if (settings.firstRun) {
      settings = await send({ type: 'bw.setSettings', patch: { firstRun: false } });
      showProviderForm(null);
    }
  })().catch((e) => {
    document.body.insertAdjacentHTML('afterbegin', `<div class="card" style="border-color:var(--danger)">Failed to load settings: ${esc(e.message)}</div>`);
  });
})();
