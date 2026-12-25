#!/usr/bin/env bash
# Installs VA Family Tracker, or updates it when it is already there.
#   sudo ./install.sh my-family.duckdns.org     first time
#   sudo ./install.sh                           update
# If a new version does not start, the previous one comes back by itself.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="${VA_TEST_ROOT:-}"   # only for tests
APP="$ROOT/opt/vafamily"; CONF="$ROOT/etc/vafamily.env"; UNIT="$ROOT/etc/systemd/system/vafamily.service"; DATA="$ROOT/var/lib/vafamily"
PORT=3090

[ "$(id -u)" = 0 ] || { echo "Please run this with sudo."; exit 1; }
[ -x ./vafamily ] || { echo "The program file 'vafamily' is missing next to this script."; exit 1; }
VERSION="$(./vafamily version)"

if [ ! -f "$CONF" ]; then
  NAME="${1:-}"
  [[ "$NAME" =~ ^[a-z0-9.-]+\.[a-z]+$ ]] || { echo "Add the web address, for example: sudo ./install.sh my-family.duckdns.org"; exit 1; }
  if ss -ltn 2>/dev/null | grep -q ":$PORT "; then echo "Port $PORT is already in use by another program. Nothing was changed."; exit 1; fi
  mkdir -p "$(dirname "$CONF")"
  printf 'VA_URL=https://%s\nVA_LISTEN=127.0.0.1:%s\nVA_DATA=%s\nVA_ZONE=Europe/Berlin\n' "$NAME" "$PORT" "$DATA" > "$CONF"
  chmod 644 "$CONF"
fi
id vafamily >/dev/null 2>&1 || useradd --system --home-dir /var/lib/vafamily --shell /usr/sbin/nologin vafamily

healthy() { for _ in $(seq 20); do curl -fsS -m 2 "http://127.0.0.1:$PORT/healthz" 2>/dev/null | grep -qF "ok $1" && return 0; sleep 1; done; return 1; }

mkdir -p "$APP" "$(dirname "$UNIT")"
OLD="$(readlink "$APP/current" 2>/dev/null || true)"
if [ -n "$OLD" ] && [ -f "$DATA/family.db" ]; then
  echo "Backing up the family's data first."
  runuser -u vafamily -- env $(cat "$CONF") "$APP/current" backup
fi
install -m 755 ./vafamily "$APP/vafamily-$VERSION.new"
mv -f "$APP/vafamily-$VERSION.new" "$APP/vafamily-$VERSION"
ln -sfn "vafamily-$VERSION" "$APP/current"
install -m 644 vafamily.service "$UNIT"
cat > "$ROOT/usr/local/bin/vafamily" <<EOF
#!/bin/sh
# Runs a command of the app with its settings, for example: sudo vafamily setup-code
set -a; . $CONF; exec runuser -u vafamily -- $APP/current "\$@"
EOF
chmod 755 "$ROOT/usr/local/bin/vafamily"
systemctl daemon-reload
systemctl enable vafamily >/dev/null 2>&1
systemctl restart vafamily

if healthy "$VERSION"; then
  echo "Version $VERSION is running."
  # Keep this version and the one before.
  for f in "$APP"/vafamily-*; do case "$(basename "$f")" in "vafamily-$VERSION"|"$OLD") ;; *) rm -f "$f" ;; esac; done
  if CODE="$("$ROOT/usr/local/bin/vafamily" setup-code 2>/dev/null)"; then echo "Setup code for the first account: $CODE"; fi
  exit 0
fi

echo "Version $VERSION did not start."
if [ -n "$OLD" ] && [ "$OLD" != "vafamily-$VERSION" ] && [ -x "$APP/$OLD" ]; then
  ln -sfn "$OLD" "$APP/current"
  rm -f "$APP/vafamily-$VERSION"
  systemctl restart vafamily
  if healthy "${OLD#vafamily-}"; then echo "The previous version ${OLD#vafamily-} is running again. Your data is unchanged."; else echo "The previous version did not start either."; fi
fi
echo "Details: journalctl -u vafamily -n 30"
exit 1
