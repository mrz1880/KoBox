#!/usr/bin/env bash
# Prepares a fresh Debian 13 container for the E2E runs.
# Idempotent: safe to run more than once.
set -euo pipefail

# Since Phase 1 the rtorrent-<user> unit is provisioned by KoBox itself
# (ProvisionRtorrentInstance) — no dummy unit needed anymore.

# Phase 2 fixtures: the blocklist E2E hosts local TLS servers on
# 127.0.0.2 (NOT .1: the domain drops loopback .1 as unusable, like the
# legacy did) and resolves neutral fixture names to it via /etc/hosts.
# dns.lookup (getaddrinfo) honors /etc/hosts, so no DNS server is needed.
for fixture_host in lists.example.net dyn.example.org ntfy.example.net; do
    if ! grep -q "${fixture_host}" /etc/hosts; then
        echo "127.0.0.2 ${fixture_host}" >> /etc/hosts
    fi
done

# The worker contacts a tracker at a public address only: its fixture answers on
# one of the documentation range, held by the container itself.
ip address replace 203.0.113.7/32 dev lo
if ! grep -q "tracker.example.org" /etc/hosts; then
    echo "203.0.113.7 tracker.example.org" >> /etc/hosts
fi

# Network-file targets rendered by the Tracker and Security contexts
# (bind/dnscrypt/pgl are not installed as services in the container — files
# are the truth; NetworkServiceAdapter skips their absent units explicitly).
mkdir -p /etc/pgl /etc/dnscrypt-proxy /etc/bind /etc/kobox

# The host key pair kobox install lays down: a member's password travels to the
# worker sealed with it. Never regenerated once present, like on the real box.
if [ ! -f /etc/kobox/debrid-key.pem ]; then
    openssl genrsa -out /etc/kobox/debrid-key.pem 4096 2>/dev/null
    chmod 600 /etc/kobox/debrid-key.pem
fi
openssl rsa -in /etc/kobox/debrid-key.pem -pubout -out /etc/kobox/debrid-pub.pem 2>/dev/null
chmod 644 /etc/kobox/debrid-pub.pem

# fail2ban is exercised with `fail2ban-client -t` (config check) only — the
# service stays down so bans never interfere with the container's own tests.
# The nginx-http-auth jail needs its log file to exist (no nginx in the
# container; present on the real box).
mkdir -p /var/log/nginx
touch /var/log/nginx/error.log
systemctl stop fail2ban 2>/dev/null || true
systemctl disable fail2ban 2>/dev/null || true

echo "e2e-setup done"
