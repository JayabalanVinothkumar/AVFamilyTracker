# shellcheck shell=bash disable=SC2034
# Shared by the other scripts. Not meant to be run.
set -euo pipefail
DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$DEPLOY_DIR/.env"
BACKUP_DIR="${OPENFAMILY_BACKUP_DIR:-$HOME/openfamily-backups}"
DB=openfamily

say() { printf '%s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

dc() { docker compose --project-directory "$DEPLOY_DIR" -f "$DEPLOY_DIR/docker-compose.yml" "$@"; }
need_env() { [ -f "$ENV_FILE" ] || die "$ENV_FILE does not exist. Run scripts/init-env.sh first."; }
env_get() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1; }
env_set() { # name value (plain values only: letters, digits, dots, dashes)
    grep -q "^$1=" "$ENV_FILE" || die "$1 is missing in $ENV_FILE"
    sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"
}

# Starts or updates the containers and waits until all are healthy.
start_and_wait() { dc up -d --wait --wait-timeout 420; }
# Asks through the web pages' own port, so it tests the pages, the API and the
# database, but not Caddy. check.sh tests the public address.
app_get() { curl -fsS --noproxy '*' --max-time 5 "http://127.0.0.1:$(env_get APP_PORT)$1" 2>/dev/null; }
healthy() {
    for _ in $(seq 1 12); do
        if app_get /health | grep '"ok"' >/dev/null; then return 0; fi
        sleep 5
    done
    return 1
}

psql_admin() { dc exec -T -e PGOPTIONS=--client-min-messages=warning postgres psql -X -v ON_ERROR_STOP=1 -U openfamily -d postgres "$@"; }

# Backups, oldest first by file name date within a kind. Older ones end in .dump.
list_backups() { # kind, or '*' for all
    find "$BACKUP_DIR" -maxdepth 1 -type f \( -name "openfamily-$1-*.dump.gz" -o -name "openfamily-$1-*.dump" \) 2>/dev/null | sort
}
# Unpacks a backup. -f lets the older, unzipped files through as they are.
read_dump() { gzip -dcf < "$1"; }

# Loads a dump into a new, separate database. The live one is not touched.
load_dump() { # file database
    psql_admin -q -c "DROP DATABASE IF EXISTS $2 WITH (FORCE)" -c "CREATE DATABASE $2 OWNER openfamily"
    read_dump "$1" | dc exec -T postgres pg_restore --exit-on-error --no-owner -U openfamily -d "$2"
}

# Replaces the live database with a dump. The dump is loaded next to the live
# database first, so a damaged file changes nothing. Leaves the API stopped.
swap_in_dump() { # file
    load_dump "$1" "${DB}_incoming" || { psql_admin -q -c "DROP DATABASE IF EXISTS ${DB}_incoming WITH (FORCE)"; return 1; }
    dc stop server >/dev/null
    psql_admin -q -c "DROP DATABASE IF EXISTS ${DB}_replaced WITH (FORCE)"
    # One transaction: either both names change or neither does.
    psql_admin -q --single-transaction \
        -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$DB'" \
        -c "ALTER DATABASE $DB RENAME TO ${DB}_replaced" \
        -c "ALTER DATABASE ${DB}_incoming RENAME TO $DB" >/dev/null
}
