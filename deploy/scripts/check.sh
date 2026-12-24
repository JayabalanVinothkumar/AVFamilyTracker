#!/usr/bin/env bash
# Checks the running install. Changes nothing.
. "$(dirname "$0")/lib.sh"
need_env
domain="$(env_get DOMAIN)"; bad=0
ok() { say "  OK    $*"; }
no() { say "  CHECK $*"; bad=1; }

say "OpenFamily $(env_get OPENFAMILY_VERSION) at https://$domain"
if healthy; then ok "the app answers"; else no "the app does not answer: docker logs openfamily-server"; fi
if curl -fsS --max-time 15 "https://$domain/health" >/dev/null 2>&1; then ok "the HTTPS certificate is valid"
else no "https://$domain is not reachable with a valid certificate (DuckDNS, scripts/add-to-caddy.sh, or wait a minute)"; fi

published="$(docker ps --filter label=com.docker.compose.project=openfamily --format '{{.Names}} {{.Ports}}' | grep -E '(0\.0\.0\.0|\[::\]):' || true)"
if [ -z "$published" ]; then ok "no container is open to the outside (not the app, not the API, not the database)"; else no "also published: $published"; fi

if app_get /api/auth/config | grep '"passwordSignup":false' >/dev/null; then ok "sign-ups are closed"
else no "sign-ups are open: once your account exists, run scripts/registration.sh close"; fi

last="$(find "$BACKUP_DIR" -maxdepth 1 -name 'openfamily-*.dump' -mtime -2 2>/dev/null | sort | tail -n 1)"
if [ -n "$last" ]; then ok "a backup from the last two days exists"; else no "no recent backup in $BACKUP_DIR"; fi
if crontab -l 2>/dev/null | grep '# openfamily-backup$' >/dev/null; then ok "the nightly backup is scheduled"; else no "no nightly backup: run scripts/install-cron.sh"; fi

say; say "Memory:"
docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}' openfamily-db openfamily-server openfamily-client
say; free -h
exit "$bad"
