#!/usr/bin/env bash
# Puts this app in the place of the one that now answers at the same web
# address. The other app is stopped, never deleted.
#   sudo ./take-over.sh 3080    3080 is the port of the other app
#   sudo ./take-over.sh back    the other app takes its place again
set -euo pipefail
FILE="${CADDYFILE:-/etc/caddy/Caddyfile}"; CONF="${VA_CONF:-/etc/vafamily.env}"; KEPT="${VA_KEPT:-/etc/vafamily.before}"
[ "$(id -u)" = 0 ] || { echo "Please run this with sudo."; exit 1; }
. "$CONF"
NAME="${VA_URL#https://}"; MINE="${VA_LISTEN##*:}"

# Changes the port, only inside the block of this web address.
swap() {
  awk -v name="$NAME" -v from="$1" -v to="$2" '
    { line = $0; code = $0; sub(/(^|[ \t])#.*/, "", code) }
    depth == 0 && code ~ /[{]/ { head = code; gsub(/[{,]/, " ", head); n = split(head, w, /[ \t]+/); in_block = 0
      for (i = 1; i <= n; i++) { h = w[i]; sub(/^https:\/\//, "", h); if (h == name) in_block = 1 } }
    in_block && code ~ ("(127[.]0[.]0[.]1|localhost):" from "([ \t]|$)") { sub("(127[.]0[.]0[.]1|localhost):" from, "127.0.0.1:" to, line); count++ }
    { print line; o = gsub(/[{]/, "", code); c = gsub(/[}]/, "", code); depth += o - c; if (depth == 0) in_block = 0 }
    END { exit count ? 0 : 3 }' "$FILE"
}

# Puts the new settings in place, or leaves everything as it was.
apply() {
  local new copy; new="$(mktemp)"
  if ! swap "$1" "$2" > "$new"; then rm -f "$new"; echo "The block for $NAME in $FILE does not send to port $1. Nothing was changed."; return 1; fi
  echo "This changes in $FILE:"; diff "$FILE" "$new" || true
  copy="$FILE.before-va-family-$(date +%Y%m%d-%H%M%S)"
  cp -p "$FILE" "$copy"; cat "$new" > "$FILE"; rm -f "$new"
  if caddy validate --config "$FILE" --adapter caddyfile >/dev/null 2>&1 && systemctl reload caddy; then echo "The old settings are kept in $copy"; return 0; fi
  cat "$copy" > "$FILE"; systemctl reload caddy || true
  echo "Caddy did not accept the change, so the old settings are back."; return 1
}

if [ "${1:-}" = back ]; then
  [ -f "$KEPT" ] || { echo "There is nothing to put back."; exit 1; }
  { read -r PORT; mapfile -t REST; } < "$KEPT"
  for line in "${REST[@]}"; do read -r id policy <<<"$line"; docker update --restart="$policy" "$id" >/dev/null; docker start "$id" >/dev/null; done
  echo "Waiting for the other app."
  for i in $(seq 90); do curl -fsS -o /dev/null -m 3 "http://127.0.0.1:$PORT/" 2>/dev/null && break; [ "$i" = 90 ] && { echo "It does not answer on port $PORT yet, so the web address was not changed."; exit 1; }; sleep 1; done
  apply "$MINE" "$PORT"
  rm -f "$KEPT"
  echo "Done. The other app is back at $VA_URL."
  exit 0
fi

PORT="${1:-}"
[[ "$PORT" =~ ^[0-9]+$ ]] || { echo "Add the port of the other app, for example: sudo ./take-over.sh 3080"; exit 1; }
[ ! -f "$KEPT" ] || { echo "This was already done. To go back: sudo $0 back"; exit 1; }
curl -fsS -m 5 "http://$VA_LISTEN/healthz" >/dev/null || { echo "This app does not answer yet. Nothing was changed."; exit 1; }
first="$(docker ps -q --filter "publish=$PORT")"
[ "$(wc -w <<<"$first")" = 1 ] || { echo "Found no single container on port $PORT. Nothing was changed."; exit 1; }
group="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$first")"
if [ -n "$group" ]; then ids="$(docker ps -q --filter "label=com.docker.compose.project=$group")"; else ids="$first"; fi
echo "The app at $VA_URL will be replaced. These containers are stopped, not deleted:"
for id in $ids; do docker inspect -f '  {{.Name}}' "$id"; done
read -rp "Type YES to go on: " ANSWER
[ "$ANSWER" = YES ] || { echo "Nothing was changed."; exit 1; }
{ echo "$PORT"; for id in $ids; do docker inspect -f '{{.Name}} {{.HostConfig.RestartPolicy.Name}}' "$id" | sed 's,^/,,'; done; } > "$KEPT"
apply "$PORT" "$MINE" || { rm -f "$KEPT"; exit 1; }
for id in $ids; do docker update --restart=no "$id" >/dev/null; docker stop "$id" >/dev/null; done
echo "Done. Open $VA_URL. To go back: sudo $(readlink -f "$0") back"
