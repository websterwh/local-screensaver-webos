# Local Screensaver

A screensaver for rooted LG webOS TVs that shows **a web page of your own** full screen: a
self-hosted dashboard, a Grafana board, a family calendar, a photo frame page. Think Android
TV's Aerial Views, except the "channel" is any local URL.

It replaces the stock screensaver with a three-file web app, so there is no QtWebEngine
dependency and no video catalog to maintain: the TV renders whatever your page renders.

```
┌───────────────────────────────────────────────┐
│  http://192.168.1.50:8080/dashboard           │  ← your page, full screen
│                                               │
│                                    23:41      │  ← optional clock
│                                    Sun 6 Dec  │
└───────────────────────────────────────────────┘
```

## Requirements

- An LG webOS TV, **webOS 4.0 or newer**, with root and the
  [Homebrew Channel](https://www.webosbrew.org/) installed. webOS 3.0-3.4 is refused by
  looking at the stock manifest (a native screensaver app cannot be replaced by a web one);
  webOS 3.5-3.9 would probably work like 4.x, but is not supported here.
- The TV and the machine serving the page on the same network.

## Install

Grab `org.websterwh.local-screensaver-webos_1.0.0_all.ipk` from
[Releases](https://github.com/websterwh/local-screensaver-webos/releases/latest), then:


Build the package and install it:

```sh
sh tools/build-ipk.sh                      # -> dist/org.websterwh.local-screensaver-webos_1.0.0_all.ipk
ares-install dist/org.websterwh.local-screensaver-webos_1.0.0_all.ipk -d tv
```

Or copy the `.ipk` to the TV and install it from the Homebrew Channel.

Then open **Local Screensaver** in the launcher:

1. **Web address** — OK opens the TV keyboard. `192.168.1.50:8080/dashboard` is enough;
   `http://` is added for you.
2. **Save and apply** — writes the settings and mounts the screensaver. It also registers a
   boot hook, so it survives a reboot.

Press **Start the screensaver now** to see it immediately instead of waiting for the idle
timer. Any key or tap closes it, as with the stock screensaver.

## Options

| Setting | Values | Notes |
| --- | --- | --- |
| Web address | any `http://` or `https://` URL | A bare host gets `http://`. Other schemes are refused. |
| How it is shown | *Page inside the screensaver* / *Open the page directly* | See below. |
| Reload the page | Never, 1, 5, 10, 15, 30, 60 min | Reloads with a cache-busting parameter. |
| Dim the screen | Off … 80% | Black overlay, for OLEDs and for pages that are too bright at night. |
| Clock | On / Off | Bottom right, on top of the page. |

**Page inside the screensaver** (default) is an `<iframe>`: the page is framed, and the clock,
dimming and reload timer keep working.

**Open the page directly** navigates to the URL, so the page *is* the screensaver. Use it when a
page refuses to be framed (`X-Frame-Options: DENY` / a CSP `frame-ancestors` rule) and stays
black. The cost: the clock and the reload timer no longer apply, and closing the screensaver is
up to the TV. Framing refusal cannot be detected from JavaScript, so this is a manual switch.

### Without the remote

The same settings are a JSON file on the TV:

```sh
ssh root@LGwebOSTV
cat > /media/developer/apps/usr/palm/applications/org.websterwh.local-screensaver-webos/assets/settings.json <<'JSON'
{ "url": "http://192.168.1.50:8080/dashboard", "mode": "iframe",
  "refreshMinutes": 5, "dim": 30, "clock": true, "background": "#000000" }
JSON
```

The screensaver reads that file through a bind mount, so a change is in effect the next time it
starts — no need to apply again. (A root install lives in `/usr/palm/applications/` instead of
`/media/developer/apps/usr/palm/applications/`; the app finds whichever exists.)

## How it works

`assets/apply.sh` does three things, and undoes all of them on `revert`:

1. Builds a small web app in `/tmp/local-screensaver-stage` (an `appinfo.json` with
   `defaultWindowType: "screenSaver"`, the screensaver page, and the settings) and bind-mounts it
   over `/usr/palm/applications/com.webos.app.screensaver`. Nothing on the TV is modified: the
   stock app is hidden, not replaced, and a reboot clears the mount.
2. Bind-mounts the app's `assets/settings.json` into that stage, which is how the page reads its
   settings (a web app can only read files inside its own app directory).
3. Makes the app manager (SAM) reread that one app. It does **not** restart SAM: that closes
   every running app and on webOS 26 leaves its app registration broken. Instead the app is
   briefly added to and released from LG's blocked-app list, with a dev-install as a fallback
   and a SAM restart as the last resort — and only if the screensaver is not running.

If SAM never picks the mount up, `apply.sh` unmounts and says so rather than leaving the TV with
a screensaver that silently does not launch.

The boot hook is a symlink in `/var/lib/webosbrew/init.d/` (the Homebrew Channel's startup
directory), which is what makes the screensaver survive a reboot.

## Uninstall

```sh
# In the app: "Put LG's screensaver back"
sh /media/developer/apps/usr/palm/applications/org.websterwh.local-screensaver-webos/assets/apply.sh disable
ares-remove -d tv org.websterwh.local-screensaver-webos
```

`disable` unmounts, removes the boot hook and leaves the settings in
`/var/lib/webosbrew/local-screensaver/settings.json` — they are restored if you reinstall.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| Black screen, no error | The page refuses to be framed. Switch to *Open the page directly*. |
| "No URL set yet. Open the Local Screensaver app…" | Nothing saved yet, or `settings.json` is not readable. |
| Apply says *Another screensaver app is mounted here* | Aerial (or another custom screensaver) is applied. This one replaces it while it is applied; reverting brings that one back. Do not enable both boot hooks. |
| App state says **mounted, not registered yet** | SAM has not reread the app. Apply again; if it keeps happening, reboot and apply. |
| Apply says *did not pick up the mounted screensaver* | SAM refused to reread. The stock screensaver was put back — apply again after a reboot. |
| Apply says the app stayed blocked | Run `luna-send -n 1 luna://com.webos.applicationManager/releaseBlockSystemApp '{"id":"com.webos.app.screensaver"}'` and apply again. |
| Screensaver does not start at all | Check `status`: if it says `stock`, the mount is gone (reboot) — the boot hook should re-create it; if it says `applied`, the TV's idle timer is what starts it. |
| Page loads but is stale | Set *Reload the page*; the reload adds `_urlscreensaver=<timestamp>` to the URL. |

Logs:

```sh
sh /media/developer/apps/usr/palm/applications/org.websterwh.local-screensaver-webos/assets/apply.sh status
journalctl -u sam -n 50
```

## Known limitations

- Tested against the apply logic with a simulated TV (mount table, SAM cache, luna replies), and
  the page in a real Chromium; **not yet on real hardware**. webOS 10/11 stock screensavers are
  Flutter apps, and only the same whole-directory replacement is used there.
- In *iframe* mode the page is a web page in a web view: DRM video and pages that demand
  full-window control will misbehave. Use *Open the page directly* for those.
- *Open the page directly* loses the clock, the dim overlay, the reload timer and the
  press-any-key-to-close handler.
- A page that needs a login will show its login screen; there is no credential store.
- Only `http` and `https` are accepted. `file://` and `javascript:` are refused on purpose.

## Development

```
appinfo.json            the settings app's manifest
index.html              the settings app (plain HTML + ES5, no build step)
assets/screensaver.html the screensaver page itself
assets/url-config.js    settings model shared by the page, the app and the tests
assets/apply.sh         mount / unmount / status, run as root
tools/build-ipk.sh      builds the .ipk with ar and tar, then verifies it
tools/make-icons.py     draws the icons (needs Pillow)
tests/                  node:test suites
```

```sh
npm test            # 28 tests: settings model, apply.sh against a simulated TV, the package
npm run build       # dist/org.websterwh.local-screensaver-webos_1.0.0_all.ipk

The build is reproducible: sorted names and epoch timestamps, so the same tree always
produces the same bytes and you can checksum a published package against your own build.
```

`tests/apply.test.cjs` replaces `mount`, `umount`, `findmnt`, `luna-send` and `sleep` with stubs
that keep a mount table and a model of SAM's manifest cache, so the failure paths — SAM will not
reread, a foreign mount is present, webOS is too old, the app directory is missing — are covered
without a TV.

## Credits

The startup-script and bind-mount approach, and the SAM reread sequence, come from
[webosbrew/custom-screensaver](https://github.com/webosbrew/custom-screensaver) and
[custom-screensaver-aerial](https://github.com/aabytt/custom-screensaver-aerial). This app
replaces the video pipeline with a web view and adds a settings screen for the URL.
