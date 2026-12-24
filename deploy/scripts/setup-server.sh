#!/usr/bin/env bash
# Prepares a fresh Ubuntu server: Docker, and 2 GB of swap if there is none. Run once, with sudo.
# Skips whatever is already there, and changes no firewall rule.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run it with: sudo $0" >&2; exit 1; }

if [ -n "$(swapon --show --noheadings)" ]; then
    echo "Swap: already on, left as it is."
elif [ -e /swapfile ]; then
    echo "Swap: /swapfile exists but is not in use. Left alone, please check it." >&2; exit 1
else
    fallocate -l 2G /swapfile
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
    swapon /swapfile
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
    echo "Swap: 2 GB created, kept after a reboot."
fi

if docker compose version >/dev/null 2>&1; then
    echo "Docker: already installed, left as it is."
else
    # Ubuntu would otherwise restart other services by itself after an install.
    export NEEDRESTART_MODE=l
    script="$(mktemp)"
    curl -fsSL https://get.docker.com -o "$script"
    sh "$script"
    rm -f "$script"
    echo "Docker: installed."
fi
systemctl enable docker >/dev/null 2>&1 || true

if [ -n "${SUDO_USER:-}" ] && ! id -nG "$SUDO_USER" | grep -w docker >/dev/null; then
    usermod -aG docker "$SUDO_USER"
    echo "Now log out and log in again, so that $SUDO_USER may use Docker."
fi
