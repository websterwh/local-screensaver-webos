'use strict';

// Checks the built .ipk the way the installer reads it: the ar members in order, a control file
// it can parse, and a data archive whose paths and modes webOS will accept.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO = path.join(__dirname, '..');
const APP_ID = 'org.websterwh.local-screensaver-webos';

function run(cmd, args, opts) {
  return execFileSync(cmd, args, { encoding: 'utf8', cwd: REPO, ...opts });
}

function build() {
  const out = run('sh', [path.join(REPO, 'tools', 'build-ipk.sh')]);
  const match = /\[\+\] (\S+\.ipk)/.exec(out);
  assert.ok(match, out);
  return match[1];
}

function member(ipk, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-screensaver-ipk-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, run('ar', ['p', ipk, name], { encoding: 'buffer' }));
  return file;
}

function listing(tarball) {
  return run('tar', ['tzvf', tarball])
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(/\s+/);
      return { mode: parts[0], path: parts[parts.length - 1] };
    });
}

test('the package has the three members an ipk needs, in order', () => {
  const ipk = build();
  assert.equal(run('ar', ['t', ipk]).trim().split('\n').join(' '), 'debian-binary control.tar.gz data.tar.gz');
  assert.equal(run('ar', ['p', ipk, 'debian-binary']), '2.0\n');
  // webOS pkgverifier rejects SVR4 trailing '/' on ar member names with -5
  const header = fs.readFileSync(ipk).subarray(0, 68).toString('ascii');
  assert.match(header, /^!<arch>\ndebian-binary   0           0     0     100644  4         `\n$/);
});

test('the control file names the app and its version', () => {
  const ipk = build();
  const appinfo = JSON.parse(fs.readFileSync(path.join(REPO, 'appinfo.json'), 'utf8'));
  const control = run('tar', ['xzOf', member(ipk, 'control.tar.gz'), './control']);

  assert.match(control, new RegExp(`^Package: ${APP_ID}$`, 'm'));
  assert.match(control, new RegExp(`^Version: ${appinfo.version}$`, 'm'));
  assert.match(control, /^Architecture: all$/m);
  assert.match(control, /^webOS-Package-Format-Version: 2$/m);
  assert.match(control, /^Installed-Size: \d+$/m);
});

test('the app is packaged where webOS looks for it, with the modes it needs', () => {
  const ipk = build();
  const files = listing(member(ipk, 'data.tar.gz'));
  const byPath = new Map(files.map((f) => [f.path.replace(/\/$/, ''), f]));

  const app = `usr/palm/applications/${APP_ID}`;
  for (const name of [
    'appinfo.json',
    'index.html',
    'assets/apply.sh',
    'assets/screensaver.html',
    'assets/url-config.js',
    'assets/settings.json',
    'assets/icon80.png',
    'assets/icon130.png'
  ]) {
    assert.ok(byPath.has(`${app}/${name}`), `${name} is missing from the package`);
  }
  assert.ok(byPath.has(`usr/palm/packages/${APP_ID}/packageinfo.json`));

  // The engine that serves the app is not root: everything must be world readable
  for (const file of files) {
    assert.equal(file.mode[7], 'r', `${file.path} is not world readable: ${file.mode}`);
    if (file.mode[0] === 'd') {
      assert.equal(file.mode[9], 'x', `${file.path} is not world searchable: ${file.mode}`);
    }
  }
  assert.equal(byPath.get(`${app}/assets/apply.sh`).mode, '-rwxr-xr-x');
  assert.equal(byPath.get(`${app}/index.html`).mode, '-rw-r--r--');
});

test('the packaged manifest and packageinfo agree with the repo', () => {
  const ipk = build();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-screensaver-extract-'));
  run('tar', ['xzf', member(ipk, 'data.tar.gz'), '-C', dir]);

  const packaged = JSON.parse(
    fs.readFileSync(path.join(dir, `usr/palm/applications/${APP_ID}/appinfo.json`), 'utf8')
  );
  const repo = JSON.parse(fs.readFileSync(path.join(REPO, 'appinfo.json'), 'utf8'));
  assert.deepEqual(packaged, repo);
  assert.equal(packaged.type, 'web');
  assert.equal(packaged.main, 'index.html');

  const info = JSON.parse(
    fs.readFileSync(path.join(dir, `usr/palm/packages/${APP_ID}/packageinfo.json`), 'utf8')
  );
  assert.deepEqual(info, { id: APP_ID, version: repo.version, app: APP_ID });
});

test('the packaged screensaver page is the one in assets', () => {
  const ipk = build();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-screensaver-extract-'));
  run('tar', ['xzf', member(ipk, 'data.tar.gz'), '-C', dir]);
  for (const name of ['screensaver.html', 'url-config.js', 'settings.json']) {
    assert.equal(
      fs.readFileSync(path.join(dir, `usr/palm/applications/${APP_ID}/assets`, name), 'utf8'),
      fs.readFileSync(path.join(REPO, 'assets', name), 'utf8'),
      `${name} differs from the source`
    );
  }
});
