# Capture Service

Learning-oriented screenshot service on a dedicated Google Compute Engine VM (2 vCPU, 2 GiB RAM). AWS SQS -> Node worker -> Unix socket -> sandboxed Chromium -> private S3 -> delete SQS message. No public HTTP endpoint. Concurrency is one. Node 22 / Playwright 1.65.2 / Chromium Headless Shell. This is a dev baseline, not a hardened multi-tenant service.

## Job contract

```json
{"jobId":"demo-1","url":"https://example.com/","width":1280,"height":720,"deviceScaleFactor":1}
```

The default mode accepts explicitly allowed HTTPS origins. Set `CAPTURE_PUBLIC_WEB=true` in the browser and worker environments to accept public HTTP and HTTPS sites with IPv4 connectivity. The job's width, height and device scale factor define the initial viewport, capped at 4.2 million pixels. The renderer scrolls down in overlapping steps to trigger lazy loading, waits briefly for the bottom to settle, then returns to the top. The first pass takes up to nine seconds. The renderer makes one shorter pass if the page has grown while waiting for video. The PNG covers the document's full height at the requested width. It is limited to 12 million output pixels, 16,384 output pixels in height and 20 MiB. A page that exceeds those limits or keeps growing returns a capture failure. Each job gets a fresh context, and the browser is recycled after 30 attempts. WebSockets and service workers are disabled.

Capture requests reduced motion and disables CSS animations, CSS transitions and Web Animations while taking the PNG. After scrolling, it looks for video within the capture area for up to six seconds and gives detected video up to twelve seconds total, subject to the job deadline. A timed-out video still produces the full-page PNG, tagged with `video-status=timeout` for the console to display.

## 1. Create a dedicated VM (billable)

Run in Cloud Shell after checking project, zone, quota and billing. If a suitable VM exists, skip creation. Debian 12 is officially supported by Playwright; CentOS is intentionally not the deployment target.

```bash
gcloud config get-value project
gcloud compute instances create capture-dev \
  --zone=asia-southeast1-b \
  --machine-type=e2-custom-2-2048 \
  --image-family=debian-12 --image-project=debian-cloud \
  --boot-disk-size=20GB --boot-disk-type=pd-balanced \
  --no-service-account --no-scopes \
  --metadata=enable-oslogin=TRUE
gcloud compute ssh capture-dev --zone=asia-southeast1-b
```

A public IP is used for outbound access in this simple lab; do not open application ports. Prefer IAP-restricted SSH, review inherited VPC firewall rules. No GCE service account is needed for this cross-cloud worker. Stop/delete VM when finished; disk/IP may still incur costs.

## 2. Install runtime and dependencies

Install Node.js 22 x64 from https://nodejs.org/en/download (verify signed release checksums; install to /usr/local or /usr so systemd PATH can find node). Do not install Node only in your personal nvm directory.

```bash
sudo apt-get update
sudo apt-get install -y git curl ca-certificates nftables procps psmisc sysstat fonts-noto-cjk
node --version  # v22.x
git clone https://github.com/trminhkhoi76-code/capture-service.git
cd capture-service
npm install --ignore-scripts
npm test
sudo env PATH="$PATH" node node_modules/playwright/cli.js install-deps chromium
PLAYWRIGHT_BROWSERS_PATH="$PWD/.browsers" node node_modules/playwright/cli.js install --only-shell chromium
```

Do not execute npm as root. The first install generates a package-lock.json; commit the reviewed lock in a follow-up before production, then use npm ci. Direct deps are pinned but transitive deps are not yet locked.

## 3. Install services (dedicated VM only)

```bash
sudo groupadd -f capture-ipc
id capture-browser >/dev/null 2>&1 || sudo useradd -r -M -g capture-ipc -s /usr/sbin/nologin capture-browser
id capture-worker >/dev/null 2>&1 || sudo useradd -r -M -U -s /usr/sbin/nologin capture-worker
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
sudo systemctl status capture-browser.service
```

For updates: stop worker then browser before copying; never overwrite populated env files; restart firewall before browser if firewall changed. Ensure /opt/capture-service and Node executable are readable by service users. Verify DNS with `cat /etc/resolv.conf`; firewall permits DNS only to GCE metadata DNS (port 53) and loopback DNS. If different, explicitly review and update DNS rules. Do not disable sandbox to fix launch errors.

