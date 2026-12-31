(function () {
  var STORAGE_KEY = 'fk_utm_v1';
  var UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'yclid'];
  var ALLOWED_HOSTS = {
    'finkeeper24.ru': true,
    'www.finkeeper24.ru': true,
    'app.finkeeper24.ru': true,
  };

  function sanitize(value) {
    if (typeof value !== 'string') return '';
    var clean = value.trim().slice(0, 64);
    return /^[a-zA-Z0-9._-]+$/.test(clean) ? clean : '';
  }

  function readStored() {
    try {
      var raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_e) {
      return {};
    }
  }

  function captureFromUrl() {
    var params = new URLSearchParams(window.location.search);
    var incoming = {};
    var hasIncoming = false;
    for (var i = 0; i < UTM_KEYS.length; i++) {
      var key = UTM_KEYS[i];
      var val = sanitize(params.get(key));
      if (val) {
        incoming[key] = val;
        hasIncoming = true;
      }
    }
    if (hasIncoming) {
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(incoming));
      } catch (_e) {
        // Ignore storage restrictions
      }
      return incoming;
    }
    return readStored();
  }

  var activeUtm = captureFromUrl();
  var hasUtm = Boolean(activeUtm && Object.keys(activeUtm).length > 0);

  window.__fkGetUtmParams = function () {
    return Object.assign({}, activeUtm);
  };

  function decorateAnchor(anchor) {
    if (!anchor || !hasUtm) return;
    var rawHref = anchor.getAttribute('href');
    if (!rawHref || rawHref.charAt(0) === '#' || rawHref.indexOf('mailto:') === 0 || rawHref.indexOf('tel:') === 0 || rawHref.indexOf('javascript:') === 0) {
      return;
    }
    var url;
    try {
      url = new URL(rawHref, window.location.origin);
    } catch (_e) {
      return;
    }
    var isSameOrigin = url.origin === window.location.origin;
    var isAllowedHost = Boolean(ALLOWED_HOSTS[url.hostname]);
    if (!isSameOrigin && !isAllowedHost) {
      return;
    }
    // Do not append UTM to direct binary downloads so CDN/cache URLs stay clean
    if (/\.(msi|dmg|pkg|deb|rpm|apk|json|xml|svg|png|webp|jpg)$/i.test(url.pathname)) {
      return;
    }
    var changed = false;
    for (var i = 0; i < UTM_KEYS.length; i++) {
      var key = UTM_KEYS[i];
      if (activeUtm[key] && !url.searchParams.has(key)) {
        url.searchParams.set(key, activeUtm[key]);
        changed = true;
      }
    }
    if (changed) {
      var nextHref = isSameOrigin && rawHref.charAt(0) === '/'
        ? url.pathname + url.search + url.hash
        : url.toString();
      if (nextHref !== rawHref) {
        anchor.setAttribute('href', nextHref);
      }
    }
  }

  var scheduled = false;
  function decorateAll() {
    scheduled = false;
    if (!hasUtm) return;
    var anchors = document.querySelectorAll('a[href]');
    for (var i = 0; i < anchors.length; i++) {
      decorateAnchor(anchors[i]);
    }
  }

  function scheduleDecorate() {
    if (!hasUtm || scheduled) return;
    scheduled = true;
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(decorateAll);
    } else {
      setTimeout(decorateAll, 16);
    }
  }

  function handleInteraction(event) {
    if (!hasUtm) return;
    var target = event.target && event.target.closest ? event.target.closest('a[href]') : null;
    if (target) {
      decorateAnchor(target);
    }
  }

  function init() {
    decorateAll();
    if (hasUtm && typeof MutationObserver !== 'undefined' && document.body) {
      var observer = new MutationObserver(scheduleDecorate);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['href'],
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
  window.addEventListener('load', decorateAll);
  document.addEventListener('click', handleInteraction, true);
  document.addEventListener('auxclick', handleInteraction, true);
  document.addEventListener('contextmenu', handleInteraction, true);
})();
