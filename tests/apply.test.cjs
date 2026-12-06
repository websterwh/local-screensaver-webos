'use strict';

// Drives assets/apply.sh against a temporary tree, with mount, umount, findmnt and luna-send
// replaced by stubs. The mount stub really does what a bind mount does to the filesystem, and
// the luna stub keeps a model of the app manager's manifest cache, because that is the part of
// this app that can leave the TV without a screensaver.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.join(__dirname, '..');
const SS_ID = 'com.webos.app.screensaver';
const OWN_ID = JSON.parse(fs.readFileSync(path.join(REPO, 'appinfo.json'), 'utf8')).id;

const LUNA_STUB = `#!/bin/sh
while [ $# -gt 0 ]; do
  case "$1" in
    -n|-f|-t) shift 2 ;;
    *) break ;;
  esac
done
uri="$1"
payload="$2"
echo "$uri $payload" >> "$STUB_LOG"
case "$uri" in
  */getAppInfo)
    # SAM answers with returnValue and the cached manifest's fields, never the file verbatim
    if [ -f "$STUB_SAM" ]; then
      sed 's/^{/{ "returnValue": true, /' "$STUB_SAM"
    else
      echo '{"returnValue": true}'
    fi
    ;;
  */running) echo '{"returnValue": true, "running": []}' ;;
  */blockSystemApp) echo '{"returnValue": true}' ;;
  */releaseBlockSystemApp)
    echo '{"returnValue": true}'
    if [ "$STUB_REREAD" = 1 ] && [ -f "$STUB_APP_DIR/appinfo.json" ]; then
      cat "$STUB_APP_DIR/appinfo.json" > "$STUB_SAM"
    fi
    ;;
  */dev/install)
    echo '{"returnValue": false, "errorText": "IPK Extraction Failure"}'
    if [ "$STUB_REREAD" = 1 ] && [ -f "$STUB_APP_DIR/appinfo.json" ]; then
      cat "$STUB_APP_DIR/appinfo.json" > "$STUB_SAM"
    fi
    ;;
  */getSystemInfo) echo '{"returnValue": true, "sdkVersion": "4.10.0"}' ;;
  *) echo '{"returnValue": true}' ;;
esac
`;

// mount / umount model a bind mount in the filesystem: while it is mounted the target really
// shows the source, afterwards its own contents again. A file mounted inside a mounted
// directory shows up there too - apply.sh relies on that to put settings.json where the
// screensaver reads it.
const MOUNT_STUB = `#!/bin/sh
[ "$1" = "--bind" ] || exit 1
TAB=$(printf '\\t')
src="$2"
tgt="$3"
key=$(printf '%s' "$tgt" | tr '/' '_')
if [ ! -e "$STUB_BACKUP/$key.type" ]; then
  if [ -d "$tgt" ]; then
    mkdir -p "$STUB_BACKUP/$key"
    cp -a "$tgt/." "$STUB_BACKUP/$key/"
    echo dir > "$STUB_BACKUP/$key.type"
  elif [ -f "$tgt" ]; then
    cp -a "$tgt" "$STUB_BACKUP/$key"
    echo file > "$STUB_BACKUP/$key.type"
  else
    echo none > "$STUB_BACKUP/$key.type"
  fi
fi
printf '%s\t%s\n' "$src" "$tgt" >> "$STUB_MOUNTS"
if [ -d "$src" ]; then
  rm -rf "$tgt"
  mkdir -p "$tgt"
  cp -a "$src/." "$tgt/"
else
  # same inode, like a file bind mount: writing the source changes the target
  ln -f "$src" "$tgt" 2>/dev/null || cp -a "$src" "$tgt"
  while IFS="$TAB" read -r s t; do
    [ -d "$t" ] || continue
    case "$tgt" in
      "$s"/*) ln -f "$src" "$t/\${tgt#$s/}" 2>/dev/null || cp -a "$src" "$t/\${tgt#$s/}" ;;
    esac
  done < "$STUB_MOUNTS"
fi
`;

const UMOUNT_STUB = `#!/bin/sh
[ "$1" = "-l" ] && shift
tgt="$1"
key=$(printf '%s' "$tgt" | tr '/' '_')
grep -vF "$tgt" "$STUB_MOUNTS" > "$STUB_MOUNTS.tmp" || true
mv "$STUB_MOUNTS.tmp" "$STUB_MOUNTS"
case "$(cat "$STUB_BACKUP/$key.type" 2>/dev/null)" in
  dir)
    rm -rf "$tgt"
    mkdir -p "$tgt"
    cp -a "$STUB_BACKUP/$key/." "$tgt/"
    ;;
  file)
    rm -f "$tgt"
    cp -a "$STUB_BACKUP/$key" "$tgt"
    ;;
esac
rm -rf "$STUB_BACKUP/$key" "$STUB_BACKUP/$key.type"
`;

