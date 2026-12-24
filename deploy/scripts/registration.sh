#!/usr/bin/env bash
# Opens or closes sign-ups. Usage: scripts/registration.sh open|close
. "$(dirname "$0")/lib.sh"
need_env
case "${1:-}" in
    open) env_set REGISTRATION_ENABLED true; state=open ;;
    close) env_set REGISTRATION_ENABLED false; state=closed ;;
    *) die "Usage: scripts/registration.sh open|close" ;;
esac
start_and_wait
healthy || die "The app does not answer. Look at: docker logs openfamily-server"
say "Sign-ups are now $state. People you invite from the Family page can always join."
