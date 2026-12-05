# Deployment

## One-command install (Ubuntu/Debian server)

Copy the project to the server, then run as root:

```
sudo ./install.sh
```

It uses explicit options or the repository's documented `install.sh` defaults for the domain, admin email, notification email, business phone and Resend key (all optional), then installs Node 26 LTS, nginx and a free HTTPS certificate, creates a locked-down `budgetbath` service user, builds the site, runs it under systemd (starts on boot, restarts on crash), turns on the firewall and finishes with about 30 automated checks (service, health, every public and portal page, booking API, sitemap/robots/llms, home page assets, file permissions, nginx, HTTPS). If the domain does not resolve in DNS, the installer warns, disables HTTPS, and serves the site at the detected public server IP instead of reporting an unreachable domain as live. It exits non-zero if any check fails.

The installer also creates the admin and developer accounts with random temporary passwords, prints them in the summary and saves them to `/root/budgetbath-credentials.txt` (mode 600). Both users must set a new password at first sign-in. Re-running the installer never overwrites existing accounts. Conflicting nginx domain vhosts, including nested CloudPanel configs, are moved to a timestamped backup under `/root` rather than deleted. HTTPS uses a dedicated webroot for ACME validation and installs an explicit TLS vhost; Certbot's renewal profile is reconfigured to use that same webroot.

Non-interactive: `sudo ./install.sh --yes --domain example.com --admin-email you@example.com --notify-email you@example.com --phone "(555) 123-4567" --resend-key re_xxx`. Add `--dev-email dev@example.com` to set the developer address (defaults: `admin@DOMAIN`, `dev@DOMAIN`). Other options: `--no-nginx`, `--no-ssl`, `--no-firewall`, `--run-tests`, `--port N`, `--uninstall` (see `--help`). Without nginx, the installer binds the app to `0.0.0.0` so the selected port is reachable externally; with nginx it stays loopback-only behind the proxy.

Paths: code `/opt/budgetbath`, data (database, uploads) `/var/lib/budgetbath`, settings `/etc/budgetbath/env`. To update: pull the new code and re-run `sudo ./install.sh --yes`; settings and data are kept. For HTTPS, point the domain's DNS A record at the server first.

The installer validates the runtime configuration before systemd starts the app. If startup fails, it prints the service status, recent journal, listener owner and configuration result, repairs permissions, rebuilds once and retries. Package repair uses normal `apt --fix-broken` and `dpkg --configure`; it never disables package scripts. At runtime, both systemd and the Node supervisor provide recovery: systemd restarts the supervisor, while the supervisor checks the exact JSON health response and restarts an unhealthy child. Run `sudo ./install.sh --repair --yes` after manual configuration or package fixes to repeat the full health and listener checks.

## Manual setup

Requires Node 26 LTS+ (uses built-in `node:sqlite`). No database server needed.

```
npm ci
npm run build   # generates dist/
npm start       # builds, loads .env, serves on PORT (default 3000)
npm test
```

`npm ci` is required for manual and automated setup so the checked-in lockfile is authoritative. `npm start` builds the site, starts a supervisor, and continuously checks `/healthz`. The supervisor restarts the Node child after consecutive failed checks or an unexpected exit; on production installs, systemd also restarts the supervisor if it fails. Startup refuses malformed core settings and marks optional integrations as disabled/degraded when their required configuration is incomplete. Keep credentials only in the service environment or `.env`, never in source control.

