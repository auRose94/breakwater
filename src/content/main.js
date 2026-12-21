// Breakwater — per-page entry point: resolve the adapter for this site, load settings, start.
(function (BW) {
  'use strict';

  const adapter = BW.adapters.forLocation(location);
  if (!adapter) return;

  chrome.runtime
    .sendMessage({ type: 'bw.getConfig' })
    .then((res) => {
      if (!res || !res.ok || !res.data) {
        BW.util.log('no config from background worker:', res && res.error);
        return;
      }
      const settings = res.data.settings;
      BW._debug = settings.debug !== false;
      if (!adapter.enabled(settings)) {
        BW.util.log(adapter.id + ' disabled in settings — idling');
        return;
      }
      const provider = BW.settings.activeProvider(settings);
      BW.util.log(
        `active on ${location.host} — mode: ${
          settings.paused ? 'PAUSED' : provider ? 'AI (' + provider.model + ')' : 'heuristics only — no provider connected'
        }`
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
    .catch((e) => BW.util.log('could not reach background worker:', e && e.message));
})(globalThis.BW = globalThis.BW || {});
