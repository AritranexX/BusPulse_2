#!/usr/bin/env bash
# One-time: create the release keystore used to sign the APK/AAB. KEEP IT PRIVATE AND BACKED UP:
# losing it means you can never ship an update to installed phones / the same Play listing.
set -euo pipefail
cd "$(dirname "$0")/.."
KS=${1:-keystore/buspulse-release.jks}
mkdir -p "$(dirname "$KS")"
read -rsp "Choose a keystore password (min 8 chars): " PW; echo
keytool -genkeypair -v -storetype JKS -keystore "$KS" -alias buspulse -keyalg RSA -keysize 2048 -validity 10000 \
  -storepass "$PW" -keypass "$PW" -dname "CN=BusPulse Cooch Behar, OU=Transit, O=BusPulse, L=Cooch Behar, ST=West Bengal, C=IN"
cat > android/keystore.properties <<EOP
storeFile=$(realpath "$KS")
storePassword=$PW
keyAlias=buspulse
keyPassword=$PW
EOP
echo "Keystore: $KS   (android/keystore.properties written, git-ignored)"
echo "For GitHub Actions: base64 -w0 $KS  -> secret BUSPULSE_KEYSTORE_B64, plus secrets BUSPULSE_STORE_PASSWORD."
