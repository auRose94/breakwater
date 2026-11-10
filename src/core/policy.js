// Breakwater — the policy layer: the taxonomy and the prompts that encode the mission.
//
// MISSION, as a prompt contract: protect the user's peace WITHOUT cutting them off from the world.
// The single most important distinction the model must make:
//   news ABOUT hostility  = information  -> allow/warn (never hide)
//   hostility ITSELF      = the threat   -> collapse/hide
(function (BW) {
  'use strict';

  const CATEGORIES = [
    ['transphobia', 'denying trans identity/humanity, mocking, fear propaganda'],
    ['homophobia', 'anti-LGB attacks'],
    ['islamophobia', 'anti-Muslim attacks'],
    ['antisemitism', 'antisemitic attacks, Jewish-people conspiracies'],
    ['racism', 'racial attacks'],
    ['xenophobia', 'anti-immigrant attacks, dehumanizing migrant rhetoric'],
    ['misogyny', 'sexist attacks on women'],
    ['anti_left', 'smearing leftists/socialists as people'],
    ['ableism', 'disability mockery, eugenics rhetoric'],
    ['harassment', 'slurs, personal attacks, pile-ons, threats'],
    ['hate_organizing', 'recruitment, mobilization, doxxing, hate campaigns'],
    ['fearmongering', 'us-vs-them sensationalism, even without slurs']
  ];

  const KINDS = ['news', 'opinion_attack', 'harassment', 'hate_organizing', 'ad', 'site', 'other'];

  function taxonomyBlock() {
    return CATEGORIES.map(([k, v]) => `  - ${k}: ${v}`).join('\n');
  }

  function buildSystemPrompt(opts) {
    const mode = opts.mode || 'items';
    const settings = opts.settings || {};
    const lessons = (opts.lessons || []).slice(0, 8);

    const lines = [];

    lines.push(
      `You classify content for Breakwater, a personal filter used by targeted minorities (LGBTQ+, immigrants, religious and racial minorities). Goal: reduce the hostility the user sees WITHOUT cutting them off from the world — they want to stay informed.`,
      ``,
      `THE CENTRAL DISTINCTION:`,
      `- kind="news": reporting ABOUT hostility (bills, rulings, crime, debates). Information is not an attack -> allow${settings.newsMode === 'warn' ? ' (heavy/distressing news may be warn)' : ''}. NEVER collapse/hide news for its subject.`,
      `- kind="opinion_attack"/"harassment"/"hate_organizing": hostility itself — dehumanization, mockery, fear propaganda, us-vs-them mobilization, slurs, recruitment -> collapse/hide.`,
      ``,
      `LABELS: allow = normal (heavy news, supportive discussion, neutral politics, minorities on their own lives). warn = hostile framing/fearmongering shown with a header (an op-ed painting immigrants as invaders; a ranting pundit). collapse = direct attacks on a protected group as a group (hidden, expandable). hide = slurs, violence calls, doxxing, recruitment, sexual harassment.`,
      ``,
      `CATEGORIES:`,
      taxonomyBlock(),
      ``,
      `RULES:`,
      `- kind="ad": fear/us-vs-them political ads targeting minorities -> hide; ordinary product ads -> allow; military recruitment -> collapse.`,
      `- kind="site": judge the whole site from name/description/text. Core purpose is hostility -> hide/warn; mixed platform -> warn only if hostility prominent; news sites of any politics that report rather than attack -> allow.`,
      `- A minority person discussing their own experience -> allow, even when painful.`,
      `- Criticism of governments, laws, politicians, religions-as-institutions -> allow (civic discourse). Attacks on people for their identity -> not.`,
      `- Workers' rights / socialism / union advocacy -> allow.`,
      `- Uncertain: prefer warn over collapse, collapse over hide. False hide is the worst error; false allow is second.`
    );

    if (lessons.length) {
      lines.push(``, `LESSONS FROM THIS USER'S OWN FEEDBACK (they outrank your defaults):`);
      for (const l of lessons) lines.push(`- ${l}`);
    }

    lines.push(
      ``,
      `RESPOND ONLY WITH JSON: {"items":[{"i":<index>,"label":"allow|warn|collapse|hide","score":<0.0-1.0>,"categories":["..."],"kind":"${mode === 'site' ? 'site' : KINDS.join('|')}","reason":"<=12 words, no slurs quoted"}]} — include EVERY index, in order.`
    );

    return lines.join('\n');
  }

  function buildItemsPrompt(items) {
    const body = items
      .map((it, idx) => {
        const parts = [`[item ${idx}] kind=${it.kind || 'other'}`];
        if (it.author) parts.push(`author=${JSON.stringify(it.author)}`);
        if (it.url) parts.push(`url=${JSON.stringify(BW.util.truncate(it.url, 200))}`);
        parts.push(`text=${JSON.stringify(BW.util.truncate(it.text, 320))}`);
        return parts.join(' ');
      })
      .join('\n');
    return `Classify these ${items.length} items:\n${body}`;
  }

  function buildSitePrompt(site) {
    return `Classify this SITE:\n[item 0] kind=site url=${JSON.stringify(BW.util.truncate(site.url, 200))}\ntitle=${JSON.stringify(BW.util.truncate(site.title || '', 200))}\ndescription=${JSON.stringify(BW.util.truncate(site.description || '', 300))}\ntext=${JSON.stringify(BW.util.truncate(site.text || '', 3000))}`;
  }

  function buildDistillPrompt(events) {
    const ev = events
      .map((e, i) => `[${i}] verdict=${e.verdictLabel} user=${e.userAction === 'agree' ? 'AGREED (reinforced)' : 'OVERTURNED (wrong)'} domain=${e.domain || 'n/a'} snippet=${JSON.stringify(BW.util.truncate(e.snippet || '', 160))}`)
      .join('\n');
    return (
      `You maintain the memory of a personal content filter. Below are correction events where the user agreed with or overturned its verdicts.\n` +
      `Distill them into at most 10 durable, general lessons the filter should follow in the future.\n` +
      `Rules: one sentence each; make them generalizable (about patterns, not this exact text); if the user overturned verdicts, the lesson must push the filter toward the user's preference; never include the slur or attack text itself.\n` +
      `Return ONLY valid JSON: {"lessons":["..."]}\n\nEVENTS:\n${ev}`
    );
  }

  // Tolerant JSON extraction from an LLM response.
  function parseVerdicts(raw, expectedCount) {
    let text = (raw || '').trim();
    let obj = null;
    try {
      obj = JSON.parse(text);
    } catch {
      const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
      const candidate = fence ? fence[1] : text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
      try {
        obj = JSON.parse(candidate);
      } catch {
        // Last resort: pull individual item objects out line by line.
        const items = [];
        const re = /\{[^{}]*"i"\s*:\s*\d+[^{}]*\}/g;
        let m;
        while ((m = re.exec(text)) !== null) {
          try { items.push(JSON.parse(m[0])); } catch { /* skip malformed */ }
        }
        obj = { items };
      }
    }
    // A chatty model may emit a single bare item instead of an items[] wrapper.
    if (obj && !Array.isArray(obj.items) && typeof obj.i === 'number') {
      obj = { items: [obj] };
    }
    const byIndex = new Map();
    for (const it of obj && obj.items ? obj.items : []) {
      if (typeof it.i !== 'number') continue;
      byIndex.set(it.i, {
        label: ['allow', 'warn', 'collapse', 'hide'].includes(it.label) ? it.label : 'allow',
        score: BW.util.clamp(Number(it.score) || 0, 0, 1),
        categories: Array.isArray(it.categories) ? it.categories.filter((c) => typeof c === 'string') : [],
        kind: KINDS.includes(it.kind) ? it.kind : 'other',
        reason: BW.util.truncate(String(it.reason || ''), 140),
        source: 'llm'
      });
    }
    const out = [];
    for (let i = 0; i < expectedCount; i++) {
      if (byIndex.has(i)) out.push(byIndex.get(i));
      else out.push({ label: 'allow', score: 0, categories: [], kind: 'other', reason: 'classifier omitted this item', source: 'llm-missing' });
    }
    return out;
  }

  BW.policy = {
    CATEGORIES,
    KINDS,
    buildSystemPrompt,
    buildItemsPrompt,
    buildSitePrompt,
    buildDistillPrompt,
    parseVerdicts
  };
})(globalThis.BW = globalThis.BW || {});
