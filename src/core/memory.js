// Breakwater — local memory. IndexedDB, owned by the background service worker's origin.
// Nothing here ever leaves the device. This is the "recorded feedback and memories" layer:
//  - verdict cache: never classify the same thing twice
//  - feedback: every 👍/👎 the user gives, with enough context to learn from
//  - domainStats: mechanical, LLM-free memory ("user keeps overturning verdicts on domain X")
//  - lessons: LLM-distilled durable lessons, injected into every future classification prompt
(function (BW) {
  'use strict';

  const DB_NAME = 'breakwater';
  const DB_VERSION = 1;

  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains('verdicts')) db.createObjectStore('verdicts', { keyPath: 'hash' });
        if (!db.objectStoreNames.contains('feedback')) db.createObjectStore('feedback', { keyPath: 'id', autoIncrement: true });
        if (!db.objectStoreNames.contains('lessons')) db.createObjectStore('lessons', { keyPath: 'id', autoIncrement: true });
        if (!db.objectStoreNames.contains('domainStats')) db.createObjectStore('domainStats', { keyPath: 'domain' });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    return dbPromise;
  }

  // Run `fn(store)` inside a transaction; resolves with fn's IDBRequest result (or fn's return value).
  async function run(store, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const s = t.objectStore(store);
      let out;
      try {
        out = fn(s);
      } catch (e) {
        reject(e);
        return;
      }
      t.oncomplete = () => {
        resolve(out instanceof IDBRequest ? out.result : out);
      };
      t.onerror = () => reject(t.error || new Error('idb transaction failed'));
    });
  }

  BW.memory = {
    // ---- verdict cache ---------------------------------------------------
    async getVerdicts(hashes) {
      const out = {};
      if (!hashes || !hashes.length) return out;
      // One transaction for the whole batch — a transaction per hash was O(n) opens on every scan.
      await run('verdicts', 'readonly', (s) => {
        for (const h of hashes) {
          const r = s.get(h);
          r.onsuccess = () => {
            if (r.result && r.result.verdict) out[h] = r.result.verdict;
          };
        }
      });
      return out;
    },

    async putVerdict(hash, verdict, meta) {
      const row = { hash, verdict, ts: Date.now(), source: (meta && meta.source) || verdict.source || 'llm', hits: 0 };
      await run('verdicts', 'readwrite', (s) => s.put(row));
      return row;
    },

    async bumpVerdict(hash) {
      await run('verdicts', 'readwrite', (s) => {
        const g = s.get(hash);
        g.onsuccess = () => {
          const row = g.result;
          if (row) {
            row.hits = (row.hits || 0) + 1;
            s.put(row);
          }
        };
      });
    },

    // ---- feedback ----------------------------------------------------------
    // Identity of a feedback event: the same verdict on the same content, same action.
    // Pure function so tests can pin the dedupe contract.
    feedbackKey(row) {
      return [row.hash || '', row.domain || '', row.userAction || '', row.verdictLabel || '', BW.util.truncate(row.snippet || '', 220)].join('>');
    },

    async addFeedback(ev) {
      const row = {
        hash: ev.hash || null,
        domain: ev.domain || null,
        author: ev.author || null,
        kind: ev.kind || 'other',
        verdictLabel: ev.verdictLabel || null,
        userAction: ev.userAction, // 'agree' | 'overturn'
        snippet: BW.util.truncate(ev.snippet || '', 220),
        ts: Date.now()
      };
      // Idempotent: re-pressing a button or re-scanning the same link must not grow memory.
      const key = BW.memory.feedbackKey(row);
      const existing = (await run('feedback', 'readonly', (s) => s.getAll())) || [];
      if (existing.some((f) => BW.memory.feedbackKey(f) === key)) {
        return { ...row, duplicate: true };
      }
      await run('feedback', 'readwrite', (s) => s.add(row));
      const stats = await BW.memory._domainAdjust(row.domain, row.userAction);
      // Mechanical lessons — the obvious pattern needs no LLM.
      if (row.domain && stats && stats.overturned >= 3 && stats.overturned > stats.agrees) {
        await BW.memory.addLesson(
          `Domain "${row.domain}": the user has overturned ${stats.overturned} verdicts here — this is trusted territory for them; prefer "allow" or "warn" unless the text is clearly a direct attack.`,
          { mechanical: true }
        );
      }
      return row;
    },

    async recentFeedback(n) {
      const all = await run('feedback', 'readonly', (s) => s.getAll());
      return (all || []).sort((a, b) => b.ts - a.ts).slice(0, n || 50);
    },

    async _domainAdjust(domain, action) {
      if (!domain) return null;
      const row = (await run('domainStats', 'readonly', (s) => s.get(domain))) || { domain, hidden: 0, overturned: 0, agrees: 0 };
      if (action === 'overturn') row.overturned += 1;
      else if (action === 'agree') row.agrees += 1;
      await run('domainStats', 'readwrite', (s) => s.put(row));
      return row;
    },

    async domainStats(domain) {
      if (!domain) return null;
      return (await run('domainStats', 'readonly', (s) => s.get(domain))) || null;
    },

    // Prune historic duplicates (e.g. from the pre-dedupe era or imports), keeping the earliest.
    async dedupeFeedback() {
      const all = ((await run('feedback', 'readonly', (s) => s.getAll())) || []).sort((a, b) => a.ts - b.ts);
      const seen = new Map();
      const removeIds = [];
      for (const f of all) {
        const k = BW.memory.feedbackKey(f);
        if (seen.has(k)) removeIds.push(f.id);
        else seen.set(k, f);
      }
      for (const id of removeIds) await run('feedback', 'readwrite', (s) => s.delete(id));
      return { removed: removeIds.length, kept: all.length - removeIds.length };
    },

    async memoryStats() {
      const count = (store) => run(store, 'readonly', (s) => s.count());
      return {
        verdicts: await count('verdicts'),
        feedback: await count('feedback'),
        lessons: await count('lessons')
      };
    },

    // ---- lessons -------------------------------------------------------------
    async addLesson(text, meta) {
      const row = { text: BW.util.truncate(text, 300), ts: Date.now(), mechanical: !!(meta && meta.mechanical) };
      await run('lessons', 'readwrite', (s) => s.add(row));
      return row;
    },

    async getLessons(limit) {
      const all = await run('lessons', 'readonly', (s) => s.getAll());
      return (all || []).sort((a, b) => b.ts - a.ts).slice(0, limit || 12).map((r) => r.text);
    },

    async replaceLessons(texts) {
      await run('lessons', 'readwrite', (s) => s.clear());
      for (const t of texts) await BW.memory.addLesson(t);
    },

    // ---- export / import / wipe -------------------------------------------------
    async exportAll() {
      const verdicts = await run('verdicts', 'readonly', (s) => s.getAll());
      const feedback = await run('feedback', 'readonly', (s) => s.getAll());
      const lessons = await run('lessons', 'readonly', (s) => s.getAll());
      return { version: 1, exportedAt: new Date().toISOString(), verdicts, feedback, lessons };
    },

    async importAll(data) {
      if (!data || typeof data !== 'object') throw new Error('bad import data');
      for (const v of data.verdicts || []) if (v && v.hash) await run('verdicts', 'readwrite', (s) => s.put(v));
      for (const f of data.feedback || []) {
        const row = { ...f };
        delete row.id;
        await run('feedback', 'readwrite', (s) => s.add(row));
      }
      for (const l of data.lessons || []) {
        const row = { ...l };
        delete row.id;
        await run('lessons', 'readwrite', (s) => s.add(row));
      }
      await BW.memory.dedupeFeedback();
    },

    async wipe() {
      dbPromise = null;
      await new Promise((resolve, reject) => {
        const r = indexedDB.deleteDatabase(DB_NAME);
        r.onsuccess = () => resolve();
        r.onerror = () => reject(r.error);
        r.onblocked = () => resolve();
      });
    }
  };
})(globalThis.BW = globalThis.BW || {});
