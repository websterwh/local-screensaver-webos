#!/bin/sh
#
# Local Screensaver - shows a web page on the screensaver of a rooted LG webOS TV.
#
# The stock screensaver application (com.webos.app.screensaver) is replaced by the small web
# app in this directory: it is bind-mounted over LG's application folder and the app manager
# (SAM) is asked to reread that one app. Nothing on the TV is modified, so unmounting - or a
# reboot - puts LG's screensaver back.
#
# Usage:
#   apply.sh apply     mount the local screensaver
#   apply.sh enable    apply and also mount it at every boot
#   apply.sh disable   stop mounting it at boot and put the stock screensaver back
#   apply.sh revert    put the stock screensaver back
#   apply.sh status    print "applied", "pending" or "stock"
#
# Every message goes to stderr except the one-line status, so the app can show the output.

set -e

SELF=$(readlink -f "$0" 2>/dev/null || echo "$0")
ASSETS_DIR=$(dirname "$SELF")

APP_ID="com.webos.app.screensaver"
# How SAM's reply is recognised as the mounted copy rather than LG's own app. Must equal "main"
# in the manifest build_stage writes; "main" is always part of a getAppInfo reply.
MARKER='"main": *"index.html"'
# Only in our own stage directory, so a foreign mount (another screensaver app) is never
# unmounted by this script.
MARKER_FILE=".local-screensaver-stage"

