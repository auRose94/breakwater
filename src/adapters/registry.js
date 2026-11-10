// Breakwater — adapter registry: maps hostname -> site adapter.
(function (BW) {
  'use strict';

  BW.adapters = {
    forLocation(loc) {
      const host = loc.hostname.replace(/^www\./, '');
      if (/^([a-z0-9-]+\.)?youtube\.com$/.test(host)) return BW.adapterYoutube;
      if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com')) return BW.adapterX;
      if (/google\.com$/.test(host) && /^\/search/.test(loc.pathname)) return BW.adapterGoogle;
      return null;
    }
  };
})(globalThis.BW = globalThis.BW || {});
