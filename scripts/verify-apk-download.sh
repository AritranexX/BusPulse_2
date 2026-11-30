#!/usr/bin/env bash
# Verifies that the Web/PWA download button serves the CURRENT Android APK, and that the APK is what we think it is.
# Run after: copy the APK to public/downloads/buspulse-coochbehar.apk, then `npm run build`.
set -euo pipefail
cd "$(dirname "$0")/.."
APK=public/downloads/buspulse-coochbehar.apk
DIST_APK=dist/downloads/buspulse-coochbehar.apk
URLPATH=/downloads/buspulse-coochbehar.apk
PORT="${PORT:-4173}"
fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "  ok: $*"; }

echo "== files"
[ -f "$APK" ] || fail "$APK is missing. Build it with scripts/build-release.sh."
[ -f "$DIST_APK" ] || fail "dist has no downloads/buspulse-coochbehar.apk: run 'npm run build' AFTER copying the APK into public/downloads."
cmp -s "$APK" "$DIST_APK" || fail "dist/ holds an older APK than public/downloads: run 'npm run build' again."
ok "public/downloads and dist/downloads hold the same file ($(wc -c < "$APK") bytes)"

echo "== APK contents"
unzip -tq "$APK" >/dev/null || fail "not a valid zip/APK"
LIST="$(unzip -Z1 "$APK")"
echo "$LIST" | grep -qx "AndroidManifest.xml" || fail "no AndroidManifest.xml"
echo "$LIST" | grep -q "^classes.*\.dex$" || fail "no classes.dex"
echo "$LIST" | grep -q "^assets/public/index.html$" || fail "the web app is not inside the APK"
if echo "$LIST" | grep -q "^assets/public/downloads/"; then fail "an old APK is packed inside the app (run scripts/cap-sync.sh, not plain cap sync)"; fi
ok "valid APK: manifest, dex, web app; no APK nested inside it"
TMPDEX="$(mktemp -d)"; trap 'rm -rf "$TMPDEX"' RETURN 2>/dev/null || true
for d in $(echo "$LIST" | grep "^classes.*\\.dex$"); do unzip -qo "$APK" "$d" -d "$TMPDEX"; done
cat "$TMPDEX"/classes*.dex | grep -aq "com/getcapacitor/community/tts/TextToSpeechPlugin" || fail "the native text-to-speech plugin is not inside the APK (run: npm ci && bash scripts/cap-sync.sh)"
ok "native text-to-speech plugin is packed (Bengali/English voice)"

AAPT2="$(command -v aapt2 || ls -d "${ANDROID_HOME:-/nonexistent}"/build-tools/*/aapt2 2>/dev/null | sort -V | tail -1 || true)"
if [ -n "$AAPT2" ] && [ -x "$AAPT2" ]; then
  BADGING="$("$AAPT2" dump badging "$APK")"
  echo "$BADGING" | grep -q "package: name='in.buspulse.coochbehar'" || fail "unexpected package name"
  echo "$BADGING" | grep -q "targetSdkVersion:'36'" || fail "targetSdkVersion is not 36 (Google Play requires 36 since 31 Aug 2026)"
  for p in ACCESS_FINE_LOCATION ACCESS_BACKGROUND_LOCATION FOREGROUND_SERVICE FOREGROUND_SERVICE_LOCATION POST_NOTIFICATIONS REQUEST_IGNORE_BATTERY_OPTIMIZATIONS; do
    echo "$BADGING" | grep -q "uses-permission: name='android.permission.$p'" || fail "permission $p missing from the manifest"
  done
  TREE="$("$AAPT2" dump xmltree --file AndroidManifest.xml "$APK")"
  echo "$TREE" | grep -q "com.buspulse.trip.BusLocationService" || fail "BusLocationService is not declared"
    echo "$TREE" | grep -B15 -A15 "com.buspulse.trip.BusLocationService" | grep -Eq "foregroundServiceType.*0x0*8" || fail "service is not foregroundServiceType=location"
  echo "$TREE" | grep -B15 -A15 "com.buspulse.trip.BusLocationService" | grep -Eq "stopWithTask.*0x0+" || fail "service is not stopWithTask=false"

  ok "manifest: package, target SDK 36, 6 permissions, BusLocationService (location, stopWithTask=false)"
  # Voice: the native text-to-speech plugin must be packed, and the manifest must be allowed to see the phone's TTS
  # engines (Android 11+ package visibility), otherwise the speak buttons stay silent in the installed app.
  echo "$TREE" | grep -q "android.intent.action.TTS_SERVICE" || fail "manifest has no <queries> for android.intent.action.TTS_SERVICE (voice would be silent on Android 11+)"
  ok "manifest: text-to-speech engine visibility (TTS_SERVICE query)"
else
  echo "  skip: aapt2 not found (set ANDROID_HOME to check the manifest, target SDK and service declaration)"
fi

echo "== web download button"
grep -rqs "$URLPATH" dist/assets/*.js || fail "the built web app does not link to $URLPATH"
ok "button links to $URLPATH"
if grep -qs "downloads" dist/sw.js; then
  grep -qs "downloads" dist/sw.js && grep -q 'denylist\|NavigationRoute' dist/sw.js && ok "service worker denies /downloads/ from the SPA fallback"
fi
if grep -q "buspulse-coochbehar.apk" dist/sw.js; then fail "the service worker precaches the APK (it must not)"; fi

echo "== served over HTTP (vite preview)"
npx vite preview --port "$PORT" --strictPort >/tmp/bp-preview.log 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null || true' EXIT
for _ in $(seq 1 40); do curl -s -o /dev/null "http://localhost:$PORT/" && break; sleep 0.25; done
HEAD="$(curl -sI "http://localhost:$PORT$URLPATH")"
echo "$HEAD" | head -1 | grep -q " 200" || fail "HEAD $URLPATH did not return 200: $(echo "$HEAD" | head -1)"
TYPE="$(echo "$HEAD" | tr -d '\r' | awk -F': ' 'tolower($1)=="content-type"{print $2}')"
case "$TYPE" in text/html*) fail "server answered with the HTML app shell instead of the APK";; esac
LEN="$(echo "$HEAD" | tr -d '\r' | awk -F': ' 'tolower($1)=="content-length"{print $2}')"
[ "$LEN" = "$(wc -c < "$APK")" ] || fail "content-length $LEN != file size $(wc -c < "$APK")"
curl -s -o /tmp/bp-served.apk "http://localhost:$PORT$URLPATH"
[ "$(sha256sum < /tmp/bp-served.apk)" = "$(sha256sum < "$APK")" ] || fail "downloaded bytes differ from the APK"
ok "served 200, $LEN bytes, sha256 matches the APK"
if [ -z "$TYPE" ]; then echo "  note: vite preview sends no Content-Type for .apk; real hosts apply public/_headers (application/vnd.android.package-archive + attachment)"; else echo "  content-type: $TYPE"; fi
echo "PASS: the Web/PWA download button serves the current APK."
