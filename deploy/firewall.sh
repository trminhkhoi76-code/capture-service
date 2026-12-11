#!/bin/bash
set -euo pipefail
browser_uid=$(id -u capture-browser)
egress_uid=$(id -u capture-egress)
# Dedicated table only; do not flush the host firewall.
{
  if nft list table inet capture_guard >/dev/null 2>&1; then
    echo 'delete table inet capture_guard'
  fi
  cat <<EOF
table inet capture_guard {
  chain output {
    type filter hook output priority -10; policy accept;
    meta skuid $browser_uid ip daddr 127.0.0.1 tcp dport 3180 accept
    meta skuid $browser_uid counter reject
    meta skuid $egress_uid ip daddr 127.0.0.1 tcp sport 3180 ct state established accept
    meta skuid $egress_uid ip daddr { 169.254.169.254, 127.0.0.53, 127.0.0.1 } udp dport 53 accept
    meta skuid $egress_uid ip daddr { 169.254.169.254, 127.0.0.53, 127.0.0.1 } tcp dport 53 accept
    meta skuid $egress_uid meta nfproto ipv6 counter reject
    meta skuid $egress_uid ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.0.2.0/24, 192.88.99.0/24, 192.168.0.0/16, 198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/3 } counter reject
    meta skuid $egress_uid meta nfproto ipv4 tcp dport { 80, 443 } accept
    meta skuid $egress_uid counter reject
  }
}
EOF
} | nft -f -
