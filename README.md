# 🛡️ Breakwater

**Filter the waves, keep the sea.**

A browser extension that lowers the amount of hostility — transphobia, racism,
islamophobia, antisemitism, anti-immigrant hate, harassment, fear-mongering — in the
feeds you already use, **without cutting you off from the world**.

Inspired by [Shinigami Eyes](https://shinigami-eyes.github.io/), but instead of a
hand-maintained database, Breakwater uses any AI model you point it at (OpenAI-compatible
or Anthropic-compatible APIs — including fully local models via Ollama or LM Studio) to
read content in context and judge it against *your* policy, and it **remembers your
feedback locally** so it keeps learning where your line is.

---

## The mission, as a contract

Breakwater is built around one distinction above everything else:

> **News *about* hostility is information. Hostility *itself* is the threat.**

- "An anti-trans healthcare bill passed today" → **shown** (optionally with a
  *heavy content* header). You stay informed. That's the whole point.
- "Trans people are grooming your children" → **hidden**. Nobody gets to make
  you eat that.
- An article *reporting on* that claim neutrally → **shown with a caution header**.

Three levels, all user-reversible:

| Level | What happens |
|---|---|
| ⚠ **Warn** | Content stays visible with a calm header explaining the flag |
| ◻ **Collapse** | Content is hidden behind an "expand" banner |
| ✕ **Hide** | Replaced with a placeholder ("Show anyway" one click away) |

Every banner has 👍 / 👎 buttons. 👎 reveals the content immediately **and** teaches the
filter — your correction is remembered on-device and shapes future classifications.

### Principles

1. **Filters your view only.** Breakwater never touches anyone else's feeds, never
   reports anyone, never publishes anything. It is a personal tool, like earplugs —
   not a censorship mechanism.
2. **Local memory.** Verdicts, your feedback, learned lessons, your lists — all in an
   IndexedDB on your device. Export/import as JSON any time. There is no account,
   no server, no telemetry, no analytics.
3. **Bring your own model.** You choose who reads the text being classified. A fully
   local model means **nothing ever leaves your machine**.
4. **Auditable.** Every seed-list entry carries a written reason. Every banner explains
   itself. The prompt that judges content is in `src/core/policy.js` — read it, change it.

---

## Install

| Browser | How | Build needed? |
|---|---|---|
| Chrome / Edge / Brave | Load unpacked, repo root | none — load as-is |
| **Opera** | `opera://extensions` → Developer mode → Load unpacked, repo root | none — same Chromium build |
| **Firefox** (121+) | Load `dist/breakwater-firefox/manifest.json` | `node tools/build.js` |

**Chromium browsers (Chrome, Edge, Brave, Opera):**

1. Download or clone this folder.
2. Open your extensions page (`chrome://extensions`, `opera://extensions`, …), enable **Developer mode**.
3. Click **Load unpacked**, select the `breakwater/` folder.
4. Click the Breakwater icon → **Settings** → connect a provider (below).

**Firefox (121+):**

```bash
node tools/build.js    # -> dist/breakwater-firefox/  (version synced from manifest.json)
```

Then `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → pick
`dist/breakwater-firefox/manifest.json`. One codebase serves both browsers: Firefox
uses a background *page* (native DOMParser — the Chrome-only offscreen document is
compiled out). Temporary add-ons reset when Firefox restarts; permanent installation
needs AMO signing (roadmap — see below).

> **Important on Firefox:** MV3 keeps website access **off by default** — without it,
> no filtering, no scanning, nothing happens at all. The Breakwater popup detects this
> and shows a **Grant site access** button (one click). You can also do it manually:
> `about:addons` → Breakwater → **Permissions** → enable *Access your data for all
> websites*.

## Connect an AI provider

A **small, cheap, fast** model is plenty — this is classification, not poetry.

| Provider | Base URL | Notes |
|---|---|---|
| OpenAI | `https://api.openai.com/v1` | e.g. `gpt-4o-mini` |
| Anthropic | `https://api.anthropic.com` | e.g. `claude-3-5-haiku-latest` |
| OpenRouter | `https://openrouter.ai/api/v1` | hundreds of models, one key |
| **Ollama (local)** | `http://localhost:11434/v1` | key: any string; model: e.g. `llama3.1` |
| **LM Studio (local)** | `http://localhost:1234/v1` | key: any string |

> **Ollama setup notes** (learned the hard way, saved here so you don't have to):
> Ollama only accepts requests from origins it knows — allow browser extensions with
> `OLLAMA_ORIGINS=chrome-extension://*` (systemd: `sudo systemctl edit ollama` →
> `Environment="OLLAMA_ORIGINS=chrome-extension://*"`, then restart the service).
> Models unload after ~5 idle minutes; set **Keep model loaded** (e.g. `30m`) on the
> provider and use **Load model now** to avoid the cold-start lag. Running the engine
> on a custom port? Just change the port in the Base URL — nothing else to configure.

Use the **Test connection** button in Settings. Then use the **Test console** at the
bottom of Settings — paste real examples and watch how they'd be judged *before* you
let the filter loose on your feeds. Trust is earned.

Without a provider, Breakwater still works in **heuristics mode**: the seed block/warn
lists, slur detection, and your imported lists act instantly, free, and offline.

## What it does today (v0.1)

- **YouTube** — comments + recommended-video sidebar
- **X/Twitter** — timeline posts, replies, and promoted posts (political fear ads and
  military recruitment ads get their own policy switches)
- **Google Search** — Shinigami-style verdict badges on results
- **Generic page scan (opt-in)** — reads any site's *own visible text*, block by block,
  as you see it: news articles, blogs, forums, endless comment threads. Scanned as it
  loads (infinite scroll included), never fetched link-by-link. Scope it to specific
  domains or leave it on every site; budget guards included.
- **Link scanner** — right-click any link → *Breakwater: scan this link* → a verdict
  card with the reason (also in the popup and the Settings test console)
- **Memory** — verdict cache, your 👍/👎 history, mechanical domain lessons ("you've
  overturned this site 3 times — trust it"), and **Distill**: compress your recent
  corrections into durable lessons the model reads before every classification

## Cost control

- Content is hashed; **nothing is classified twice**.
- Known domains and slurs never touch the API.
- Items are batched (~10 per call) with a small max-token budget.
- A daily character cap (default 300k, adjustable) — when you hit it, filtering
  degrades to heuristics rather than surprising you with a bill.

## Honest limits

- **Site DOMs drift.** YouTube/X redesign their pages constantly; selectors live in
  one file per site (`src/adapters/`) so fixes are one-line edits. Expect to iterate
  with us.
- **False positives happen.** That's why the default action is *collapse*, never
  deletion, and why every banner has 👎. If the filter hides someone you care about,
  tell it — it remembers.
- **AI judgment is imperfect** and reflects the model you chose. A local model keeps
  the judgment on your hardware; a hosted model means trusting that host with the
  *text being classified* (nothing else is ever sent).
- **Scanning is read-only, with one caveat.** A scan is an anonymous GET (no cookies,
  no session, never a POST) and never interacts with the page — but if a link's URL
  itself carries a one-time token (email confirmation, unsubscribe, password reset),
  any reader consumes it, Breakwater included. Skip scanning tokenized links you
  don't want actioned.
- **Facebook/TikTok** are architecturally hostile to this (obfuscated DOMs, anti-tamper).
  They're scaffolded and coming in v0.2+.
- **This is harm *reduction*, not safety.** It lowers the ambient dose of hostility; it
  cannot stop harassment happening elsewhere, and it is not a crisis resource.

## Architecture

```
breakwater/
├── manifest.json               Chromium MV3 (Chrome/Edge/Brave/Opera — load root as-is)
├── manifest.firefox.json       Firefox MV3 source (build injects the version)
├── tools/build.js              zero-dep build -> dist/breakwater-firefox
└── src/
    ├── core/
    │   ├── policy.js           THE taxonomy + prompts — the mission lives here
    │   ├── heuristics.js       seed block/warn lists, slur collapse, LLM triggers
    │   ├── classifier.js       OpenAI/Anthropic transports, batching, budget
    │   ├── memory.js           IndexedDB: verdicts, feedback, lessons (local only)
    │   ├── extract.js          HTML -> readable text (DOMParser + fallback, shared)
    │   └── settings.js         defaults + your per-category policy
    ├── background/
    │   ├── core.js             ALL background logic — one file, two browsers
    │   └── service-worker.js   Chromium entry (importScripts wrapper)
    ├── offscreen/              Chromium-only DOMParser context (Firefox builds it out)
    ├── content/
    │   ├── scanner.js          MutationObserver → classify → apply
    │   └── ui.js               banners, 👍/👎 feedback loop
    ├── adapters/               per-site DOM integrations (one file per site)
    └── ui/                     popup + options pages
```

**The feedback loop that makes it yours:**
classify → banner → your 👍/👎 → stored feedback → mechanical lessons + **Distill** →
lessons injected into every future prompt. The longer you use it, the closer it gets to
*your* judgment: when it should warn instead of hide, which domains you trust, what
"too far" means for you.

## Roadmap

- **v0.2** — ~~Firefox build~~ (shipped — `node tools/build.js`); Facebook + TikTok adapters; auto-scan mode for Google results via LLM; community list import presets; AMO signing for permanent Firefox installs
- **v0.3** — opt-in **community label sharing**: pseudonymized domain verdicts, moderated, hash-based, never tied to identity or browsing history. Shinigami Eyes proved the power of shared knowledge; we want that power *with* the privacy discipline this tool is built on.
- **v0.4** — store listings (Chrome Web Store / AMO), packaging, onboarding flow

## For contributors

This tool exists because targeted people deserve to use the internet without being
ambushed in it. If you contribute: no slurs in test fixtures, no "both sides"-ing of
dehumanization, and every list entry needs a `why`. The codebase is deliberately
small, dependency-free, and readable — the whole thing is ~2000 lines of vanilla JS.

---

*Breakwater is a community safety tool built by and for the people it protects. If
you're having a heavy time: [Trans Lifeline](https://translifeline.org/) (US:
877-565-8860) exists for exactly those days. The filter handles the feed; people
handle the rest.*

## License

MIT — see [LICENSE](LICENSE).
