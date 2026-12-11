#!/usr/bin/env bash
# Initial dedicated Debian 12 VM installation. Does not start the AWS worker.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $(id -u) != 0 ]] || { echo 'Run as SSH user, not root'; exit 1; }
. /etc/os-release
[[ "$ID" == debian && "$VERSION_ID" == 12 ]] || { echo 'Requires Debian 12'; exit 1; }
[[ ! -e /opt/capture-service && ! -e /etc/capture-service ]] || { echo 'Existing/partial deployment: inspect it before updating; no files changed'; exit 1; }
node_bin=$(command -v node)
[[ "$node_bin" == /usr/bin/node || "$node_bin" == /usr/local/bin/node ]] || { echo 'Install Node 22 system-wide first'; exit 1; }
[[ $(node -p 'process.versions.node.split(".")[0]') == 22 ]] || { echo 'Node 22 required'; exit 1; }
sudo apt-get update
sudo apt-get install -y git curl ca-certificates nftables procps psmisc sysstat fonts-noto-cjk file
if [[ -f package-lock.json ]]; then npm ci --ignore-scripts; else npm install --ignore-scripts; fi
npm test
sudo env PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin "$node_bin" node_modules/playwright/cli.js install-deps chromium
PLAYWRIGHT_BROWSERS_PATH="$PWD/.browsers" node node_modules/playwright/cli.js install --only-shell chromium
sudo groupadd -f capture-ipc
id capture-browser >/dev/null 2>&1 || sudo useradd -r -M -g capture-ipc -s /usr/sbin/nologin capture-browser
id capture-worker >/dev/null 2>&1 || sudo useradd -r -M -U -s /usr/sbin/nologin capture-worker
id capture-egress >/dev/null 2>&1 || sudo useradd -r -M -U -s /usr/sbin/nologin capture-egress
sudo install -d -m 0755 /opt/capture-service
sudo cp -a src scripts deploy node_modules .browsers package.json /opt/capture-service/
sudo chown -R root:root /opt/capture-service
sudo chmod -R go-w /opt/capture-service
sudo install -d -m 0700 /etc/capture-service
sudo install -m 0600 deploy/browser.env.example /etc/capture-service/browser.env
sudo install -m 0600 deploy/worker.env.example /etc/capture-service/worker.env
sudo install -m 0644 deploy/*.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now capture-browser.service
for i in $(seq 1 25); do
  if sudo -u capture-worker -g capture-ipc curl --silent --fail --max-time 2 --unix-socket /run/capture-browser/renderer.sock http://localhost/health; then echo; break; fi
  sleep 1
done
sudo systemctl is-active capture-browser.service
sudo -u capture-worker -g capture-ipc curl --fail --silent --show-error --max-time 2 --unix-socket /run/capture-browser/renderer.sock http://localhost/health
echo
sudo install -d -m 0700 -o capture-worker -g capture-worker /var/tmp/capture-smoke
sudo -u capture-worker -g capture-ipc sh -c 'cd /var/tmp/capture-smoke && node /opt/capture-service/scripts/smoke.js'
sudo file /var/tmp/capture-smoke/smoke.png
echo 'Browser smoke completed; AWS worker remains disabled.'
