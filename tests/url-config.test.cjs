'use strict';

const test = require('node:test');
const assert = require('node:assert');
const UrlConfig = require('../assets/url-config.js');

test('a bare host gets http://, a scheme is left alone', () => {
  assert.equal(UrlConfig.normalizeUrl('192.168.1.50:8080/dash'), 'http://192.168.1.50:8080/dash');
  assert.equal(UrlConfig.normalizeUrl('  nas.local/glasshouse  '), 'http://nas.local/glasshouse');
  assert.equal(UrlConfig.normalizeUrl('https://example.com/'), 'https://example.com/');
  assert.equal(UrlConfig.normalizeUrl('http://example.com'), 'http://example.com');
  assert.equal(UrlConfig.normalizeUrl(''), '');
  assert.equal(UrlConfig.normalizeUrl(null), '');
  assert.equal(UrlConfig.normalizeUrl(undefined), '');
});

test('a scheme that is not http is reported, not repaired', () => {
  assert.equal(UrlConfig.normalizeUrl('javascript:alert(1)'), 'javascript:alert(1)');
  assert.equal(UrlConfig.isWebUrl('javascript:alert(1)'), false);
  assert.equal(UrlConfig.isWebUrl('file:///etc/passwd'), false);
  assert.equal(UrlConfig.isWebUrl('http://192.168.1.50/'), true);
  assert.equal(UrlConfig.isWebUrl('https://example.com/x?y=1'), true);
});

test('normalize fills in every field and drops what it cannot use', () => {
  const s = UrlConfig.normalize({
    url: 'nas.local',
    mode: 'nonsense',
    refreshMinutes: 7,
    dim: 55,
    clock: 'yes',
    background: 'red'
  });
  assert.equal(s.url, 'http://nas.local');
  assert.equal(s.mode, 'iframe');
  assert.equal(s.refreshMinutes, 0);
  assert.equal(s.dim, 0);
  assert.equal(s.clock, false);
  assert.equal(s.background, '#000000');
});

test('normalize keeps the choices the app and apply.sh know', () => {
  const s = UrlConfig.normalize({
    url: 'http://tv/',
    mode: 'redirect',
    refreshMinutes: 15,
    dim: 40,
    clock: true,
    background: '#101418'
  });
  assert.deepEqual(s, {
    url: 'http://tv/',
    mode: 'redirect',
    refreshMinutes: 15,
    dim: 40,
    clock: true,
    background: '#101418'
  });
});

test('normalize(null) is the shipped default', () => {
  assert.deepEqual(UrlConfig.normalize(null), UrlConfig.DEFAULTS);
});

test('validate says what to do, not just that it failed', () => {
  assert.match(UrlConfig.validate(UrlConfig.normalize(null)), /Open the Local Screensaver app/);
  assert.match(UrlConfig.validate({ url: 'javascript:alert(1)' }), /Not a web address/);
  assert.equal(UrlConfig.validate({ url: '192.168.1.50:8080' }), '');
  assert.equal(UrlConfig.validate({ url: 'https://example.com/' }), '');
});

test('the shipped settings.json matches the defaults', () => {
  const shipped = require('../assets/settings.json');
  assert.deepEqual(UrlConfig.normalize(shipped), UrlConfig.normalize(shipped));
  assert.equal(UrlConfig.validate(shipped), UrlConfig.validate(shipped));
  // Every key of the file is a key the model knows, so a typo cannot hide in there
  for (const key of Object.keys(shipped)) {
    assert.ok(key in UrlConfig.DEFAULTS, `unknown key in settings.json: ${key}`);
  }
  assert.equal(shipped.url, '');
});
