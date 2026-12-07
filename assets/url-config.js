/*
 * Local Screensaver - settings model and media-list parser, shared by the screensaver page,
 * the settings app and the tests.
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
    order: 'shuffle', // 'shuffle' or 'sequential'
    photoSeconds: 15, // how long each photo stays on screen
    dim: 0, // 0-80, black overlay over the media
    clock: false, // clock in the corner, on top of the media
    background: '#000000'
  };

  var ORDERS = ['shuffle', 'sequential'];
  var PHOTO_SECONDS_CHOICES = [5, 10, 15, 30, 60];
  var DIM_CHOICES = [0, 10, 20, 30, 40, 50, 60, 70, 80];

  var WEB_URL = /^https?:\/\/[^\s\/?#]+/i;
  var HAS_SCHEME = /^[a-z][a-z0-9+.\-]*:\/?\/?/i;
  var VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|ts)$/i;
  var IMAGE_EXT = /\.(jpg|jpeg|png|webp|gif)$/i;

  // "192.168.1.50:8080/media/" -> "http://192.168.1.50:8080/media/".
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

  function color(value, fallback) {
    return /^#[0-9a-f]{6}$/i.test(String(value == null ? '' : value)) ? String(value) : fallback;
  }

  function normalize(raw) {
    var s = raw && typeof raw === 'object' ? raw : {};
    return {
      url: normalizeUrl(s.url),
      order: ORDERS.indexOf(s.order) >= 0 ? s.order : DEFAULTS.order,
      photoSeconds: clampChoice(s.photoSeconds, PHOTO_SECONDS_CHOICES, DEFAULTS.photoSeconds),
      dim: clampChoice(s.dim, DIM_CHOICES, DEFAULTS.dim),
      clock: s.clock === true,
      background: color(s.background, DEFAULTS.background)
    };
  }

  function validate(settings) {
    var s = normalize(settings);
    if (!s.url) {
      return 'No URL set yet. Open the Local Screensaver app and enter one.';
    }
    if (!isWebUrl(s.url)) {
      return 'Not a web address: ' + s.url + ' (only http:// and https:// addresses are supported).';
    }
    return '';
  }

  function stripQueryHash(url) {
    return String(url || '').split('#')[0].split('?')[0];
  }

  function mediaType(url) {
    var clean = stripQueryHash(url);
    if (VIDEO_EXT.test(clean)) {
      return 'video';
    }
    if (IMAGE_EXT.test(clean)) {
      return 'image';
    }
    return null;
  }

  // Minimal RFC 3986 relative URL resolver in ES5 (no URL() dependency needed on older engines).
  function resolveUrl(href, base) {
    if (!href) {
      return '';
    }
    href = String(href).replace(/^\s+|\s+$/g, '');
    if (!href || href.charAt(0) === '#' || /^javascript:/i.test(href) || /^mailto:/i.test(href)) {
      return '';
    }
    if (/^https?:\/\//i.test(href)) {
      return href;
    }
    var m = /^(https?:)\/\/([^\/?#]+)(\/[^?#]*)?/i.exec(base || '');
    if (!m) {
      return '';
    }
    var scheme = m[1];
    var authority = m[2];
    var basePath = m[3] || '/';
    if (href.indexOf('//') === 0) {
      return scheme + href;
    }
    if (href.charAt(0) === '/') {
      return scheme + '//' + authority + href;
    }
    var dir = basePath.replace(/[^\/]*$/, '');
    var parts = (dir + href).split('/');
    var stack = [];
    for (var i = 0; i < parts.length; i++) {
      var seg = parts[i];
      if (seg === '' || seg === '.') {
        continue;
      }
      if (seg === '..') {
        if (stack.length > 0) {
          stack.pop();
        }
      } else {
        stack.push(seg);
      }
    }
    return scheme + '//' + authority + '/' + stack.join('/');
  }

  function decodeHtmlEntities(str) {
    return String(str)
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
  }

  function pushMedia(list, seen, rawUrl, baseUrl) {
    var resolved = resolveUrl(rawUrl, baseUrl);
    if (!resolved || !isWebUrl(resolved)) {
      return;
    }
    var type = mediaType(resolved);
    if (!type || seen[resolved]) {
      return;
    }
    seen[resolved] = true;
    list.push({ url: resolved, type: type });
  }

  function pickJsonAssetUrl(item) {
    if (typeof item === 'string') {
      return item;
    }
    if (!item || typeof item !== 'object') {
      return '';
    }
    var keys = ['url-1080-H264', 'url-1080-SDR', 'url-4K-SDR', 'url-4K-HDR', 'url', 'src', 'href'];
    for (var i = 0; i < keys.length; i++) {
      if (typeof item[keys[i]] === 'string' && item[keys[i]]) {
        return item[keys[i]];
      }
    }
    return '';
  }

  // Parses an HTTP directory listing, WebDAV XML response, JSON feed (entries.json or array),
  // M3U playlist, or CSV list into [{ url, type }].
  function parseMediaList(text, baseUrl, contentType) {
    var body = String(text == null ? '' : text);
    var trimmed = body.replace(/^\s+/, '');
    var ct = String(contentType || '').toLowerCase();
    var list = [];
    var seen = {};
    var i;

    // 1. JSON (Aerial Views / Apple TV entries.json or plain array)
    if (ct.indexOf('json') >= 0 || trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[') {
      try {
        var parsed = JSON.parse(body);
        var arr = Array.isArray(parsed)
          ? parsed
          : (parsed && Array.isArray(parsed.assets) ? parsed.assets : []);
        for (i = 0; i < arr.length; i++) {
          pushMedia(list, seen, pickJsonAssetUrl(arr[i]), baseUrl);
        }
        if (list.length > 0) {
          return list;
        }
      } catch (e) {
        // Fall through to other parsers
      }
    }

    // 2. WebDAV multistatus XML (<D:href> / <href>)
    if (ct.indexOf('xml') >= 0 || /<(?:[a-z0-9]+:)?multistatus\b/i.test(trimmed)) {
      var xmlRe = /<(?:[a-z0-9]+:)?href\b[^>]*>([^<]+)<\/(?:[a-z0-9]+:)?href>/gi;
      var xm;
      while ((xm = xmlRe.exec(body)) !== null) {
        pushMedia(list, seen, decodeHtmlEntities(xm[1]), baseUrl);
      }
      if (list.length > 0) {
        return list;
      }
    }

    // 3. HTML directory index (<a href="...">)
    if (ct.indexOf('html') >= 0 || /<(?:!doctype|html|a)\b/i.test(trimmed)) {
      var linkRe = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
      var lm;
      while ((lm = linkRe.exec(body)) !== null) {
        var href = decodeHtmlEntities(lm[1] || lm[2] || lm[3] || '');
        if (!href || href.charAt(0) === '?' || href === '../' || href === './') {
          continue;
        }
        pushMedia(list, seen, href, baseUrl);
      }
      return list;
    }

    // 4. Plain text / M3U / CSV
    var lines = body.split(/\r?\n/);
    for (i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/^\s+|\s+$/g, '');
      if (!line || line.charAt(0) === '#') {
        continue;
      }
      var cells = line.split(',');
      for (var j = 0; j < cells.length; j++) {
        var cell = cells[j].replace(/^\s*["']?|["']?\s*$/g, '');
        if (cell) {
          pushMedia(list, seen, cell, baseUrl);
        }
      }
    }
    return list;
  }

  return {
    DEFAULTS: DEFAULTS,
    ORDERS: ORDERS,
    PHOTO_SECONDS_CHOICES: PHOTO_SECONDS_CHOICES,
    DIM_CHOICES: DIM_CHOICES,
    normalizeUrl: normalizeUrl,
    isWebUrl: isWebUrl,
    mediaType: mediaType,
    resolveUrl: resolveUrl,
    parseMediaList: parseMediaList,
    normalize: normalize,
    validate: validate
  };
});
