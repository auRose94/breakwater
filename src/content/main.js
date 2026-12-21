// Breakwater — per-page entry point: resolve the adapter for this page, load settings, start.
// Content scripts now load on every http(s) page (generic page scan can target any site),
// so the idle path must be cheap: settings come straight from chrome.storage (no worker
// round-trip, no wake-up) and pages with nothing to do return immediately and silently.
(function (BW) {
  'use strict';

  BW.settings
    .load()
    .then((settings) => {
      BW._debug = settings.debug !== false;

      // Tuned site adapters win where they exist; generic page scan is the opt-in fallback.
      let adapter = BW.adapters.forLocation(location);
      if (
        !adapter &&
        settings.sites &&
        settings.sites.generic &&
        BW.generic &&
        BW.generic.domainAllowed(settings, location.hostname)
      ) {
        adapter = BW.adapterGeneric;
      }
      if (!adapter) return; // silent idle: most pages are none of our business
      if (!adapter.enabled(settings)) {
        BW.util.log(adapter.id + ' disabled in settings — idling');
        return;
      }

      const provider = BW.settings.activeProvider(settings);
      BW.util.log(
        `active on ${location.host} — mode: ${
          settings.paused ? 'PAUSED' : provider ? 'AI (' + provider.model + ')' : 'heuristics only — no provider connected'
        }${adapter.id === 'generic' ? ' [generic page scan]' : ''}`
      );
      BW.scanner.start(adapter, settings);

      // Live settings: pause toggles and policy changes must take effect on already-open
      // pages, not just after a reload. The scanner re-reads BW._settings on every tick.
      if (chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area === 'local' && changes.settings && changes.settings.newValue) {
            BW._settings = changes.settings.newValue;
          }
        });
      }
    })
    .catch(() => {
      /* settings unreadable (restricted context) — idle silently, like no adapter */
    });
})(globalThis.BW = globalThis.BW || {});