const FINDMNT_STUB = `#!/bin/sh
[ "$1" = "-n" ] && shift
cut -f2 "$STUB_MOUNTS" | grep -qxF "$1"
`;

const STOCK_APPINFO = JSON.stringify(
  {
    returnValue: true,
    id: SS_ID,
    version: '1.0.0',
    vendor: 'LG Electronics, Inc.',
    type: 'web',
    main: 'web-screensaver.html',
    title: 'Screen Saver',
    visible: false,
    defaultWindowType: 'screenSaver'
  },
  null,
  2
);

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-screensaver-test-'));
  const bin = path.join(root, 'bin');
  const backup = path.join(root, 'backup');
  const appDir = path.join(root, 'stock-screensaver');
  const assets = path.join(root, 'app', 'assets');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(backup, { recursive: true });
  fs.mkdirSync(path.join(appDir, 'qml'), { recursive: true });
  fs.mkdirSync(assets, { recursive: true });

  const write = (name, body) => {
    const p = path.join(bin, name);
    fs.writeFileSync(p, body);
    fs.chmodSync(p, 0o755);
  };
  write('luna-send', LUNA_STUB);
  write('mount', MOUNT_STUB);
  write('umount', UMOUNT_STUB);
  write('findmnt', FINDMNT_STUB);
  write('sleep', '#!/bin/sh\nexit 0\n');
  write('systemctl', '#!/bin/sh\nexit 1\n');
  write('initctl', '#!/bin/sh\nexit 1\n');

  for (const f of fs.readdirSync(path.join(REPO, 'assets'))) {
    fs.copyFileSync(path.join(REPO, 'assets', f), path.join(assets, f));
  }
  fs.chmodSync(path.join(assets, 'apply.sh'), 0o755);

  fs.writeFileSync(path.join(appDir, 'appinfo.json'), STOCK_APPINFO);
  fs.writeFileSync(path.join(appDir, 'qml', 'main.qml'), '// stock\n');

  const sam = path.join(root, 'sam.json');
  const mounts = path.join(root, 'mounts');
  const log = path.join(root, 'luna.log');
  const osInfo = path.join(root, 'os_info.json');
  fs.writeFileSync(sam, STOCK_APPINFO);
  fs.writeFileSync(mounts, '');
  fs.writeFileSync(log, '');
  fs.writeFileSync(osInfo, '{"webos_release": "10.3.1"}');

  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: root,
    LSS_APP_DIR: appDir,
    LSS_STAGE: path.join(root, 'stage'),
    LSS_PERSIST_DIR: path.join(root, 'persist'),
    LSS_AUTOSTART: path.join(root, 'init.d', '50-local-screensaver'),
    LSS_OS_INFO: osInfo,
    LSS_BLOCK_SCHEMA: path.join(root, 'no-schema.json'),
    STUB_SAM: sam,
    STUB_MOUNTS: mounts,
    STUB_LOG: log,
    STUB_BACKUP: backup,
    STUB_APP_DIR: appDir,
    STUB_REREAD: '1'
  };

  const read = (p) => fs.readFileSync(p, 'utf8');
  // Second column of the mount table: what is mounted, in mount order
  const mounted = () =>
    read(mounts)
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t')[1]);
  const settingsOfApp = () => path.join(assets, 'settings.json');

  return {
    root,
    env,
    appDir,
    assets,
    sam,
    osInfo,
    stage: env.LSS_STAGE,
    persist: path.join(root, 'persist', 'settings.json'),
    autostart: env.LSS_AUTOSTART,
    appSettings: settingsOfApp(),
    mounted,
    samState: () => JSON.parse(read(sam)),
    setSam: (o) => fs.writeFileSync(sam, JSON.stringify(o)),
    setAppVersion: (v) =>
      fs.writeFileSync(
        path.join(root, 'app', 'appinfo.json'),
        JSON.stringify({ id: OWN_ID, version: v }, null, 2)
      ),
    setReread: (v) => (env.STUB_REREAD = String(v)),
    lunaLog: () => read(log),
    /** Only records that something is mounted there; no contents are copied. */
    fakeMount(target) {
      fs.appendFileSync(mounts, `somewhere\t${target}\n`);
    },
    /** Runs apply.sh; a non-zero exit is a value here, not a failure. */
    run(args) {
      const r = spawnSync('sh', [path.join(assets, 'apply.sh')].concat(args || []), {
        env: { ...process.env, ...env },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
      return { code: r.status === null ? -1 : r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
    }
  };
}

test('apply mounts the page over the screensaver and makes the app manager see it', () => {
  const box = sandbox();
  const r = box.run(['apply']);

  assert.equal(r.code, 0, r.out);
  assert.deepEqual(box.mounted(), [box.appDir, path.join(box.stage, 'settings.json')]);

  // The stage is what the screensaver app serves from
  assert.ok(fs.existsSync(path.join(box.stage, 'index.html')));
  assert.ok(fs.existsSync(path.join(box.stage, 'url-config.js')));
  assert.ok(fs.existsSync(path.join(box.stage, '.local-screensaver-stage')));
  const manifest = JSON.parse(fs.readFileSync(path.join(box.stage, 'appinfo.json'), 'utf8'));
  assert.equal(manifest.id, SS_ID);
  assert.equal(manifest.type, 'web');
  assert.equal(manifest.main, 'index.html');
  assert.equal(manifest.defaultWindowType, 'screenSaver');
  assert.equal(manifest.title, 'Local Screensaver');
  // The replaced manifest carries the version of the app that is actually installed
  box.setAppVersion('1.0.1');
  box.run(['revert']);
  box.run(['apply']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(box.stage, 'appinfo.json'), 'utf8')).version, '1.0.1');

  // The mounted app is what LG's directory now shows, and what SAM read
  assert.equal(JSON.parse(fs.readFileSync(path.join(box.appDir, 'appinfo.json'), 'utf8')).main, 'index.html');
  assert.equal(box.samState().title, 'Local Screensaver');
  assert.equal(box.run(['status']).out.trim(), 'applied');
});

