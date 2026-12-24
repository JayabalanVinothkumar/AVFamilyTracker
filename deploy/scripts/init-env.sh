#!/usr/bin/env bash
# Writes .env with strong random secrets. Never prints them, never overwrites.
# Usage: scripts/init-env.sh your-name.duckdns.org you@example.com
. "$(dirname "$0")/lib.sh"
domain="${1:-}"; email="${2:-}"
[ -n "$domain" ] && [ -n "$email" ] || die "Usage: scripts/init-env.sh your-name.duckdns.org you@example.com"
[[ "$domain" =~ ^[A-Za-z0-9.-]+$ ]] || die "Give the name only, without https:// or a slash."
[[ "$email" =~ ^[^[:space:]@]+@[^[:space:]@]+$ ]] || die "That does not look like an e-mail address."
[ ! -e "$ENV_FILE" ] || die "$ENV_FILE already exists. It holds your secrets, so it was not touched."

version="$(sed -n 's/^OPENFAMILY_VERSION=//p' "$DEPLOY_DIR/.env.example")"
say "Making the push notification keys (downloads the server image the first time)..."
keys="$(docker run --rm --network none "ghcr.io/nexaflowfrance/openfamily-server:$version" \
    node -e 'const k=require("web-push").generateVAPIDKeys();console.log(k.publicKey+" "+k.privateKey)')"
[[ "$keys" =~ ^[A-Za-z0-9_-]{80,}\ [A-Za-z0-9_-]{40,}$ ]] || die "The push notification keys could not be made."

umask 077
tmp="$(mktemp "$DEPLOY_DIR/.env.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
cat > "$tmp" <<END
DOMAIN=$domain
APP_PORT=3080
OPENFAMILY_VERSION=$version
TZ=Europe/Berlin
REGISTRATION_ENABLED=true

# Secrets: never share this file. Backups keep a copy.
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 32)
VAPID_PUBLIC_KEY=${keys% *}
VAPID_PRIVATE_KEY=${keys#* }
VAPID_SUBJECT=mailto:$email
END
mv "$tmp" "$ENV_FILE"
say "Done. Your settings and secrets are in $ENV_FILE (readable by you only)."