## Environment (.env, never commit)
- `RESEND_API_KEY` – Resend API key
- `EMAIL_FROM` – e.g. `Budget Bath Solutions <hello@yourdomain.com>`; the domain must be verified in Resend (`onboarding@resend.dev` only delivers to the Resend account owner)
- `NOTIFY_EMAIL` – where new leads, customer requests and employee location alerts are sent
- `ADMIN_EMAILS` – comma-separated verified accounts allowed to use the admin portal at `/admin/` (contacts, support, forum, reviews, projects, images, visitors, users, settings) and `/account/admin/`
- `SITE_URL` – public URL (https enables Secure cookies)
- `DATA_DIR` – SQLite DB, uploads and lead log (default `./data`); back this up
- `TRUST_PROXY=1` only when the application is unreachable except through the configured reverse proxy; direct client access can spoof forwarding headers
- `REPLY_DOMAIN`, `RESEND_WEBHOOK_SECRET` – email replies (see below)
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` – authenticated browser notifications. The installer creates a key pair automatically; for manual installs run `npm run push:keys`. Keep the private key secret and use a `mailto:` business address for the subject.

`.env.example` is the authoritative variable list and includes optional Stripe, AI, location-retention, backup and integration settings. Without a Resend key, sending remains explicitly disabled rather than reporting delivery success.

## Health, logs, backup and recovery

- Health: `GET /healthz` returns 200 only when the Node process and SQLite database can answer requests. The bundled supervisor checks it every five seconds and restarts the server after three consecutive failures (`HEALTH_CHECK_INTERVAL_MS` and `HEALTH_FAILURE_LIMIT` are configurable).
- Operations log: every startup, shutdown, failed health check, restart, application error, customer signup, contact, request, message and booking activity is written to `DATA_DIR/operations.log` as JSON lines. The file rotates to `operations.log.1` at 10 MB. Use `journalctl -u budgetbath` for inherited process output and `LOG_REQUESTS=1` only for additional HTTP request summaries.
- Alerts: server and health failures are emailed to `NOTIFY_EMAIL`; repeated copies of the same fault are rate-limited by `ADMIN_ALERT_COOLDOWN_MS` while every occurrence remains in the operations log. New customer signups send an immediate admin email. Leads, project submissions, customer messages and bookings retain their existing admin notification emails.
- Browser notifications: signed-in customers and admins can opt in from a responsive notification card. Web Push is delivered through the service worker while the browser is closed or in the background, and notifications open the matching request. iPhone/iPad users must first add the HTTPS site to the Home Screen. Push is a best-effort additional channel; email and in-account updates remain authoritative.
- Backup while the app is running with:

```
node scripts/storage-backup.js backup --data-dir /var/lib/budgetbath --output /secure/backups/budgetbath-YYYYMMDDTHHMMSS
node scripts/storage-backup.js verify --backup /secure/backups/budgetbath-YYYYMMDDTHHMMSS
```

The backup uses a SQLite snapshot, verifies integrity, hashes referenced uploads, and refuses an existing output directory. Store backups off-host with the same access controls as the live data.

- Restore: stop the service, choose an empty `DATA_DIR`, and run:

```
sudo systemctl stop budgetbath
node scripts/storage-backup.js restore --backup /secure/backups/budgetbath-YYYYMMDDTHHMMSS --data-dir /var/lib/budgetbath-restore
node scripts/storage-backup.js verify --backup /var/lib/budgetbath-restore
sudo chown -R budgetbath:budgetbath /var/lib/budgetbath-restore
sudo systemctl start budgetbath
```

Point the service's `DATA_DIR` at the restored directory before starting it, verify `/healthz`, sign-in, uploads and current bookings, then retain the previous directory until the rollback window closes.

- Upgrade: take a verified backup, update `/opt/budgetbath`, run `npm ci` and the deterministic checks, rebuild, restart, and smoke-test health/public/login/booking. To roll back, stop the service, restore the previous code revision and matching verified data backup, rebuild, and restart.
- Disk pressure: monitor the SQLite WAL/database, `uploads/`, `media/`, and backup volume. Do not copy a live `app.db` manually; use the backup script so database and upload references are consistent.

## Deterministic CI and live-service checks

CI installs from the lockfile and runs tests, the build, syntax checks, installer shell validation, audit and diff checks. Provider smoke tests requiring Resend, Google Calendar or Zoho credentials are opt-in and skipped in deterministic CI. External providers, DNS/TLS, real mailboxes, Search Console and legal/tax/source verification still require production-owner access; the application continues to expose those capabilities as disabled/degraded until verified.

## Accounts and request tickets
Free customer accounts (email verification, password reset) let customers upload photos (JPG/PNG/WebP, 8 MB, 10 per message) with a comment on each photo, and talk with your team in a threaded conversation per request. Statuses: Open, In progress, Awaiting customer, Resolved, Closed. Staff (`ADMIN_EMAILS`) work from `/account/admin/` (inbox with "Needs reply" filter), can reply, change status and leave internal notes. Customers get reply and status emails (they can switch these off in their account). Account pages are `noindex`.

## Email replies (optional, recommended)
Notification emails carry a signed reply address `ticket-<id>-<signature>@REPLY_DOMAIN`. Replying by email adds the message (and image attachments) to the request, for customers and for staff emails listed in `ADMIN_EMAILS`/`NOTIFY_EMAIL`.
1. In Resend, enable receiving on a domain or subdomain (for example `reply.yourdomain.com`) and add its MX record.
2. Set `REPLY_DOMAIN=reply.yourdomain.com`.
3. Add a webhook in Resend for the `email.received` event pointing to `https://YOURSITE/api/webhooks/resend` and set `RESEND_WEBHOOK_SECRET` to its signing secret (`whsec_...`). Unsigned requests are rejected.
Without these, notifications still work; customers reply through the website.