test('the settings saved in the app are what the screensaver reads', () => {
  const box = sandbox();
  fs.writeFileSync(
    box.appSettings,
    JSON.stringify({ url: 'http://192.168.1.50:8080/dashboard', mode: 'iframe' }, null, 2)
  );
  assert.equal(box.run(['apply']).code, 0);

  // assets/settings.json is mounted into the stage, and shows up in the mounted app
  const served = JSON.parse(fs.readFileSync(path.join(box.appDir, 'settings.json'), 'utf8'));
  assert.equal(served.url, 'http://192.168.1.50:8080/dashboard');

  // Changing it in the app takes effect without applying again
  fs.writeFileSync(box.appSettings, JSON.stringify({ url: 'http://other.local/' }, null, 2));
  const again = JSON.parse(fs.readFileSync(path.join(box.appDir, 'settings.json'), 'utf8'));
  assert.equal(again.url, 'http://other.local/');
});

test('apply puts the stock screensaver back when the app manager will not reread', () => {
  const box = sandbox();
  box.setReread(0);
  const r = box.run(['apply']);

  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /did not pick up the mounted screensaver/);
  assert.deepEqual(box.mounted(), [], 'nothing may be left mounted');
  assert.equal(fs.existsSync(box.stage), false, 'the stage has to be removed again');
  assert.equal(JSON.parse(fs.readFileSync(path.join(box.appDir, 'appinfo.json'), 'utf8')).main, 'web-screensaver.html');
  assert.equal(box.run(['status']).out.trim(), 'stock');
});

test('revert unmounts and reports the stock screensaver', () => {
  const box = sandbox();
  assert.equal(box.run(['apply']).code, 0);

  const r = box.run(['revert']);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(box.mounted(), []);
  assert.equal(fs.existsSync(box.stage), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(box.appDir, 'appinfo.json'), 'utf8')).main, 'web-screensaver.html');
  assert.equal(box.run(['status']).out.trim(), 'stock');
});

test('revert never unmounts a mount it did not make', () => {
  const box = sandbox();
  // Another screensaver app is mounted over the same directory: no stage marker of ours
  fs.writeFileSync(path.join(box.appDir, 'screensaver-overlay.html'), '<!-- theirs -->');
  box.fakeMount(box.appDir);

  const r = box.run(['revert']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Not applied/);
  assert.deepEqual(box.mounted(), [box.appDir], 'their mount has to stay');
});

test('apply says when another screensaver app is mounted in the same place', () => {
  const box = sandbox();
  box.fakeMount(box.appDir);
  const r = box.run(['apply']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Another screensaver app is mounted here/);
  assert.equal(box.run(['status']).out.trim(), 'applied');
});