## 4. Smoke test without AWS

```bash
sudo install -d -m 0700 -o capture-worker -g capture-worker /var/tmp/capture-smoke
sudo -u capture-worker -g capture-ipc sh -c 'cd /var/tmp/capture-smoke && node /opt/capture-service/scripts/smoke.js'
sudo ls -l /var/tmp/capture-smoke/smoke.png
```

The output directory is private to the worker. Check browser service journal for launch/capture evidence.

## 5. Configure AWS worker

Create a dedicated Standard SQS queue and a DLQ (redrive maxReceiveCount e.g. 3), and a private S3 bucket with Block Public Access, encryption and lifecycle expiration. Use a scoped IAM principal (see deploy/iam-policy.example.json; replace placeholders, add KMS permissions only if required). Worker uses default AWS SDK credential chain; on GCE there are no automatic AWS credentials. For the lab use short-lived STS credentials in root-only worker.env (rotate before expiry); for durable deployment use externally federated credentials / IAM Roles Anywhere with a credential process. Never commit credentials or put them in browser.env. If using credential_process, configure a dedicated readable path outside protected home. Worker and browser origin lists must match.

```bash
sudoedit /etc/capture-service/browser.env
sudoedit /etc/capture-service/worker.env
sudo systemctl restart capture-browser.service
sudo systemctl enable --now capture-worker.service
sudo journalctl -u capture-worker -u capture-browser -f
```

Send job from AWS CLI with separate producer credentials:
```bash
aws sqs send-message --queue-url "$QUEUE_URL" \
  --message-body '{"jobId":"demo-1","url":"https://example.com/"}'
```

Expect job_done and a PNG under captures/demo-1-<hash>.png. Identical canonical job => identical key; conditional S3 PUT prevents overwrites, 412 means existing output. This assumes only trusted writers use the prefix and job identity includes the payload. Duplicate rendering is possible; SQS is at-least-once. Failed jobs are not acknowledged and eventually go to configured DLQ. Receive visibility 180s, browser IPC 65s, S3 25s, delete 15s; no visibility heartbeat in this bounded MVP. Stop polling on SIGTERM, drain the current job.

## Security and runtime evidence

The browser, egress proxy and worker use separate non-root accounts. Chromium uses the sandbox and reaches only the loopback proxy. The proxy checks DNS results and connects to the selected public IPv4 directly. The `capture_guard` rules limit proxy connections to public web ports and the VM DNS resolver. HTTP(S) redirects and subresources pass through the same checks. The renderer receives no AWS credentials.

On the installed Debian VM, run `deploy/upgrade-public-web.sh` as root with the path to the reviewed source to enable public capture. The script restores the previous release if its renderer smoke test fails.

```bash
sudo nft list table inet capture_guard
sudo -u capture-browser unshare --user --map-root-user id
pgrep -af -- '--type=renderer'
# Substitute a real renderer PID while a job runs:
sudo grep -E '^(Uid|NSpid|NoNewPrivs|Seccomp|CapEff):' /proc/PID/status
sudo ls -l /proc/PID/ns/
systemctl show capture-browser -p MemoryCurrent -p MemoryMax -p TasksCurrent -p NRestarts
free -m
vmstat 1
sudo journalctl -k --since today | grep -Ei 'oom|killed process'
```

Check that no --no-sandbox is present in the actual browser command line. Seccomp alone does not prove Chromium sandbox; compare namespaces and browser/renderer process evidence. chrome://sandbox may not be available in headless shell; use a separately installed full Chromium for its diagnostic page, not as evidence of the running shell. Check firewall with an authorized lab endpoint and metadata request denied, using no secrets. Check SQS queue age, DLQ, job duration and memory pressure. 1 concurrency is a conservative starting point, not a measured capacity.

## Known gaps / release gates

- Unit tests and syntax checks in CI; real Debian GCE sandbox, firewall and SQS/S3 E2E must be verified on the target VM.
- No dependency lockfile yet; no public API, fleet orchestration, Terraform or automatic deployment.
- Public capture uses anonymous browsing and a single viewport width. Content in independent scrolling containers is captured in its visible area.
- Validate cross-cloud credentials, output bucket policy, actual billing, DNS and resource limits before enabling AWS worker.
- Node service restart and browser crash recovery are separate; inspect systemd and queue retries after faults. No production SLA.
