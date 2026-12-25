#!/usr/bin/env bash
# Builds the Android app: dist/va-family-<version>.apk
#
#   tools/android.sh <framework.jar> <key folder>
#
# Works with the tools of Ubuntu, without Android Studio:
#   apt install openjdk-21-jdk-headless aapt apksigner zipalign dalvik-exchange
# <framework.jar> describes Android itself, only for compiling: android.jar of an
# Android SDK (34 or newer), or org.robolectric:android-all from Maven Central.
# <key folder> holds the key that signs the app. It is made on the first run.
# KEEP IT, AND KEEP IT PRIVATE: phones only accept updates signed with the same key.
set -euo pipefail
cd "$(dirname "$0")/.."
FRAMEWORK="$(realpath "${1:?framework.jar is missing}")"; KEYS="${2:?key folder is missing}"
VERSION="$(cat VERSION)"; IFS=. read -r A B C <<<"$VERSION"
umask 077
mkdir -p "$KEYS" dist
if [ ! -f "$KEYS/va-family.p12" ]; then
  head -c 24 /dev/urandom | base64 >"$KEYS/password.txt"
  keytool -genkeypair -keystore "$KEYS/va-family.p12" -storetype PKCS12 -storepass:file "$KEYS/password.txt" -alias vafamily -keyalg RSA -keysize 3072 -validity 18250 -dname "CN=VA Family Tracker"
fi
umask 022
W="$(mktemp -d)"; trap 'rm -rf "${W:?}"' EXIT
mkdir "$W/gen" "$W/classes"
aapt package -f -m -M android/AndroidManifest.xml -S android/res -I "$FRAMEWORK" -J "$W/gen" -F "$W/app.apk" \
  --min-sdk-version 26 --target-sdk-version 34 --version-code $((A * 10000 + B * 100 + C)) --version-name "$VERSION"
javac -nowarn -Xlint:-options --release 8 -encoding UTF-8 -classpath "$FRAMEWORK" -d "$W/classes" "$W"/gen/app/vafamily/R.java android/src/app/vafamily/*.java
mkdir "$W/test"; javac -d "$W/test" android/src/app/vafamily/Net.java android/test/NetTest.java && java -cp "$W/test" app.vafamily.NetTest
dalvik-exchange --dex --min-sdk-version=26 --output="$W/classes.dex" "$W/classes"
(cd "$W" && aapt add app.apk classes.dex >/dev/null)
zipalign -f 4 "$W/app.apk" "$W/aligned.apk"
apksigner sign --ks "$KEYS/va-family.p12" --ks-pass "file:$KEYS/password.txt" --out "dist/va-family-$VERSION.apk" "$W/aligned.apk"
apksigner verify "dist/va-family-$VERSION.apk"
rm -f "dist/va-family-$VERSION.apk.idsig"
echo "dist/va-family-$VERSION.apk"
