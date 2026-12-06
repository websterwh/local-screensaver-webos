/*
 * Local Screensaver - settings model, shared by the screensaver page, the settings app
 * and the tests.
 *
 * ES5 only: the oldest webOS with a web screensaver is Chromium 53, and nothing here
 * needs more than that. Runs as a browser global (UrlConfig) or as a CommonJS module.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.UrlConfig = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  // Must stay equal to assets/settings.json
  var DEFAULTS = {
    url: '',
    mode: 'iframe', // 'iframe' = page inside ours, 'redirect' = the page replaces ours
    refreshMinutes: 0, // 0 = never, reload the page on a timer
    dim: 0, // 0-80, black overlay over the page
    clock: false, // clock in the corner, on top of the page
    background: '#000000' // shown while the page loads and behind the error card
  };

  var MODES = ['iframe', 'redirect'];
  var REFRESH_CHOICES = [0, 1, 5, 10, 15, 30, 60];
  var DIM_CHOICES = [0, 10, 20, 30, 40, 50, 60, 70, 80];

  var WEB_URL = /^https?:\/\/[^\s\/?#]+/i;
  var HAS_SCHEME = /^[a-z][a-z0-9+.\-]*:\/?\/?/i;

  // "192.168.1.50:8080/dash" -> "http://192.168.1.50:8080/dash".
  // Anything that already names a scheme ("http:", "https:", "javascript:", ...) is left
  // alone: a typo has to be reported, not silently repaired into something that runs.
  function normalizeUrl(value) {
    var url = String(value == null ? '' : value).replace(/^\s+|\s+$/g, '');
    if (!url) {
      return '';
    }
    if (HAS_SCHEME.test(url)) {
      return url;
    }
    return 'http://' + url;
  }

  function isWebUrl(value) {
    return WEB_URL.test(String(value == null ? '' : value));
  }

  function clampChoice(value, choices, fallback) {
    var n = Number(value);
    for (var i = 0; i < choices.length; i++) {
      if (choices[i] === n) {
        return n;
      }
    }
    return fallback;
  }

  function clampRange(value, max, fallback) {
    var n = Number(value);
    if (isNaN(n)) {
      return fallback;
    }
    n = Math.round(n);
    if (n < 0) {
      return 0;
    }
    return n > max ? max : n;
  }

  function color(value, fallback) {
    return /^#[0-9a-f]{6}$/i.test(String(value == null ? '' : value)) ? String(value) : fallback;
  }

  // Any input (a settings.json from an older version, a half typed URL) -> a settings
  // object every consumer can use without checking.
  function normalize(raw) {
    var s = raw && typeof raw === 'object' ? raw : {};
    return {
      url: normalizeUrl(s.url),
      mode: MODES.indexOf(s.mode) >= 0 ? s.mode : DEFAULTS.mode,
      refreshMinutes: clampChoice(s.refreshMinutes, REFRESH_CHOICES, DEFAULTS.refreshMinutes),
      dim: clampChoice(s.dim, DIM_CHOICES, DEFAULTS.dim),
      clock: s.clock === true,
      background: color(s.background, DEFAULTS.background)
    };
  }

  // Returns '' when the settings can be applied, else what is wrong with them. The
  // screensaver shows the message instead of a blank screen, so it has to be a sentence
  // someone can act on.
  function validate(settings) {
    var s = normalize(settings);
    if (!s.url) {
      return 'No URL set yet. Open the Local Screensaver app and enter one.';
    }
    if (!isWebUrl(s.url)) {
      return 'Not a web address: ' + s.url + ' (only http:// and https:// pages can be shown).';
    }
    return '';
  }

  return {
    DEFAULTS: DEFAULTS,
    MODES: MODES,
    REFRESH_CHOICES: REFRESH_CHOICES,
    DIM_CHOICES: DIM_CHOICES,
    normalizeUrl: normalizeUrl,
    isWebUrl: isWebUrl,
    normalize: normalize,
    validate: validate
  };
});
