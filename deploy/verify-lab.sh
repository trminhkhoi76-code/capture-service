#!/usr/bin/env bash
# Read-only diagnostics; run on the deployed VM as SSH user with sudo.
set -euo pipefail
echo '=== Host ==='
uname -r
nproc
free -m
sysctl user.max_user_namespaces
echo '=== Services ==='
sudo systemctl show capture-browser capture-worker -p Id -p ActiveState -p MainPID -p User -p MemoryCurrent -p MemoryMax -p TasksCurrent -p NRestarts
echo '=== Browser cgroup processes ==='
cg=$(systemctl show capture-browser -p ControlGroup --value)
[[ -n "$cg" && "$cg" != / ]] || { echo 'No active browser cgroup'; exit 1; }
found=0
renderer=0
for pid in $(sudo cat "/sys/fs/cgroup${cg}/cgroup.procs"); do
  args=$(sudo cat "/proc/$pid/cmdline" 2>/dev/null | tr '\0' ' ') || continue
  [[ "$args" == *chrome-headless-shell* ]] || continue
  found=1
  printf 'PID %s\n' "$pid"
  if [[ " $args" == *" --no-sandbox "* ]]; then echo 'FAIL: --no-sandbox present'; exit 1; fi
  if [[ "$args" == *--type=renderer* ]]; then renderer=1; fi
  sudo grep -E '^(Uid|NSpid|NoNewPrivs|Seccomp|Seccomp_filters|CapEff):' "/proc/$pid/status" || true
  sudo ls -l "/proc/$pid/ns/" || true
done
[[ $found == 1 ]] || { echo 'No Chromium process observed'; exit 1; }
[[ $renderer == 1 ]] || echo 'Renderer not observed; rerun during an active screenshot.'
echo '=== Egress rules ==='
sudo nft list table inet capture_guard
echo '=== Metadata HTTP denial (no token endpoint) ==='
if sudo -u capture-browser curl --noproxy '*' --connect-timeout 2 --max-time 3 -sS -o /dev/null -H 'Metadata-Flavor: Google' http://169.254.169.254/; then
  echo 'FAIL: metadata HTTP reachable'; exit 1
else
  echo 'Metadata HTTP request failed; corroborate with nftables counters.'
fi
sudo nft list table inet capture_guard
echo '=== Smoke file ==='
sudo file /var/tmp/capture-smoke/smoke.png
echo 'Review namespace evidence; absence of --no-sandbox alone is not proof.'