## Before launch
Set phone/email in `site.json`, add `assets/og-image.png` (1200x630, design in `assets/og-card.html`), claim Google Business Profile, submit `sitemap.xml` to Search Console.

## Estimator payments and signed PDFs
- `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`: enable card payments. Add a Stripe webhook to `https://YOURSITE/api/webhooks/stripe` for `checkout.session.completed`. Without them, customers are told to contact you and admins record cash/check payments.
- Signed-copy PDFs are emailed through Resend (needs `RESEND_API_KEY`) to the customer and `NOTIFY_EMAIL`.
- Behind a proxy, set the trusted-proxy option so signature records store the real client IP.

## AI photo estimating (optional)
Set `AI_API_KEY` (and optionally `AI_MODEL`, `AI_BASE_URL`) to enable photo estimating in the estimator. Photos leave the server to that provider for analysis, so mention it in your privacy policy. Leave unset to keep it off.

## Employee time clock and GPS tracking

Employees clock in from the Employee portal (**Clock** tab). Tracking starts only after they accept the location notice for that shift and the phone returns a precise fix (within 250 m); it stops when they clock out. The site must be served over HTTPS (or localhost) for browsers to allow location.

- **Job sites:** set the GPS point and radius on each job (Admin > Jobs > Job site). Employees must be inside the radius to clock in. Time continuously away for more than 3 minutes is unpaid and alerts the office; after 20 minutes away they are clocked out automatically.
- **Location loss:** a background monitor (every minute) clocks employees out, alerts `NOTIFY_EMAIL` and emails the employee if no location arrives for 5 minutes or location permission stays denied for 2 minutes. Pay stops at the last good location.
- **Pay:** every shift becomes a pending hours entry containing only on-site time, so it goes through the normal approval flow.
- **Review:** Admin > Location (live view, alerts, charts, history, route map) and the Location section of each employee file. Estimator outcomes record which employees worked a job and on which days (AI learning page).
- Browsers cannot read hardware IDs. Each phone gets a persistent device ID plus its model/OS details when the browser exposes them. Browsers also pause location for backgrounded pages, so employees must keep the portal open (the app keeps the screen awake where supported); gaps are logged and trigger the auto clock-out rules above.
- `LOCATION_RETENTION_DAYS` (default 400) – GPS points older than this are deleted when someone clocks in.
- Retention maintenance now runs independently on a bounded interval; it does not rely on a future employee clock-in to remove expired location data.
