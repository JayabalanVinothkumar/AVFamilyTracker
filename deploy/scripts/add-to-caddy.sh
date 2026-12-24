#!/usr/bin/env bash
# Adds OpenFamily to the Caddy that already runs on this server. The sites that
# are there stay as they are: one block is added at the end of the Caddyfile.
# The new file is tested before it is used, the old one is kept as a copy, and
# Caddy is reloaded, never restarted. Run with: sudo scripts/add-to-caddy.sh
. "$(dirname "$0")/lib.sh"
[ "$(id -u)" = 0 ] || die "Run it with: sudo $0"
need_env
domain="$(env_get DOMAIN)"; port="$(env_get APP_PORT)"
file=/etc/caddy/Caddyfile

systemctl is-active --quiet caddy || die "Caddy is not running on this server."
[[ "$(systemctl show caddy -p ExecStart --value)" == *"$file"* ]] || die "Caddy does not use $file here. Nothing was changed."
[ -f "$file" ] || die "$file does not exist."
# The whole name only: family.duckdns.org is not my-family.duckdns.org.
if grep -E "(^|[^A-Za-z0-9.-])${domain//./\\.}([^A-Za-z0-9.-]|\$)" "$file" >/dev/null; then die "$domain is already in $file. Nothing was changed."; fi
if grep -E '^[[:space:]]*auto_https[[:space:]]+(off|disable_certs)' "$file" >/dev/null; then
    die "Automatic HTTPS is turned off in $file. Nothing was changed."
fi
healthy || die "OpenFamily does not answer yet. Run scripts/start.sh first."

# The certificate can only be issued if the name leads to this server.
name_ip="$(getent ahostsv4 "$domain" | awk '{print $1}' | sort -u || true)"
[ -n "$name_ip" ] || die "$domain does not lead anywhere yet. Set it up at duckdns.org first."
my_ip="$(curl -4 -fsS --max-time 10 https://checkip.amazonaws.com || true)"
[[ "$my_ip" =~ ^[0-9.]+$ ]] || die "Could not find out this server's public address. Try again in a minute. Nothing was changed."
[ "$name_ip" = "$my_ip" ] || die "$domain leads to ${name_ip//$'\n'/ and }, but this server is $my_ip. Correct it at duckdns.org, wait two minutes and try again. Nothing was changed."

block="
# OpenFamily: start (added by its scripts/add-to-caddy.sh)
$domain {
	encode zstd gzip
	header Strict-Transport-Security \"max-age=31536000\"
	# Live updates (WebSocket) need nothing more: Caddy passes them on.
	reverse_proxy 127.0.0.1:$port
}
# OpenFamily: end"

# Tested as the user Caddy runs as, so that no file ends up owned by root.
user="$(systemctl show caddy -p User --value)"; user="${user:-root}"
new="$(mktemp "$file.new.XXXXXX")"
trap 'rm -f "$new"' EXIT
cat "$file" > "$new"
printf '%s\n' "$block" >> "$new"
chown "$user" "$new"
check() { sudo -H -u "$user" caddy validate --adapter caddyfile --config "$1" 2>&1; }
check "$file" >/dev/null || die "The Caddyfile that is there now does not pass Caddy's own test, so it was not touched. Look at: caddy validate --config $file"
out="$(check "$new")" || { printf '%s\n' "$out" | tail -n 5 >&2; die "Caddy does not accept the new file. Nothing was changed."; }

say "This is added at the end of $file:"
say "$block"
say
read -r -p "Type YES to go on: " answer
[ "$answer" = YES ] || die "Nothing was changed."

old="$file.before-openfamily-$(date +%Y-%m-%d_%H%M%S)"
cp -p "$file" "$old"
# Written into the same file, which keeps its owner and permissions.
cat "$new" > "$file"
if ! systemctl reload caddy; then
    cat "$old" > "$file"
    systemctl reload caddy || true
    die "Caddy did not take the new file. The old one is back, and your other sites kept running."
fi
say "Done. Caddy now fetches the certificate for https://$domain (allow a minute or two)."
say "To undo: sudo cp $old $file && sudo systemctl reload caddy"
