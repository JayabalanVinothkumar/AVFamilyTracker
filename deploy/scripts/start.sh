#!/usr/bin/env bash
# Starts OpenFamily, or applies a change made in .env.
. "$(dirname "$0")/lib.sh"
need_env
start_and_wait
healthy || die "The containers run, but the app does not answer. Look at: docker logs openfamily-server"
say "OpenFamily is running on this server. Its address, once Caddy knows it: https://$(env_get DOMAIN)"
