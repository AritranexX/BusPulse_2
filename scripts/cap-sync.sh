#!/usr/bin/env bash
# Copies dist/ into the Android project (npx cap sync android) WITHOUT the downloadable APK.
# If public/downloads/buspulse-coochbehar.apk exists, `npm run build` puts it in dist/downloads, and a plain
# `cap sync` would then pack the old APK inside the new APK's assets.
set -euo pipefail
cd "$(dirname "$0")/.."
npx cap sync android
rm -rf android/app/src/main/assets/public/downloads
echo "cap sync done (downloads/ kept out of the app)."
