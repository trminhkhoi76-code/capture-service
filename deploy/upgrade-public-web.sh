#!/usr/bin/env bash
set -Eeuo pipefail

if [[ $# -ne 1 || $(id -u) -ne 0 ]]; then
  echo "Usage: sudo $0 REVIEWED_SOURCE_DIRECTORY" >&2
  exit 2
fi

stage=$(realpath "$1")
install_dir=/opt/capture-service
units=()
for name in capture-browser capture-egress capture-firewall; do
  units+=("$name.service")
done
modules=(browser egress full-page ipc job media public-url worker)
config=(browser worker)

test -f "$install_dir/node_modules/playwright/package.json"
for name in "${modules[@]}"; do
  node --check "$stage/src/$name.js"
done
for name in "${units[@]}"; do
  test -f "$stage/deploy/$name"
done
bash -n "$stage/deploy/firewall.sh"

backup=$(mktemp -d /var/backups/capture-release.XXXXXXXX)
inputs=()
destinations=()
modes=()
for name in "${modules[@]}"; do
  inputs+=("$stage/src/$name.js")
  destinations+=("$install_dir/src/$name.js")
  modes+=(0644)
done
for name in "${units[@]}"; do
  inputs+=("$stage/deploy/$name")
  destinations+=("/etc/systemd/system/$name")
  modes+=(0644)
done
inputs+=("$stage/deploy/firewall.sh")
destinations+=("$install_dir/deploy/firewall.sh")
modes+=(0755)
save_file() {
  local file=$1
  install -d -m 0700 "$backup$(dirname "$file")"
  cp -a -- "$file" "$backup$file"
}
for file in "${destinations[@]}"; do
  if [[ -f $file ]]; then save_file "$file"; fi
done
for name in "${config[@]}"; do
  save_file "/etc/capture-service/$name.env"
done

restore() {
  local status=$?
  trap - ERR
  set +e
  systemctl stop capture-worker.service capture-browser.service capture-egress.service
  for file in "${destinations[@]}"; do
    if [[ -f $backup$file ]]; then cp -a "$backup$file" "$file"; else rm -f -- "$file"; fi
  done
  for name in "${config[@]}"; do
    file="/etc/capture-service/$name.env"
    cp -a "$backup$file" "$file"
  done
  systemctl daemon-reload
  systemctl restart capture-firewall.service
  systemctl start capture-browser.service capture-worker.service
  echo "Previous Capture release restored from $backup" >&2
  exit "$status"
}
trap restore ERR

systemctl stop capture-worker.service capture-browser.service
if systemctl is-active --quiet capture-egress.service; then systemctl stop capture-egress.service; fi
id capture-egress >/dev/null 2>&1 || useradd -r -M -U -s /usr/sbin/nologin capture-egress
for index in "${!inputs[@]}"; do
  install -o root -g root -m "${modes[$index]}" "${inputs[$index]}" "${destinations[$index]}"
done
for name in "${config[@]}"; do
  file="/etc/capture-service/$name.env"
  sed -i '/^CAPTURE_PUBLIC_WEB=/d' "$file"
  printf '\nCAPTURE_PUBLIC_WEB=true\n' >>"$file"
done

systemctl daemon-reload
systemctl restart capture-firewall.service
systemctl start capture-browser.service
runuser -u capture-worker -g capture-worker -G capture-ipc -- curl --silent --show-error --fail \
  --retry 15 --retry-all-errors --retry-delay 1 --max-time 2 \
  --unix-socket /run/capture-browser/renderer.sock http://localhost/health
echo

smoke_dir=$(mktemp -d /var/tmp/capture-public-web.XXXXXXXX)
chown capture-worker:capture-worker "$smoke_dir"
(
  cd "$smoke_dir"
  runuser -u capture-worker -g capture-worker -G capture-ipc -- node \
    "$install_dir/scripts/smoke.js" 'https://www.iana.org/domains/reserved'
)
systemctl start capture-worker.service
systemctl is-active capture-egress.service capture-browser.service capture-worker.service
trap - ERR
echo "Previous release backed up at $backup"