test('enable sets up the boot hook, disable removes it', () => {
  const box = sandbox();
  assert.equal(box.run(['enable']).code, 0);
  assert.ok(fs.lstatSync(box.autostart).isSymbolicLink());
  assert.equal(fs.realpathSync(box.autostart), fs.realpathSync(path.join(box.assets, 'apply.sh')));

  const r = box.run(['disable']);
  assert.equal(r.code, 0, r.out);
  assert.equal(fs.existsSync(box.autostart), false);
  assert.deepEqual(box.mounted(), []);
});

test('apply is refused on a webOS whose screensaver is not a web app', () => {
  const box = sandbox();
  fs.writeFileSync(box.osInfo, '{"webos_release": "3.9.0"}');
  const r = box.run(['apply']);
  assert.equal(r.code, 1);
  assert.match(r.out, /too old/);
  assert.deepEqual(box.mounted(), []);
  assert.equal(fs.existsSync(box.stage), false);
});

test('apply is refused on a native screensaver app, even without a readable version', () => {
  const box = sandbox();
  fs.writeFileSync(
    path.join(box.appDir, 'appinfo.json'),
    JSON.stringify({ id: SS_ID, type: 'native_builtin', main: 'main' }, null, 2)
  );
  // The boot hook can run before os_info.json is readable
  fs.rmSync(box.osInfo);
  const r = box.run(['apply']);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /native app/);
  assert.deepEqual(box.mounted(), []);
});

test('apply is refused when the screensaver app directory is not there', () => {
  const box = sandbox();
  fs.rmSync(box.appDir, { recursive: true });
  const r = box.run(['apply']);
  assert.equal(r.code, 1);
  assert.match(r.out, /does not exist/);
});

test('the settings of an earlier install are restored, and saved outside the app', () => {
  const box = sandbox();

  // First apply: the app's own settings are kept outside the app directory too
  fs.writeFileSync(box.appSettings, '{"url": "http://192.168.1.50:8080/dashboard"}');
  assert.equal(box.run(['apply']).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(box.persist, 'utf8')).url, 'http://192.168.1.50:8080/dashboard');

  // Reinstalling the app replaces assets/: the saved copy comes back on the next apply
  fs.rmSync(box.appSettings);
  assert.equal(box.run(['apply']).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(box.appSettings, 'utf8')).url, 'http://192.168.1.50:8080/dashboard');
});

test('applying again replaces an older stage instead of stacking mounts', () => {
  const box = sandbox();
  assert.equal(box.run(['apply']).code, 0);
  const first = box.mounted();
  assert.equal(box.run(['apply']).code, 0);
  assert.deepEqual(box.mounted(), first, 'the second apply must not add a mount');
  assert.equal(box.run(['status']).out.trim(), 'applied');
});

test('status says pending while the app manager has not registered the mount', () => {
  const box = sandbox();
  assert.equal(box.run(['apply']).code, 0);
  // Mounted, but SAM still has LG's manifest: the state a reread failure leaves behind
  box.setSam(JSON.parse(STOCK_APPINFO));
  assert.equal(box.run(['status']).out.trim(), 'pending');
});

test('the app manager is asked to reread by blocking that one app, never by restarting it', () => {
  const box = sandbox();
  assert.equal(box.run(['apply']).code, 0);
  const log = box.lunaLog();
  assert.match(log, /blockSystemApp \{"id":"com\.webos\.app\.screensaver"/);
  assert.match(log, /releaseBlockSystemApp \{"id":"com\.webos\.app\.screensaver"/);
  assert.doesNotMatch(log, /systemctl|initctl/);
});

test('webOS 26 gets the block flag its schema requires, older firmware does not', () => {
  const withoutSchema = sandbox();
  assert.equal(withoutSchema.run(['apply']).code, 0);
  assert.doesNotMatch(withoutSchema.lunaLog(), /forceBlockSystemApp/);

  const withSchema = sandbox();
  fs.writeFileSync(withSchema.env.LSS_BLOCK_SCHEMA, '{"parameters":[{"name":"forceBlockSystemApp"}]}');
  assert.equal(withSchema.run(['apply']).code, 0);
  assert.match(
    withSchema.lunaLog(),
    /blockSystemApp \{"id":"com\.webos\.app\.screensaver","forceBlockSystemApp":false\}/
  );
});

test('an unknown subcommand is refused', () => {
  const box = sandbox();
  const r = box.run(['nonsense']);
  assert.equal(r.code, 2);
  assert.match(r.out, /usage/);
});
