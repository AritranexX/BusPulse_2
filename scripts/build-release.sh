#!/usr/bin/env bash
# Builds the web/PWA, the signed release APK + AAB, puts the APK where the web download button serves it, and verifies that.
# Requirements: Node 22+, JDK 21, Android SDK (platform 36, build-tools 36.0.0). Run scripts/make-keystore.sh first.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== 1/7 web tests + web build (the copy that goes inside the app)"
npm ci
npm test
npm run build

echo "== 2/7 sync Capacitor (without any previous APK inside the app)"
bash scripts/cap-sync.sh
grep -q "capacitor-community-text-to-speech" android/capacitor.settings.gradle || { echo "Voice plugin missing from the Android project (run npm ci first)"; exit 1; }

echo "== 3/7 Android unit tests (trip service logic, Firestore writer)"
( cd android && ./gradlew --no-daemon testReleaseUnitTest )

echo "== 4/7 signed AAB + APK"
[ -f android/keystore.properties ] || { echo "Missing android/keystore.properties. Run scripts/make-keystore.sh"; exit 1; }
( cd android && ./gradlew --no-daemon clean assembleRelease bundleRelease )
APK=android/app/build/outputs/apk/release/app-release.apk
AAB=android/app/build/outputs/bundle/release/app-release.aab
[ -f "$APK" ] || { echo "APK not produced (is it signed? check keystore.properties)"; exit 1; }

echo "== 5/7 copy the APK to public/downloads/buspulse-coochbehar.apk and rebuild dist/"
mkdir -p public/downloads release
cp "$APK" public/downloads/buspulse-coochbehar.apk
cp "$APK" release/buspulse-coochbehar.apk
cp "$AAB" release/buspulse-coochbehar.aab
npm run build # vite copies public/ into dist/, so dist/downloads/buspulse-coochbehar.apk is now the new APK

echo "== 6/7 verify signatures and that the web download button serves this exact APK"
if command -v apksigner >/dev/null; then apksigner verify --verbose release/buspulse-coochbehar.apk; fi
jarsigner -verify release/buspulse-coochbehar.aab | head -3
bash scripts/verify-apk-download.sh

echo "== 7/7 bundle"
rm -f buspulse-release-bundle.zip
( cd dist && zip -qr ../release/web-dist.zip . )
zip -qr buspulse-release-bundle.zip release dist README.md firestore.rules
echo "Done: buspulse-release-bundle.zip"