# Overridable so tests can run the whole script against a temporary directory tree.
APP_DIR=${LSS_APP_DIR:-/usr/palm/applications/$APP_ID}
STAGE=${LSS_STAGE:-/tmp/local-screensaver-stage}
PERSIST_DIR=${LSS_PERSIST_DIR:-/var/lib/webosbrew/local-screensaver}
AUTOSTART=${LSS_AUTOSTART:-/var/lib/webosbrew/init.d/50-local-screensaver}
SAM=${LSS_SAM:-luna://com.webos.applicationManager}
BLOCK_SCHEMA=${LSS_BLOCK_SCHEMA:-/etc/palm/schemas/sam/applicationManager.blockSystemApp.schema}
OS_INFO=${LSS_OS_INFO:-/var/run/nyx/os_info.json}

PERSIST="$PERSIST_DIR/settings.json"
SETTINGS="$ASSETS_DIR/settings.json"

# luna-send has to be given a timeout and /dev/null as stdin: under pipefail a busy service
# would otherwise hang the app or the boot hook, and run from a script it can return nothing.
# BusyBox before 1.30 only knows "timeout -t SECS".
if timeout 1 true >/dev/null 2>&1; then
	TIMEOUT="timeout 8"
elif timeout -t 1 true >/dev/null 2>&1; then
	TIMEOUT="timeout -t 8"
else
	TIMEOUT=
fi

# Set while the stage is mounted during an apply: an unexpected failure there would leave a
# mounted app SAM does not know about, i.e. a screensaver that silently does not launch.
IN_APPLY=

say() {
	echo "$*" >&2
}

on_exit() {
	rc=$?
	trap - EXIT
	if [ -n "$IN_APPLY" ] && [ "$rc" -ne 0 ]; then
		say "[-] Apply failed: putting LG's screensaver back."
		unmount_stage || true
	fi
	exit "$rc"
}

# Calls a luna method and matches its reply against an extended regex, case-insensitively.
luna_call() { # uri payload pattern
	reply=$($TIMEOUT luna-send -n 1 "$1" "$2" </dev/null 2>/dev/null || true)
	echo "$reply" | grep -qiE "$3"
}

sam_call() { # method payload pattern
	luna_call "$SAM/$1" "$2" "$3"
}

# Whether SAM is up at all: it answers for the app this replaces.
sam_up() {
	sam_call getAppInfo "{\"id\":\"$APP_ID\"}" '"returnValue": *true'
}

# Whether SAM has picked up the mounted manifest. Polls for 20 s: at boot SAM can still be on
# its first scan and only rereads the app after it.
sam_reports() { # app pattern
	i=1
	while :; do
		if sam_call getAppInfo "{\"id\":\"$1\"}" "$2"; then
			return 0
		fi
		[ "$i" -ge 20 ] && return 1
		i=$((i + 1))
		sleep 1
	done
}

# Restarting SAM closes every running app and on webOS 26 was reported to leave its app
# registration broken, so it is only ever a last resort. It also must not happen while the
# screensaver runs: tvpowerd stays in "Screen Saver Ready" and then refuses every launch.
sam_restart_ok() {
	if sam_call running '{}' '"id": *"com\.webos\.app\.screensaver"'; then
		say "[-] The screensaver is running: press a key to close it, then apply again."
		return 1
	fi
}

sam_restart() {
	if command -v systemctl >/dev/null 2>&1; then
		systemctl restart sam.service >/dev/null 2>&1 || true
	else
		initctl restart sam >/dev/null 2>&1 || true
	fi
	i=1
	while :; do
		sam_up && return 0
		[ "$i" -ge 30 ] && return 1
		i=$((i + 1))
		sleep 1
	done
}

# webOS 3.x has neither of the reread methods below; blocking an app that does not exist is
# harmless where the method does exist, so that tells the two apart.
sam_no_reread() {
	sam_call blockSystemApp '{"id":"local-screensaver.probe"}' 'unknown method'
}

# LG keeps blocked system apps in a list that survives reboots. SAM refuses to release an app
# that is not blocked on some firmware; that counts as released here.
release_block() { # app [tries]
	tries=${2:-3}
	i=1
	while :; do
		if sam_call releaseBlockSystemApp "{\"id\":\"$1\"}" \
			'"returnValue": *true|"errorText": *"[^"]*not +blocked'; then
			return 0
		fi
		[ "$i" -ge "$tries" ] && return 1
		i=$((i + 1))
		sleep 1
	done
}

# Makes SAM reread one app's manifest without restarting it: block the app and release it at
# once. webOS 26 only accepts the block together with forceBlockSystemApp; older firmware only
# where its schema names that field.
# Returns 0 once getAppInfo matches $2, 2 if the app stayed blocked, 1 otherwise.
sam_reread() { # app pattern
	force=
	if grep -q '"forceBlockSystemApp"' "$BLOCK_SCHEMA" 2>/dev/null; then
		force=',"forceBlockSystemApp":false'
	fi
	if ! sam_call blockSystemApp "{\"id\":\"$1\"$force}" \
		'"returnValue": *true|"errorText": *"[^"]*already +blocked'; then
		# A block that timed out may still have taken effect
		release_block "$1" 1 || true
		return 1
	fi
	if ! release_block "$1" 3; then
		return 2
	fi
	sam_reports "$1" "$2"
}

# The other way, without a block: a dev install of a file that is not an ipk fails, and SAM
# then rereads that one app. A block publishes the app as "removed", which the launcher takes
# as an uninstall.
request_reload() { # app
	echo "not an ipk" > /tmp/local-screensaver-reread.ipk
	luna_call "luna://com.webos.appInstallService/dev/install" \
		"{\"id\":\"$1\",\"ipkUrl\":\"/tmp/local-screensaver-reread.ipk\",\"subscribe\":false}" . || true
}

sam_reload() { # app pattern
	for try in 1 2; do
		request_reload "$1"
		sam_reports "$1" "$2" && return 0
	done
	return 1
}

webos_release() {
	rel=$(sed -n 's/.*"webos_release"[[:space:]]*:[[:space:]]*"\([0-9][0-9.]*\)".*/\1/p' "$OS_INFO" 2>/dev/null | head -n 1)
	if [ -z "$rel" ]; then
		rel=$($TIMEOUT luna-send -n 1 luna://com.webos.service.tv.systemproperty/getSystemInfo \
			'{"keys":["sdkVersion"]}' </dev/null 2>/dev/null |
			sed -n 's/.*"sdkVersion"[[:space:]]*:[[:space:]]*"\([0-9][0-9.]*\)".*/\1/p' | head -n 1)
	fi
	echo "$rel"
}

# Only our own stage is ever unmounted, never a mount another screensaver app put there.
our_stage_mounted() {
	[ -f "$APP_DIR/$MARKER_FILE" ]
}

# settings.json next to this script is the one the screensaver reads (it is mounted into the
# stage). The copy outside the app directory survives a reinstall of the app.
restore_settings() {
	mkdir -p "$PERSIST_DIR"
	if [ -f "$SETTINGS" ]; then
		if [ -f "$PERSIST" ] && cmp -s "$SETTINGS" "$PERSIST"; then
			return 0
		fi
		cp "$SETTINGS" "$PERSIST"
	elif [ -f "$PERSIST" ]; then
		cp "$PERSIST" "$SETTINGS"
		say "[~] Restored the saved settings of an earlier install"
	fi
}

build_stage() {
	rm -rf "$STAGE"
	mkdir -p "$STAGE"
	cp "$ASSETS_DIR/screensaver.html" "$STAGE/index.html"
	cp "$ASSETS_DIR/url-config.js" "$STAGE/url-config.js"
	: > "$STAGE/settings.json"
	: > "$STAGE/$MARKER_FILE"
	# The version of the app that is installed, so the replaced manifest never claims a package
	# that is not there
	MANIFEST_VERSION=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$ASSETS_DIR/../appinfo.json" 2>/dev/null | head -n 1)
	[ -n "$MANIFEST_VERSION" ] || MANIFEST_VERSION=0.0.0
	cat > "$STAGE/appinfo.json" <<JSON
{
	"id": "com.webos.app.screensaver",
	"version": "$MANIFEST_VERSION",
	"vendor": "websterwh",
	"type": "web",
	"main": "index.html",
	"title": "Local Screensaver",
	"icon": "",
	"visible": false,
	"noSplashOnLaunch": true,
	"supportRollingScreenMode": true,
	"defaultWindowType": "screenSaver",
	"requiredPermissions": [
		"all"
	]
}
JSON
}

mount_stage() {
	mount --bind "$STAGE" "$APP_DIR"
	# The app's own settings, so a URL saved in the app is in effect without applying again.
	# A bind mount and not a symlink: web apps can only read files inside their app directory.
	mount --bind "$SETTINGS" "$STAGE/settings.json"
}

unmount_stage() {
	if findmnt "$STAGE/settings.json" >/dev/null 2>&1; then
		umount -l "$STAGE/settings.json" || true
	fi
	if our_stage_mounted && findmnt "$APP_DIR" >/dev/null 2>&1; then
		# -l takes the settings.json mount inside it along
		umount -l "$APP_DIR" || true
	fi
	rm -rf "$STAGE"
}

# Makes SAM pick up the mounted app. On failure the stock screensaver is put back, because a
# mounted app SAM does not know about is a screensaver that silently does not launch.
ensure_registered() {
	if ! sam_up; then
		# SAM is not up yet: its first scan reads the mounted manifest
		return 0
	fi
	rc=0
	if sam_no_reread; then
		rc=3
	else
		sam_reread "$APP_ID" "$MARKER" || rc=$?
	fi
	if [ "$rc" -eq 2 ]; then
		unmount_stage
		say "[-] $APP_ID stayed in LG's blocked system app list, so no screensaver can launch."
		say "    Apply again, or run: luna-send -n 1 $SAM/releaseBlockSystemApp '{\"id\":\"$APP_ID\"}'"
		exit 1
	fi
	if [ "$rc" -ne 0 ] && { [ "$rc" -eq 3 ] || ! sam_reload "$APP_ID" "$MARKER"; } &&
		! { sam_restart_ok && sam_restart && sam_reports "$APP_ID" "$MARKER"; }; then
		unmount_stage
		request_reload "$APP_ID"
		say "[-] The app manager did not pick up the mounted screensaver, so LG's is kept."
		say "    Apply again after a reboot."
		exit 1
	fi
}

do_apply() {
	release=$(webos_release)
	if [ -n "$release" ]; then
		major=$(echo "$release" | cut -d. -f1)
		if [ "$major" -lt 4 ] 2>/dev/null; then
			say "[-] webOS $release is too old: its screensaver is not a web app."
			exit 1
		fi
	fi
	if [ ! -d "$APP_DIR" ]; then
		say "[-] $APP_DIR does not exist: this TV's screensaver is not the one this app replaces."
		exit 1
	fi
	# webOS 3.0-3.4 ships a native screensaver app, not a web one, so a web app mounted over it is
	# a screensaver that never launches. Read from the manifest itself, so this still holds when
	# the version cannot be read (early at boot, for instance).
	if grep -q '"type"[[:space:]]*:[[:space:]]*"native_builtin"' "$APP_DIR/appinfo.json" 2>/dev/null; then
		say "[-] This TV's screensaver is a native app (webOS 3.0-3.4), which this cannot replace."
		exit 1
	fi
	if [ ! -f "$ASSETS_DIR/screensaver.html" ]; then
		say "[-] $ASSETS_DIR/screensaver.html is missing: reinstall the app."
		exit 1
	fi
	# Aerial and this app replace the same app directory: ours mounts on top of theirs and only
	# our own mount is ever removed again, so say which one is in charge now.
	if findmnt "$APP_DIR" >/dev/null 2>&1 && ! our_stage_mounted; then
		say "[~] Another screensaver app is mounted here: this one replaces it until you revert."
	fi
	restore_settings
	# A mounted stage from an earlier apply holds files this version has replaced
	if our_stage_mounted; then
		unmount_stage
	fi
	build_stage
	IN_APPLY=1
	mount_stage
	ensure_registered
	IN_APPLY=
	say "[+] Enabled (webOS ${release:-unknown})."
}

do_revert() {
	if findmnt "$STAGE/settings.json" >/dev/null 2>&1; then
		umount -l "$STAGE/settings.json" || true
	fi
	if our_stage_mounted; then
		unmount_stage
		request_reload "$APP_ID"
		say "[+] LG's screensaver is back."
		if findmnt "$APP_DIR" >/dev/null 2>&1; then
			say "[~] Another screensaver app is still mounted there and is active again."
		fi
	else
		rm -rf "$STAGE"
		say "[~] Not applied."
	fi
}

do_status() {
	if ! our_stage_mounted; then
		echo stock
		return 0
	fi
	if sam_up && sam_call getAppInfo "{\"id\":\"$APP_ID\"}" "$MARKER"; then
		echo applied
	else
		echo pending
	fi
}

do_enable() {
	mkdir -p "$(dirname "$AUTOSTART")"
	ln -sf "$SELF" "$AUTOSTART"
	do_apply
}

do_disable() {
	rm -f "$AUTOSTART"
	do_revert
}

trap on_exit EXIT

case "${1:-apply}" in
apply) do_apply ;;
enable) do_enable ;;
disable) do_disable ;;
revert) do_revert ;;
status) do_status ;;
*)
	say "usage: $0 [apply|enable|disable|revert|status]"
	exit 2
	;;
esac
