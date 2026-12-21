// Breakwater — classifier: provider-agnostic LLM client + the orchestration layer
// (cache -> heuristics -> batched LLM call). Runs ONLY in the background service worker,
// because that is where host permissions and the single shared IndexedDB live.
(function (BW) {
  'use strict';

  const LABELS = ['allow', 'warn', 'collapse', 'hide'];

  // ---- endpoint normalization ------------------------------------------------
  function ensureScheme(u) {
    // Auto-add the scheme: "localhost:11434/v1" parses as scheme "localhost" and fetch
    // rejects it ("URL scheme 'localhost' is not supported"). Local hosts get http://,
    // everything else gets https://.
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) {
      const isLocal =
        /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|::1)(:\d+)?(\/|$)/i.test(u) ||
        /^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/|$)/.test(u) ||
        /^([a-z0-9-]+\.)*local(:\d+)?(\/|$)/i.test(u);
      return (isLocal ? 'http://' : 'https://') + u;
    }
    return u;
  }

  // The engine's native (non-OpenAI) API root: http://localhost:11434/v1 -> http://localhost:11434
  function nativeBaseOf(baseUrl) {
    const u = ensureScheme((baseUrl || '').trim().replace(/\/+$/, ''));
    return u.replace(/\/v\d+.*$/i, '');
  }

  // "30m" -> 30 min; "2h" -> 120; "-1"/"forever" -> pinned; "" -> null (feature off).
  function parseKeepAlive(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return null;
    if (s === '-1' || s === 'forever' || s === 'always') return { forever: true, minutes: Infinity };
    const m = s.match(/^(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds|m|min|mins|minutes|h|hr|hrs|hours|d|days)?$/);
    if (!m) return null;
    const mult = {
      s: 1 / 60, sec: 1 / 60, secs: 1 / 60, seconds: 1 / 60,
      m: 1, min: 1, mins: 1, minutes: 1,
      h: 60, hr: 60, hrs: 60, hours: 60,
      d: 1440, days: 1440
    }[m[2] || 'm'];
    return { forever: false, minutes: parseFloat(m[1]) * mult };
  }

  function normalizeEndpoint(type, baseUrl) {
    let u = ensureScheme((baseUrl || '').trim().replace(/\/+$/, ''));
    if (!u) throw new Error('provider baseUrl is empty');
    if (type === 'anthropic') {
      if (/\/v1\/messages$/.test(u)) return u;
      if (/\/v1$/.test(u)) return u + '/messages';
      return u + '/v1/messages';
    }
    // openai-compatible
    if (/\/chat\/completions$/.test(u)) return u;
    if (/\/v\d+$/.test(u)) return u + '/chat/completions';
    return u + '/v1/chat/completions';
  }

  // ---- transports -------------------------------------------------------------
  async function callOpenAI(cfg, system, user, maxTokens) {
    const url = normalizeEndpoint('openai', cfg.baseUrl);
    const body = {
      model: cfg.model,
      temperature: 0.1,
      max_tokens: maxTokens,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ],
      response_format: { type: 'json_object' }
    };
    const res = await fetchJson(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
      body: JSON.stringify(body)
    });
    const text = res.data && res.data.choices && res.data.choices[0] && res.data.choices[0].message
      ? res.data.choices[0].message.content
      : '';
    return text || '';
  }

  async function callAnthropic(cfg, system, user, maxTokens) {
    const url = normalizeEndpoint('anthropic', cfg.baseUrl);
    const headers = {
      'Content-Type': 'application/json',
      'x-api-key': cfg.apiKey,
      'anthropic-version': '2023-06-01'
    };
    const mkBody = (systemField) =>
      JSON.stringify({
        model: cfg.model,
        max_tokens: maxTokens,
        temperature: 0.1,
        system: systemField,
        messages: [{ role: 'user', content: user }]
      });
    // Prompt caching: the system prompt is identical across calls, so mark it cacheable
    // (10-20x cheaper on cache hits). Plain-string fallback for strict proxies.
    let res;
    try {
      res = await fetchJson(url, {
        method: 'POST',
        headers,
        body: mkBody([{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }])
      });
    } catch (e) {
      if (/provider 400/.test(e.message) && /cache_control|system/i.test(e.message)) {
        res = await fetchJson(url, { method: 'POST', headers, body: mkBody(system) });
      } else {
        throw e;
      }
    }
    const c = res.data && res.data.content && res.data.content[0];
    return c && c.text ? c.text : '';
  }

  async function fetchJson(url, init) {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
      let res;
      try {
        res = await fetch(url, init);
      } catch (e) {
        lastError = new Error('network error reaching provider: ' + e.message);
        BW.util.log('provider fetch failed (attempt', attempt + 1, '):', e.message);
        // One automatic retry for network-layer failures (DNS/refused/reset/https-to-http port).
        // HTTP-status errors (4xx/5xx) are NOT retried — the server answered.
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        throw lastError;
      }
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      if (!res.ok) {
        const snippet = BW.util.truncate(text || res.statusText, 300);
        // Some OpenAI-compatible servers reject response_format — retry once without it.
        if (res.status === 400 && /response_format/i.test(text) && init.body && init.body.includes('response_format')) {
          const retryBody = JSON.parse(init.body);
          delete retryBody.response_format;
          const retry = await fetch(url, { ...init, body: JSON.stringify(retryBody) });
          const retryText = await retry.text();
          if (!retry.ok) throw new Error(`provider ${retry.status}: ${BW.util.truncate(retryText, 300)}`);
          let retryData = null;
          try {
            retryData = retryText ? JSON.parse(retryText) : null;
          } catch {
            /* non-JSON 200 from a proxy — surface it like any other provider error */
          }
          if (!retryData) throw new Error(`provider 200: unparseable response ${BW.util.truncate(retryText, 300)}`);
          return { data: retryData };
        }
        throw new Error(`provider ${res.status}: ${snippet}`);
      }
      return { data };
    }
    throw lastError;
  }

  function transport(cfg) {
    return cfg.type === 'anthropic' ? callAnthropic : callOpenAI;
  }

  // ---- budget -------------------------------------------------------------------
  async function chargeChars(chars, settings) {
    const key = 'budget';
    const { [key]: cur } = await chrome.storage.local.get(key);
    const today = BW.util.todayKey();
    const row = cur && cur.date === today ? cur : { date: today, chars: 0, calls: 0 };
    row.chars += chars;
    row.calls += 1;
    await chrome.storage.local.set({ [key]: row });
    return {
      exceeded: row.chars > (settings.budgetCharsPerDay || 0),
      used: row.chars,
      cap: settings.budgetCharsPerDay
    };
  }

  async function budgetState(settings) {
    const { budget } = await chrome.storage.local.get('budget');
    const today = BW.util.todayKey();
    if (!budget || budget.date !== today) return { used: 0, cap: settings.budgetCharsPerDay, exceeded: false };
    return { used: budget.chars, cap: settings.budgetCharsPerDay, exceeded: budget.chars > (settings.budgetCharsPerDay || 0) };
  }

  // ---- classification pipeline ----------------------------------------------------
  // items: [{id, kind: 'comment'|'post'|'ad'|'site', text, author?, url?, domain?}]
  // returns: Map<id, verdict>
  async function classify(items, settings) {
    const results = new Map();
    if (!items.length) return results;

    const verdictFor = (v, item) => BW.settings.applyPolicy({ ...v }, settings);
    // Cache writes are best-effort: a failed IDB write must never surface as an
    // unhandled rejection in the service worker, and never blocks a verdict.
    const remember = (p) => { p.catch((e) => BW.util.log('memory write failed:', e && e.message)); };

    // 1. hash + cache
    const pending = [];
    for (const it of items) {
      const keyMaterial = `${it.kind}|${it.author || ''}|${BW.util.normText(it.text).slice(0, 1000)}|${it.url || ''}`;
      it._hash = await BW.util.sha256(keyMaterial);
      it._domain = it.domain || BW.util.hostnameOf(it.url);
      pending.push(it);
    }
    const cached = await BW.memory.getVerdicts(pending.map((i) => i._hash));

    // 2. heuristics
    const needLlm = [];
    for (const it of pending) {
      if (cached[it._hash]) {
        results.set(it.id, verdictFor(cached[it._hash], it));
        remember(BW.memory.bumpVerdict(it._hash));
        continue;
      }
      if (it.url) {
        const hv = BW.heuristics.domainVerdict(it.url);
        if (hv) {
          const v = verdictFor(hv, it);
          results.set(it.id, v);
          remember(BW.memory.putVerdict(it._hash, hv, { source: 'heuristic' }));
          continue;
        }
      }
      const tv = BW.heuristics.textVerdict(it.text);
      if (tv && tv.escalate) {
        needLlm.push(it);
        continue;
      }
      if (tv) {
        const v = verdictFor(tv, it);
        results.set(it.id, v);
        remember(BW.memory.putVerdict(it._hash, tv, { source: 'heuristic' }));
        continue;
      }
      needLlm.push(it);
    }

    if (!needLlm.length) return results;

    // 3. provider
    const provider = BW.settings.activeProvider(settings);
    if (!provider || provider.apiKey === undefined || settings.paused) {
      // No provider (or paused): unknowns default to allow — heuristics-only mode.
      for (const it of needLlm) {
        results.set(it.id, {
          label: 'allow', score: 0, categories: [], kind: it.kind || 'other',
          reason: settings.paused ? 'Breakwater paused' : 'no AI provider configured', source: 'none'
        });
      }
      return results;
    }

    const state = await budgetState(settings);
    if (state.exceeded) {
      for (const it of needLlm) {
        results.set(it.id, {
          label: 'allow', score: 0, categories: [], kind: it.kind || 'other',
          reason: 'daily AI budget reached', source: 'none'
        });
      }
      return results;
    }

    const lessons = await BW.memory.getLessons(12);
    const isSiteOnly = needLlm.every((i) => i.kind === 'site');
    const system = BW.policy.buildSystemPrompt({ mode: isSiteOnly ? 'site' : 'items', settings, lessons });

    const BATCH = isSiteOnly ? 1 : 10;
    const totalBatches = Math.max(1, Math.ceil(needLlm.length / BATCH));
    for (let i = 0; i < needLlm.length; i += BATCH) {
      const batch = needLlm.slice(i, i + BATCH);
      const user = isSiteOnly
        ? BW.policy.buildSitePrompt(batch[0])
        : BW.policy.buildItemsPrompt(batch);

      // Budget counts what is actually sent across the whole request series:
      // the variable content plus the system prompt amortized over all batches.
      // (Charging the full system prompt on every small batch was burning the
      // meter ~3x faster than real usage.)
      const estChars = user.length + Math.ceil(system.length / totalBatches);
      await chargeChars(estChars, settings);

      let raw;
      try {
        raw = await transport(provider)(provider, system, user, isSiteOnly ? 700 : 1100);
      } catch (e) {
        // One retry with a smaller batch on failure; otherwise degrade to allow-with-note.
        if (batch.length > 1) {
          const half = Math.ceil(batch.length / 2);
          const sub = [...batch.slice(0, half), ...batch.slice(half)];
          for (const it of sub) {
            try {
              const r2 = await transport(provider)(
                provider,
                system,
                BW.policy.buildItemsPrompt([it]),
                600
              );
              const v = BW.policy.parseVerdicts(r2, 1)[0];
              results.set(it.id, verdictFor(v, it));
              remember(BW.memory.putVerdict(it._hash, v, { source: 'llm' }));
            } catch {
              results.set(it.id, allowWithNote('provider error'));
            }
          }
        } else {
          for (const it of batch) results.set(it.id, allowWithNote('provider error: ' + BW.util.truncate(e.message, 80)));
        }
        continue;
      }

      const verdicts = BW.policy.parseVerdicts(raw, batch.length);
      batch.forEach((it, j) => {
        const v = verdicts[j] || { label: 'allow', score: 0, categories: [], kind: it.kind || 'other', reason: '', source: 'llm' };
        results.set(it.id, verdictFor(v, it));
        // Never cache failures or omissions — a later attempt should get a fresh verdict.
        if (v.source !== 'error' && v.source !== 'llm-missing') {
          remember(BW.memory.putVerdict(it._hash, v, { source: 'llm' }));
        }
      });
    }

    return results;

    function allowWithNote(note) {
      return { label: 'allow', score: 0, categories: [], kind: 'other', reason: note, source: 'error' };
    }
  }

  BW.classifier = {
    classify,
    normalizeEndpoint,
    nativeBaseOf,
    parseKeepAlive,
    budgetState,
    callOpenAI,
    callAnthropic,
    LABELS
  };
})(globalThis.BW = globalThis.BW || {});
