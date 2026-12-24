#!/usr/bin/env bash
# Updates OpenFamily: download, back up, restart, check. If the check fails, the
# old version and the data from just before the update come back by themselves.
# Usage: scripts/update.sh [version]   (default: the latest official release)
. "$(dirname "$0")/lib.sh"
need_env
old="$(env_get OPENFAMILY_VERSION)"
new="${1:-}"
if [ -z "$new" ]; then
    new="$(git ls-remote --tags --refs https://github.com/NexaFlowFrance/OpenFamily.git 'v*' \
        | sed -n 's|.*refs/tags/v\([0-9]*\.[0-9]*\.[0-9]*\)$|\1|p' | sort -V | tail -n 1)" || true
fi
[[ "$new" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Could not tell which version to install (got: '$new')."
[ "$new" != "$old" ] || { say "Already on the latest version ($old)."; exit 0; }

say "Updating from $old to $new"
OPENFAMILY_VERSION="$new" dc pull server client || die "Download failed. Nothing was changed."
"$DEPLOY_DIR/scripts/backup.sh" before-update
backup="$(find "$BACKUP_DIR" -maxdepth 1 -name 'openfamily-before-update-*.dump' | sort -r | head -n 1)"

env_set OPENFAMILY_VERSION "$new"
if start_and_wait && healthy; then
    say "OpenFamily $new is running. Release notes: https://github.com/NexaFlowFrance/OpenFamily/releases"
    exit 0
fi

say "Version $new does not work here. Going back to $old..." >&2
dc logs --tail=50 server > "$BACKUP_DIR/failed-update-$new.log" 2>&1 || true
env_set OPENFAMILY_VERSION "$old"
# The new version may have changed the database, so the data goes back too.
swap_in_dump "$backup" || die "The data could not be put back. Your backup is $backup"
start_and_wait && healthy || die "The old version does not answer either. Your backup is $backup"
psql_admin -q -c "DROP DATABASE IF EXISTS ${DB}_replaced WITH (FORCE)"
say "Back on $old with your data. What went wrong is in $BACKUP_DIR/failed-update-$new.log" >&2
exit 1
