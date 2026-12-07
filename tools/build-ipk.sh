#!/bin/sh
#
# Builds the installable package: dist/org.websterwh.local-screensaver-webos_<version>_all.ipk
#
# An ipk is an ar archive holding debian-binary, control.tar.gz and data.tar.gz, in that
# order. This does the same thing ares-package does, so the result installs with ares-install
# and from the Homebrew Channel alike, and it needs nothing but a shell, tar and ar.
#
# Usage: sh tools/build-ipk.sh [--no-verify]

set -e

SELF=$(readlink -f "$0" 2>/dev/null || echo "$0")
ROOT=$(dirname "$(dirname "$SELF")")
cd "$ROOT"

APP_ID=$(sed -n 's/.*"id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' appinfo.json | head -n 1)
VERSION=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' appinfo.json | head -n 1)
[ -n "$APP_ID" ] || { echo "[-] no id in appinfo.json" >&2; exit 1; }
[ -n "$VERSION" ] || { echo "[-] no version in appinfo.json" >&2; exit 1; }

IPK="$ROOT/dist/${APP_ID}_${VERSION}_all.ipk"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/local-screensaver-build.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

# BSD tar (macOS) has no --owner and sorts differently; the package does not need either.
# On GNU tar the archive is pinned to sorted names and epoch mtimes, so the same tree always
# produces the same bytes and a published package can be rebuilt and checked.
if tar --version 2>/dev/null | grep -q 'GNU tar'; then
	TAROPTS="--owner=0 --group=0 --numeric-owner --sort=name --mtime=@0"
else
	TAROPTS=""
fi
export COPYFILE_DISABLE=1 # no ._ AppleDouble files inside the package

APP_DIR="$WORK/data/usr/palm/applications/$APP_ID"
mkdir -p "$APP_DIR" "$WORK/data/usr/palm/packages/$APP_ID" "$WORK/control"

# The app itself. assets/ holds the screensaver page, apply.sh and the settings.
cp appinfo.json index.html "$APP_DIR/"
mkdir -p "$APP_DIR/assets"
for f in assets/*; do
	cp "$f" "$APP_DIR/assets/"
done
find "$APP_DIR" -name '.DS_Store' -delete
find "$APP_DIR" -name '._*' -delete

cat > "$WORK/data/usr/palm/packages/$APP_ID/packageinfo.json" <<JSON
{
	"id": "$APP_ID",
	"version": "$VERSION",
	"app": "$APP_ID"
}
JSON

printf '2.0\n' > "$WORK/debian-binary"

cat > "$WORK/control/control" <<CONTROL
Package: $APP_ID
Version: $VERSION
Section: misc
Priority: optional
Architecture: all
Installed-Size: $(du -sk "$WORK/data" | cut -f1)
Maintainer: N/A <nobody@example.com>
Description: Shows a web page of your own on the TV's screensaver.
webOS-Package-Format-Version: 2
webOS-Packager-Version: x.y.x
CONTROL

# The installer keeps the modes tar records, and the engine that serves the app does not run as
# root: every file has to stay world readable.
chmod -R a+rX,u+w "$WORK/data"
find "$WORK/data" -type d -exec chmod 755 {} +
find "$WORK/data" -type f -exec chmod 644 {} +
chmod 755 "$APP_DIR/assets/apply.sh"

( cd "$WORK/control" && tar $TAROPTS -cf - ./control | gzip -n -9 > "$WORK/control.tar.gz" )
( cd "$WORK/data" && tar $TAROPTS -cf - usr | gzip -n -9 > "$WORK/data.tar.gz" )

mkdir -p "$ROOT/dist"
# Write the common ar format directly (space-padded names, no trailing '/', mode 100644,
# epoch mtime). GNU ar's SVR4 trailing '/' makes webOS pkgverifier reject the ipk with -5.
rm -f "$IPK"
printf '!<arch>\n' > "$IPK"
for name in debian-binary control.tar.gz data.tar.gz; do
	size=$(wc -c < "$WORK/$name" | tr -d ' ')
	printf '%-16s%-12s%-6s%-6s%-8s%-10s`\n' "$name" 0 0 0 100644 "$size" >> "$IPK"
	cat "$WORK/$name" >> "$IPK"
	[ $((size % 2)) -eq 1 ] && printf '\n' >> "$IPK"
done

echo "[+] $IPK ($(wc -c < "$IPK" | tr -d ' ') bytes)"

if [ "$1" != "--no-verify" ]; then
	# What the installer reads: the three members in order, and a control file it can parse
	[ "$(ar t "$IPK" | tr '\n' ' ')" = "debian-binary control.tar.gz data.tar.gz " ] || {
		echo "[-] unexpected archive members: $(ar t "$IPK" | tr '\n' ' ')" >&2
		exit 1
	}
	[ "$(ar p "$IPK" debian-binary)" = "2.0" ] || { echo "[-] bad debian-binary" >&2; exit 1; }
	ar p "$IPK" control.tar.gz | tar tzf - >/dev/null || { echo "[-] bad control.tar.gz" >&2; exit 1; }
	ar p "$IPK" data.tar.gz | tar tzf - | grep -q "usr/palm/applications/$APP_ID/assets/apply.sh" ||
		{ echo "[-] apply.sh is not in the package" >&2; exit 1; }
	ar p "$IPK" data.tar.gz | tar tzf - | grep -q "usr/palm/applications/$APP_ID/index.html" ||
		{ echo "[-] index.html is not in the package" >&2; exit 1; }
	echo "[+] Package verified"
fi
