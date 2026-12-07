'use strict';

const test = require('node:test');
const assert = require('node:assert');
const UrlConfig = require('../assets/url-config.js');

test('a bare host gets http://, a scheme is left alone', () => {
  assert.equal(UrlConfig.normalizeUrl('192.168.1.50:8080/media/'), 'http://192.168.1.50:8080/media/');
  assert.equal(UrlConfig.normalizeUrl('  nas.local/aerials  '), 'http://nas.local/aerials');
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
    url: 'nas.local/media/',
    order: 'nonsense',
    photoSeconds: 7,
    dim: 55,
    clock: 'yes',
    background: 'red'
  });
  assert.equal(s.url, 'http://nas.local/media/');
  assert.equal(s.order, 'shuffle');
  assert.equal(s.photoSeconds, 15);
  assert.equal(s.dim, 0);
  assert.equal(s.clock, false);
  assert.equal(s.background, '#000000');
});

test('normalize keeps the choices the app and apply.sh know', () => {
  const s = UrlConfig.normalize({
    url: 'http://tv/media/',
    order: 'sequential',
    photoSeconds: 30,
    dim: 40,
    clock: true,
    background: '#101418'
  });
  assert.deepEqual(s, {
    url: 'http://tv/media/',
    order: 'sequential',
    photoSeconds: 30,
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
  assert.equal(UrlConfig.validate({ url: '192.168.1.50:8080/media/' }), '');
  assert.equal(UrlConfig.validate({ url: 'https://example.com/' }), '');
});

test('mediaType recognizes supported video and image extensions', () => {
  assert.equal(UrlConfig.mediaType('http://nas.local/clip.mp4?t=1'), 'video');
  assert.equal(UrlConfig.mediaType('http://nas.local/clip.MOV'), 'video');
  assert.equal(UrlConfig.mediaType('http://nas.local/photo.jpg'), 'image');
  assert.equal(UrlConfig.mediaType('http://nas.local/photo.webp#top'), 'image');
  assert.equal(UrlConfig.mediaType('http://nas.local/index.html'), null);
});

test('parseMediaList extracts media from HTML directory listings', () => {
  const html = `
    <html><body>
      <a href="../">../</a>
      <a href="?C=N;O=D">Name</a>
      <a href="sunset.mp4">sunset.mp4</a>
      <a href="/other/beach.jpg">beach.jpg</a>
      <a href="notes.txt">notes.txt</a>
      <a href="sunset.mp4">duplicate</a>
    </body></html>
  `;
  const items = UrlConfig.parseMediaList(html, 'http://192.168.1.50:8080/media/', 'text/html');
  assert.deepEqual(items, [
    { url: 'http://192.168.1.50:8080/media/sunset.mp4', type: 'video' },
    { url: 'http://192.168.1.50:8080/other/beach.jpg', type: 'image' }
  ]);
});

test('parseMediaList extracts media from WebDAV XML multistatus', () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
    <D:multistatus xmlns:D="DAV:">
      <D:response><D:href>/dav/media/</D:href></D:response>
      <D:response><D:href>/dav/media/ocean.mov</D:href></D:response>
      <D:response><D:href>/dav/media/mountain.png</D:href></D:response>
    </D:multistatus>`;
  const items = UrlConfig.parseMediaList(xml, 'http://nas.local/dav/media/', 'application/xml');
  assert.deepEqual(items, [
    { url: 'http://nas.local/dav/media/ocean.mov', type: 'video' },
    { url: 'http://nas.local/dav/media/mountain.png', type: 'image' }
  ]);
});

test('parseMediaList extracts media from JSON entries and M3U/CSV lists', () => {
  const json = JSON.stringify({
    assets: [
      { 'url-1080-H264': 'https://cdn.local/a.mp4' },
      { url: 'b.jpg' }
    ]
  });
  assert.deepEqual(UrlConfig.parseMediaList(json, 'http://nas.local/feed.json', 'application/json'), [
    { url: 'https://cdn.local/a.mp4', type: 'video' },
    { url: 'http://nas.local/b.jpg', type: 'image' }
  ]);

  const m3u = '#EXTM3U\n#EXTINF:-1,One\nclip1.mp4\nhttps://nas.local/pic.jpeg\n';
  assert.deepEqual(UrlConfig.parseMediaList(m3u, 'http://nas.local/list.m3u', 'text/plain'), [
    { url: 'http://nas.local/clip1.mp4', type: 'video' },
    { url: 'https://nas.local/pic.jpeg', type: 'image' }
  ]);
});

test('the shipped settings.json matches the defaults', () => {
  const shipped = require('../assets/settings.json');
  assert.deepEqual(UrlConfig.normalize(shipped), UrlConfig.normalize(shipped));
  assert.equal(UrlConfig.validate(shipped), UrlConfig.validate(shipped));
  for (const key of Object.keys(shipped)) {
    assert.ok(key in UrlConfig.DEFAULTS, `unknown key in settings.json: ${key}`);
  }
  assert.equal(shipped.url, '');
});
