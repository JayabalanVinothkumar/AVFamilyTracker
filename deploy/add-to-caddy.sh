#!/usr/bin/env bash
# Adds the app as one more site to the Caddy that already runs here. The
# other sites stay as they are. Undo: put the printed copy back.
set -euo pipefail
FILE="${CADDYFILE:-/etc/caddy/Caddyfile}"; CONF="${VA_CONF:-/etc/vafamily.env}"
[ "$(id -u)" = 0 ] || { echo "Please run this with sudo."; exit 1; }
. "$CONF"
NAME="${VA_URL#https://}"
if grep -qE "(^|[[:space:],/])${NAME//./\\.}([[:space:],{:]|\$)" "$FILE"; then echo "$NAME is already in $FILE. Nothing was changed."; exit 0; fi
BLOCK="
# VA Family, own app: start
$NAME {
	encode zstd gzip
	header Strict-Transport-Security \"max-age=31536000\"
	reverse_proxy $VA_LISTEN
}
# VA Family, own app: end"
echo "This is added at the end of $FILE:"; echo "$BLOCK"; echo
read -rp "Type YES to go on: " ANSWER
[ "$ANSWER" = YES ] || { echo "Nothing was changed."; exit 1; }
COPY="$FILE.before-va-family-$(date +%Y%m%d-%H%M%S)"
cp -p "$FILE" "$COPY"
printf '%s\n' "$BLOCK" >> "$FILE"
if caddy validate --config "$FILE" --adapter caddyfile >/dev/null 2>&1 && systemctl reload caddy; then
  echo "Done. Open $VA_URL in a minute or two."
  echo "To undo: sudo cp -p $COPY $FILE && sudo systemctl reload caddy"
else
  cp -p "$COPY" "$FILE"; systemctl reload caddy || true
  echo "Caddy did not accept the change, so the old settings are back."; exit 1
fi
