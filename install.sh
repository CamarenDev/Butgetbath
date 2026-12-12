#!/usr/bin/env bash
# Budget Bath Solutions: one-command installer for Ubuntu/Debian servers.
#
#   sudo ./install.sh                       install with the built-in domain and admin email (no questions)
#   sudo ./install.sh --domain example.com --admin-email you@example.com   override any default
#
# What it does: installs Node 26 LTS, copies the site to /opt/budgetbath, creates a locked-down service user,
# writes the settings file, builds the site, runs it as a systemd service behind nginx (with free HTTPS
# from Let's Encrypt when a domain is given), turns on a firewall, then checks that everything works.
# Safe to run again: it updates the code and keeps your settings and data (/etc/budgetbath/env, /var/lib/budgetbath).

set -Eeuo pipefail

APP_NAME=budgetbath
APP_DIR=/opt/budgetbath
DATA_DIR=/var/lib/budgetbath
CONF_DIR=/etc/budgetbath
ENV_FILE=$CONF_DIR/env
SERVICE=budgetbath
APP_USER=budgetbath
PORT=3000
NODE_MAJOR=26
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Built-in defaults so nothing has to be typed in; every one can still be overridden with an option.
DEFAULT_DOMAIN="budgetbathsolutions.com"
DEFAULT_ADMIN_EMAIL="lcamarena1@gmail.com"
DEFAULT_DEV_EMAIL="lcamarena1+dev@gmail.com"   # Gmail delivers +dev mail to the same inbox
DOMAIN=""
ADMIN_EMAIL="" DEV_EMAIL="" NOTIFY_EMAIL="" PHONE="" RESEND_KEY="" LE_EMAIL=""
REPO_URL="https://github.com/CamarenDev/Butgetbath.git"
REPAIR=0
WITH_NGINX=1 WITH_SSL=1 WITH_FIREWALL=1 RUN_TESTS=0 UNINSTALL=0

if [ -t 1 ]; then G=$'\e[32m' R=$'\e[31m' Y=$'\e[33m' B=$'\e[1m' N=$'\e[0m'; else G= R= Y= B= N=; fi
step() { printf '\n%s==> %s%s\n' "$B" "$*" "$N"; }
ok()   { printf '  %s✔%s %s\n' "$G" "$N" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$*"; WARNINGS=$((WARNINGS + 1)); }
die()  { printf '\n%s✖ %s%s\n' "$R" "$*" "$N" >&2; exit 1; }
WARNINGS=0 FAILS=0
trap 'code=$?; printf "\n%s✖ Install stopped at line %s (exit %s). Review the command and diagnostic above, then re-run ./install.sh --repair --yes after correcting the cause.%s\n" "$R" "$LINENO" "$code" "$N" >&2; exit "$code"' ERR

usage() {
  cat <<EOF
Usage: sudo ./install.sh [options]
  --domain NAME          public domain (default $DEFAULT_DOMAIN); enables nginx virtual host and HTTPS
  --admin-email EMAIL    admin account, created with a temporary password (default $DEFAULT_ADMIN_EMAIL)
  --dev-email EMAIL      developer account, also allowed into the admin portal (default $DEFAULT_DEV_EMAIL)
  --notify-email EMAIL   where leads, bookings and alerts are sent (default $DEFAULT_ADMIN_EMAIL)
  --phone NUMBER         business phone shown on the site and in emails
  --resend-key KEY       Resend API key for sending email
  --letsencrypt-email E  contact email for the HTTPS certificate (defaults to the admin email)
  --port N               local app port (default 3000)
  --no-nginx             skip nginx (the app listens on the port directly)
  --no-ssl               skip the HTTPS certificate
  --no-firewall          do not touch the firewall
  --repair               skip package installs; re-sync code, fix permissions/ownership, vhost and service
  --repo URL             git repository used to restore missing project files (default $REPO_URL)
  --run-tests            also run the full test suite during the checks
  --yes                  never ask questions; use the options above and defaults
  --uninstall            stop and remove the service and code (keeps data and settings)
  -h, --help             show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --admin-email) ADMIN_EMAIL="${2:-}"; shift 2 ;;
    --dev-email) DEV_EMAIL="${2:-}"; shift 2 ;;
    --notify-email) NOTIFY_EMAIL="${2:-}"; shift 2 ;;
    --phone) PHONE="${2:-}"; shift 2 ;;
    --resend-key) RESEND_KEY="${2:-}"; shift 2 ;;
    --letsencrypt-email) LE_EMAIL="${2:-}"; shift 2 ;;
    --port) PORT="${2:-}"; shift 2 ;;
    --no-nginx) WITH_NGINX=0; WITH_SSL=0; shift ;;
    --no-ssl) WITH_SSL=0; shift ;;
    --no-firewall) WITH_FIREWALL=0; shift ;;
    --repair) REPAIR=1; shift ;;
    --repo) REPO_URL="${2:-}"; shift 2 ;;
    --run-tests) RUN_TESTS=1; shift ;;
    --yes|-y) shift ;; # retained for automation compatibility; the installer is already non-interactive
    --uninstall) UNINSTALL=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "Unknown option: $1" ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "Run this as root: sudo ./install.sh"
[[ "$PORT" =~ ^[0-9]+$ ]] && [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "Invalid --port"

if [ "$UNINSTALL" -eq 1 ]; then
  step "Uninstalling"
  systemctl disable --now "$SERVICE" 2>/dev/null || true
  rm -f "/etc/systemd/system/$SERVICE.service" "/etc/nginx/sites-enabled/$APP_NAME" "/etc/nginx/sites-available/$APP_NAME" "/etc/nginx/sites-enabled/$APP_NAME.conf" "/etc/nginx/sites-available/$APP_NAME.conf"
  systemctl daemon-reload
  command -v nginx >/dev/null && nginx -t 2>/dev/null && systemctl reload nginx || true
  rm -rf "$APP_DIR"
  ok "Removed the service and $APP_DIR. Your data ($DATA_DIR) and settings ($CONF_DIR) were kept; delete them by hand if you are sure."
  exit 0
fi

# ---------------------------------------------------------------- preflight
step "Checking this server"
[ -r /etc/os-release ] || die "Cannot detect the operating system."
. /etc/os-release
case "${ID:-}${ID_LIKE:-}" in
  *debian*|*ubuntu*) ok "OS: ${PRETTY_NAME:-$ID}" ;;
  *) die "This installer supports Ubuntu and Debian. Detected: ${PRETTY_NAME:-unknown}." ;;
esac
command -v systemctl >/dev/null && [ -d /run/systemd/system ] || die "systemd is required (this looks like a container without it)."
REQUIRED_FILES=(server.js build.js content.js seo-content.js gallery.json package.json site.json .env.example lib scripts/create-accounts.js assets)
missing_files() { local f; for f in "${REQUIRED_FILES[@]}"; do [ -e "$SRC_DIR/$f" ] || printf '%s ' "$f"; done; }
MISSING="$(missing_files)"
if [ -n "$MISSING" ]; then
  warn "The project folder is incomplete (missing: $MISSING). Trying to restore it automatically."
  if ! command -v git >/dev/null || ! command -v rsync >/dev/null; then
    apt-get update -qq >/dev/null 2>&1 || true
    apt-get install -y -qq git rsync >/dev/null
  fi
  OWNER="$(stat -c '%u:%g' "$SRC_DIR")"
  if [ -d "$SRC_DIR/.git" ] && git -C "$SRC_DIR" rev-parse HEAD >/dev/null 2>&1; then
    git config --global --add safe.directory "$SRC_DIR" 2>/dev/null || true
    git -C "$SRC_DIR" ls-files --deleted -z | xargs -0 -r git -C "$SRC_DIR" checkout -- || true
    MISSING="$(missing_files)"
  fi
  if [ -n "$MISSING" ]; then
    TMP_CLONE="$(mktemp -d)"
    if git clone --depth 1 "$REPO_URL" "$TMP_CLONE/src" >/dev/null 2>&1; then
      rsync -a --ignore-existing --exclude .git "$TMP_CLONE/src"/ "$SRC_DIR"/
      chown -R "$OWNER" "$SRC_DIR"
      ok "Restored missing files from $REPO_URL (existing files were left untouched)"
    else
      warn "Could not download $REPO_URL (private repository or no access)."
    fi
    rm -rf "$TMP_CLONE"
    MISSING="$(missing_files)"
  fi
  [ -z "$MISSING" ] || die "Still missing: $MISSING. Upload the full project into $SRC_DIR (for example: rsync -av ./ root@SERVER:$SRC_DIR/) or pass --repo with a repository URL you can access, then re-run."
fi
ok "Project files found in $SRC_DIR"
avail_mb=$(df -Pm /opt | awk 'NR==2{print $4}')
[ "${avail_mb:-0}" -ge 1000 ] || warn "Only ${avail_mb}MB free on /opt; at least 1GB is recommended."
(echo > "/dev/tcp/deb.debian.org/443") 2>/dev/null || (echo > "/dev/tcp/registry.npmjs.org/443") 2>/dev/null || die "No internet access. The installer needs to download packages."
ok "Internet reachable"

# ---------------------------------------------------------------- defaults
# Nothing is asked: the domain and all admin emails are built in (override with the options above).
[ -z "$DOMAIN" ] && DOMAIN="$DEFAULT_DOMAIN"
[ -z "$ADMIN_EMAIL" ] && ADMIN_EMAIL="$DEFAULT_ADMIN_EMAIL"
[ -z "$DEV_EMAIL" ] && DEV_EMAIL="$DEFAULT_DEV_EMAIL"
[ -z "$NOTIFY_EMAIL" ] && NOTIFY_EMAIL="$ADMIN_EMAIL"
DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN%%/*}"
[ -z "$DOMAIN" ] && WITH_SSL=0
[ -z "$LE_EMAIL" ] && LE_EMAIL="$ADMIN_EMAIL"
[[ -z "$DOMAIN" || "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || die "That domain name has invalid characters."
for e in "$ADMIN_EMAIL" "$DEV_EMAIL" "$NOTIFY_EMAIL" "$LE_EMAIL"; do
  [[ -z "$e" || "$e" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || die "Invalid email address: $e"
done
for v in "$PHONE" "$RESEND_KEY"; do [[ "$v" != *[\"\\\$\`]* ]] || die "Phone and API key cannot contain quotes, backslashes, \$ or backticks."; done
SERVER_IP="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -Ev '^(127\.|::1$|fe80:)' | head -1 || true)"
DOMAIN_IPS=""
if [ -n "$DOMAIN" ]; then
  DOMAIN_IPS="$(getent ahosts "$DOMAIN" 2>/dev/null | awk '{print $1}' | sort -u || true)"
  if [ -z "$DOMAIN_IPS" ]; then
    warn "$DOMAIN does not resolve in DNS. Serving on the server IP without HTTPS for now; add an A/AAAA record, then re-run with --domain $DOMAIN."
    DOMAIN=""
    WITH_SSL=0
  fi
fi
[ "$WITH_SSL" -eq 1 ] && [ -z "$LE_EMAIL" ] && warn "No email for the HTTPS certificate; it will be registered without one."

# ---------------------------------------------------------------- packages
export DEBIAN_FRONTEND=noninteractive
node_major() { command -v node >/dev/null && node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
if [ "$REPAIR" -eq 1 ] && [ "$(node_major)" -ge "$NODE_MAJOR" ] && command -v npm >/dev/null &&
   command -v runuser >/dev/null && command -v rsync >/dev/null &&
   { [ "$WITH_NGINX" -eq 0 ] || command -v nginx >/dev/null; }; then
  step "Repair mode: skipping package installs"
else
step "Installing system packages"
if [ -n "$(dpkg --audit 2>/dev/null)" ]; then
  warn "dpkg has half-configured packages; repairing them before this installation."
  dpkg --configure -a >/tmp/budgetbath-apt-repair.log 2>&1 || true
  apt-get -y -o DPkg::Lock::Timeout=120 --fix-broken install >>/tmp/budgetbath-apt-repair.log 2>&1 ||
    die "System package repair failed. Review /tmp/budgetbath-apt-repair.log and fix the named package/repository, then re-run; package scripts were not bypassed."
  dpkg --configure -a >>/tmp/budgetbath-apt-repair.log 2>&1 ||
    die "dpkg still reports configuration errors. Review /tmp/budgetbath-apt-repair.log and re-run."
fi
APT_OK=0
for attempt in 1 2 3; do
  if apt-get -o Acquire::Retries=2 -o DPkg::Lock::Timeout=120 update -qq >/tmp/budgetbath-apt-update.log 2>&1; then APT_OK=1; break; fi
  warn "Package index update failed (attempt $attempt of 3); retrying."
  sleep 3
done
if [ "$APT_OK" -eq 0 ]; then
  warn "apt-get update still reports repository or DNS errors; attempting the install with the last complete package lists."
  tail -20 /tmp/budgetbath-apt-update.log >&2 || true
fi
PKGS=(ca-certificates curl gnupg rsync openssl sqlite3 libatomic1 iproute2)
[ "$WITH_NGINX" -eq 1 ] && PKGS+=(nginx)
[ "$WITH_SSL" -eq 1 ] && PKGS+=(certbot python3-certbot-nginx)
[ "$WITH_FIREWALL" -eq 1 ] && PKGS+=(ufw)
if ! apt-get -y -qq -o Acquire::Retries=2 -o DPkg::Lock::Timeout=120 install "${PKGS[@]}" >/tmp/budgetbath-apt-install.log 2>&1; then
  apt-get -y -o DPkg::Lock::Timeout=120 --fix-broken install >>/tmp/budgetbath-apt-install.log 2>&1 || true
  apt-get -y -qq -o DPkg::Lock::Timeout=120 install "${PKGS[@]}" >>/tmp/budgetbath-apt-install.log 2>&1 ||
    { tail -40 /tmp/budgetbath-apt-install.log >&2; die "Required system packages could not be installed. Fix the package/repository error above and re-run."; }
fi
ok "Installed: ${PKGS[*]}"

if [ "$(node_major)" -lt "$NODE_MAJOR" ]; then
  step "Installing Node.js $NODE_MAJOR"
  install -d -m 0755 /etc/apt/keyrings
  if ! curl --retry 3 --retry-all-errors -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key |
    gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg; then
    die "Could not download the NodeSource signing key. Check DNS/TLS access to deb.nodesource.com, then re-run."
  fi
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
  if ! apt-get -o Acquire::Retries=2 -o DPkg::Lock::Timeout=120 update -qq >/tmp/budgetbath-node-update.log 2>&1; then
    warn "Some package repositories failed while refreshing Node.js; using the NodeSource list if it downloaded successfully."
    tail -20 /tmp/budgetbath-node-update.log >&2 || true
  fi
  if ! apt-get -y -qq -o Acquire::Retries=2 -o DPkg::Lock::Timeout=120 install nodejs >/tmp/budgetbath-node-install.log 2>&1; then
    tail -40 /tmp/budgetbath-node-install.log >&2 || true
    die "Node.js $NODE_MAJOR could not be installed. Fix the repository/network error above and re-run."
  fi
fi
[ "$(node_major)" -ge "$NODE_MAJOR" ] || die "Node.js $NODE_MAJOR or newer is required (found $(node -v 2>/dev/null || echo none))."
NODE_BIN="$(command -v node)"
ok "Node $(node -v) at $NODE_BIN"
fi
NODE_BIN="$(command -v node)"

# A few hosts expose only a private/link-local address through hostname -I. Use the
# source address observed by a public IP endpoint so the install prints a usable URL.
case "$SERVER_IP" in
  ""|10.*|169.254.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*)
    SERVER_IP=""
    for ip_service in https://api.ipify.org https://ifconfig.me/ip https://checkip.amazonaws.com; do
      PUBLIC_IP="$(curl -A curl -fsS --max-time 5 "$ip_service" 2>/dev/null | tr -d '[:space:]' || true)"
      if [[ "$PUBLIC_IP" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || [[ "$PUBLIC_IP" == *:* ]]; then SERVER_IP="$PUBLIC_IP"; break; fi
    done
    ;;
esac
[ -n "$SERVER_IP" ] || warn "Could not determine the server's public IP. The install summary will use YOUR_SERVER_IP as a placeholder; replace it with the public IP or configure --domain."
if [ -n "$DOMAIN" ]; then
  DOMAIN_IPS="$(getent ahosts "$DOMAIN" 2>/dev/null | awk '{print $1}' | sort -u || true)"
  if [ -z "$DOMAIN_IPS" ]; then
    warn "$DOMAIN stopped resolving during installation. Falling back to the server IP; re-run after DNS recovers."
    DOMAIN=""
    WITH_SSL=0
  elif [ -n "$SERVER_IP" ] && ! grep -Fxq "$SERVER_IP" <<<"$DOMAIN_IPS"; then
    warn "$DOMAIN resolves to ${DOMAIN_IPS//$'\n'/, }, not this server ($SERVER_IP). Serving locally by IP until DNS is corrected, then re-run with --domain $DOMAIN."
    DOMAIN=""
    WITH_SSL=0
  fi
fi

# ---------------------------------------------------------------- user, folders, code
step "Installing the website"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$APP_USER"
systemctl stop "$SERVICE" 2>/dev/null || true
port_busy() { ss -tln 2>/dev/null | awk '{print $4}' | grep -qE "[:.]$1\$"; }
if port_busy "$PORT"; then
  OLD_PORT=$PORT
  while port_busy "$PORT"; do
    PORT=$((PORT + 1))
    [ "$PORT" -le 65535 ] || die "No available application port was found after $OLD_PORT. Stop the process shown by: ss -tlnp."
  done
  warn "Port $OLD_PORT is used by another program (see: ss -tlnp | grep :$OLD_PORT); using port $PORT instead."
fi
install -d -m 0750 -o "$APP_USER" -g "$APP_USER" "$DATA_DIR"
install -d -m 0755 "$APP_DIR"
install -d -m 0750 -o root -g "$APP_USER" "$CONF_DIR"
if [ "$SRC_DIR" != "$APP_DIR" ]; then
  rsync -a --delete --exclude node_modules --exclude dist --exclude dist.next --exclude dist.old \
    --exclude data --exclude .env --exclude .git "$SRC_DIR"/ "$APP_DIR"/
fi
# The old data folder inside the project (if any) is migrated once.
if [ -d "$SRC_DIR/data" ] && [ -z "$(ls -A "$DATA_DIR" 2>/dev/null)" ] && [ -n "$(ls -A "$SRC_DIR/data" 2>/dev/null)" ]; then
  cp -a "$SRC_DIR/data/." "$DATA_DIR/"
  ok "Copied existing data from $SRC_DIR/data"
fi
cd "$APP_DIR"
[ -s package-lock.json ] || die "package-lock.json is required for a reproducible installation."
if ! npm ci --omit=dev --no-audit --no-fund --loglevel=error >/tmp/budgetbath-npm-install.log 2>&1; then
  warn "Clean npm install failed once. Verifying the cache and retrying with the cache cleared."
  npm cache verify >/dev/null 2>&1 || true
  npm cache clean --force >/dev/null 2>&1 || true
  npm ci --omit=dev --no-audit --no-fund --loglevel=error >>/tmp/budgetbath-npm-install.log 2>&1 ||
    { tail -40 /tmp/budgetbath-npm-install.log >&2; die "npm dependencies could not be installed. Fix the registry/lockfile error above and re-run."; }
fi
ok "Dependencies installed"

# ---------------------------------------------------------------- settings
step "Writing settings"
get_env() { [ -f "$ENV_FILE" ] && sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}$/\1/p" "$ENV_FILE" | head -1 || true; }
set_env() { # set_env KEY VALUE  (replaces or appends; empty values leave existing settings alone)
  [ -z "$2" ] && return 0
  touch "$ENV_FILE"
  grep -v "^$1=" "$ENV_FILE" > "$ENV_FILE.tmp" || true
  printf '%s="%s"\n' "$1" "$2" >> "$ENV_FILE.tmp"
  mv "$ENV_FILE.tmp" "$ENV_FILE"
  chown root:"$APP_USER" "$ENV_FILE"
  chmod 0640 "$ENV_FILE"
}
if [ ! -f "$ENV_FILE" ]; then
  cp "$APP_DIR/.env.example" "$ENV_FILE"
  # Comment out the blank placeholders from the template so they do not override anything.
  sed -i -E 's/^([A-Z_]+)=$/# \1=/; s/^([A-Z_]+)=([^"].*)$/\1="\2"/' "$ENV_FILE"
  ok "Created $ENV_FILE from the template"
else
  ok "Keeping your existing $ENV_FILE"
fi
if [ -n "$DOMAIN" ]; then
  if [ "$WITH_SSL" -eq 1 ]; then SITE_URL="https://$DOMAIN"; else SITE_URL="http://$DOMAIN"; fi
else
  URL_HOST="${SERVER_IP:-YOUR_SERVER_IP}"
  [[ "$URL_HOST" == *:* ]] && URL_HOST="[$URL_HOST]"
  if [ "$WITH_NGINX" -eq 1 ]; then SITE_URL="http://$URL_HOST"; else SITE_URL="http://$URL_HOST:$PORT"; fi
fi
set_env PORT "$PORT"
set_env DATA_DIR "$DATA_DIR"
set_env SITE_URL "$SITE_URL"
set_env ADMIN_EMAILS "$ADMIN_EMAIL,$DEV_EMAIL"
set_env NOTIFY_EMAIL "$NOTIFY_EMAIL"
set_env BUSINESS_PHONE "$PHONE"
set_env RESEND_API_KEY "$RESEND_KEY"
if [ -z "$(get_env VAPID_PUBLIC_KEY)" ] || [ -z "$(get_env VAPID_PRIVATE_KEY)" ]; then
  while IFS='=' read -r key value; do set_env "$key" "$value"; done < <(node scripts/generate-vapid-keys.js)
  ok "Created browser-notification VAPID keys"
fi
set_env VAPID_SUBJECT "mailto:$NOTIFY_EMAIL"
if [ -n "$(get_env RESEND_API_KEY)" ] && [ -n "$DOMAIN" ] && get_env EMAIL_FROM | grep -q 'yourdomain.com'; then
  set_env EMAIL_FROM "Budget Bath Solutions <hello@${DOMAIN#www.}>"
  warn "Emails are sent from hello@${DOMAIN#www.}. That domain must be verified in your Resend account, or change EMAIL_FROM in $ENV_FILE."
fi
if [ "$WITH_NGINX" -eq 1 ]; then
  set_env HOST 127.0.0.1
  set_env TRUST_PROXY 1
else
  if [[ "$SERVER_IP" == *:* ]]; then
    set_env HOST ::
  else
    set_env HOST 0.0.0.0
  fi
  set_env TRUST_PROXY 0
fi
chown root:"$APP_USER" "$ENV_FILE"; chmod 0640 "$ENV_FILE"
chown -R "$APP_USER":"$APP_USER" "$APP_DIR" "$DATA_DIR"
chmod 0750 "$DATA_DIR"
find "$APP_DIR" -type d -exec chmod u+rwx,go+rx {} + 2>/dev/null || true
find "$APP_DIR" -type f -exec chmod u+rw,go+r {} + 2>/dev/null || true
chmod 0750 "$CONF_DIR"; chown root:"$APP_USER" "$CONF_DIR"
[ -n "$(get_env ADMIN_EMAILS)" ] || warn "ADMIN_EMAILS is empty: nobody can open /admin/ until you set it in $ENV_FILE and restart."
[ -n "$(get_env RESEND_API_KEY)" ] || warn "No RESEND_API_KEY: emails (confirmations, reminders, alerts) are only written to the log."
[ -n "$(get_env BUSINESS_PHONE)" ] || warn "No business phone number is set, so no call buttons will show on the site."
ok "Settings saved in $ENV_FILE (readable only by root and the service)"

# ---------------------------------------------------------------- build
step "Building the site"
runas() { runuser -u "$APP_USER" -- env -i HOME="$DATA_DIR" PATH="$PATH" bash -c "cd '$APP_DIR' && $*"; }
runas "node --env-file='$ENV_FILE' build.js" | tail -2
[ -s "$APP_DIR/dist/index.html" ] || die "The build did not produce dist/index.html."
ok "Site built"
# The build also writes the SEO files; the service keeps them fresh when content changes (lib/seo-sync.js).
install -d -m 0750 -o "$APP_USER" -g "$APP_USER" "$APP_DIR/data"
for f in sitemap.xml robots.txt llms.txt llms-full.txt humans.txt site.webmanifest; do
  [ -s "$APP_DIR/dist/$f" ] || die "The build did not produce the SEO file $f."
done
ok "SEO files generated: sitemap.xml ($(grep -c '<loc>' "$APP_DIR/dist/sitemap.xml") URLs), robots.txt, llms.txt, llms-full.txt, humans.txt, site.webmanifest"

# ---------------------------------------------------------------- accounts
step "Creating the admin and developer accounts"
CRED_FILE=/root/budgetbath-credentials.txt
ACCOUNT_OUT="$(runas "node scripts/create-accounts.js --data-dir '$DATA_DIR' --admin-email '$ADMIN_EMAIL' --dev-email '$DEV_EMAIL'")" || die "Could not create the admin and developer accounts."
NEW_ACCOUNTS="" ALL_ACCOUNTS=""
while IFS=$'\t' read -r state role email password; do
  case "$state" in
    CREATED) ok "Created $role account $email"; NEW_ACCOUNTS+="$role: $email    temporary password: $password"$'\n'; ALL_ACCOUNTS+="$role: $email    temporary password: $password"$'\n' ;;
    EXISTS) ok "The $role account $email already exists (password unchanged)"; ALL_ACCOUNTS+="$role: $email    (already existed; password unchanged)"$'\n' ;;
  esac
done <<< "$ACCOUNT_OUT"
if [ -n "$NEW_ACCOUNTS" ]; then
  umask 077
  { printf 'Budget Bath Solutions first-login credentials.\nSign in at the site, then you are asked to choose a new password. Delete this file afterwards.\n\n'; printf '%s' "$NEW_ACCOUNTS"; } > "$CRED_FILE"
  umask 022
  ok "Temporary passwords saved to $CRED_FILE (root only)"
fi

# ---------------------------------------------------------------- service
step "Starting the service"
cat > "/etc/systemd/system/$SERVICE.service" <<EOF
[Unit]
Description=Budget Bath Solutions website
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
Group=$APP_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStartPre=/usr/bin/test -s $APP_DIR/dist/index.html
ExecStartPre=$NODE_BIN -e "require('./lib/config').validateConfig(process.env)"
ExecStart=$NODE_BIN $APP_DIR/scripts/start-server.js
Restart=always
RestartSec=3
TimeoutStopSec=15
UMask=0027
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA_DIR $APP_DIR
ProtectKernelTunables=true
ProtectControlGroups=true
RestrictSUIDSGID=true

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null 2>&1
wait_for_app() {
  local i
  for i in $(seq 1 30); do
    if systemctl is-active --quiet "$SERVICE" &&
      curl -fsS --max-time 2 "http://127.0.0.1:$PORT/healthz" 2>/dev/null | grep -q '"status"[[:space:]]*:[[:space:]]*"ok"'; then
      return 0
    fi
    sleep 1
  done
  return 1
}
service_diagnostics() {
  printf '\n%s--- service diagnostics ---%s\n' "$Y" "$N" >&2
  systemctl status "$SERVICE" --no-pager -l >&2 || true
  printf '\nRecent service log:\n' >&2
  journalctl -u "$SERVICE" -n 50 --no-pager >&2 || true
  printf '\nPort $PORT listener:\n' >&2
  ss -tlnp 2>/dev/null | grep -E "[:.]$PORT([[:space:]]|$)" >&2 || echo "  no listener" >&2
  printf '\nRuntime configuration and syntax:\n' >&2
  runas "node --check server.js && node --env-file='$ENV_FILE' -e \\\"require('./lib/config').validateConfig(process.env)\\\"" >&2 || true
}
service_started=0
if systemctl restart "$SERVICE" && wait_for_app; then
  service_started=1
else
  warn "The app did not become healthy on the first start. Diagnosing and applying one safe repair."
  service_diagnostics
  chown -R "$APP_USER":"$APP_USER" "$APP_DIR" "$DATA_DIR"
  find "$APP_DIR" -type d -exec chmod u+rwx,go+rx {} + 2>/dev/null || true
  find "$APP_DIR" -type f -exec chmod u+rw,go+r {} + 2>/dev/null || true
  if runas "node --env-file='$ENV_FILE' build.js" >/tmp/budgetbath-repair-build.log 2>&1 &&
    systemctl reset-failed "$SERVICE" >/dev/null 2>&1 &&
    systemctl restart "$SERVICE" &&
    wait_for_app; then
    service_started=1
    ok "Automatic repair restored the service"
  else
    tail -40 /tmp/budgetbath-repair-build.log >&2 2>/dev/null || true
    service_diagnostics
  fi
fi
[ "$service_started" -eq 1 ] || die "The application is still unhealthy after diagnostics and one repair attempt. Fix the service error above, then run ./install.sh --repair."
ok "Service $SERVICE is healthy, starts on boot, and restarts after a crash"

# ---------------------------------------------------------------- nginx + https + firewall
if [ "$WITH_NGINX" -eq 1 ]; then
  step "Configuring nginx"
  SERVER_NAME="${DOMAIN:-_}"
  [ -n "$DOMAIN" ] && SERVER_NAME="$DOMAIN www.$DOMAIN"
  ACME_ROOT=/var/www/budgetbath-acme
  install -d -m 0755 "$ACME_ROOT"
  write_nginx_vhost() {
    local with_tls=${1:-0}
    {
      cat <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $SERVER_NAME;
    client_max_body_size 40m;

    location ^~ /.well-known/acme-challenge/ {
        root $ACME_ROOT;
        default_type text/plain;
        try_files \$uri =404;
    }

    location / {
EOF
      if [ "$with_tls" -eq 1 ]; then
        cat <<'EOF'
        return 301 https://$host$request_uri;
EOF
      else
        cat <<EOF
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 90s;
EOF
      fi
      cat <<'EOF'
    }
}
EOF
      if [ "$with_tls" -eq 1 ]; then
        cat <<EOF

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name $SERVER_NAME;
    client_max_body_size 40m;

    ssl_certificate /etc/letsencrypt/live/$DOMAIN/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/$DOMAIN/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;

    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 90s;
    }
}
EOF
      fi
    } > "/etc/nginx/sites-available/$APP_NAME.conf"
  }
  # Other vhosts (e.g. CloudPanel's own) that claim the same domain or the default site would
  # shadow ours or fail on duplicate listeners, so they are moved aside (backed up, never deleted).
  if [ -n "$DOMAIN" ]; then
    BACKUP_DIR="/root/nginx-vhost-backup-$(date +%Y%m%d%H%M%S)"
    ACTIVE_NGINX="$(mktemp)"
    nginx -T >"$ACTIVE_NGINX" 2>/dev/null || true
    CONFLICTS="$(awk -v domain="${DOMAIN//./\\.}" '
      /^# configuration file / {
        if (file != "" && body ~ ("server_name[^;]*" domain "([[:space:];]|$)")) print file
        file=$0
        sub(/^# configuration file /, "", file)
        sub(/:$/, "", file)
        body=""
        next
      }
      { body=body "\n" $0 }
      END {
        if (file != "" && body ~ ("server_name[^;]*" domain "([[:space:];]|$)")) print file
      }
    ' "$ACTIVE_NGINX" | sort -u)"
    rm -f "$ACTIVE_NGINX"
    if [ -z "$CONFLICTS" ]; then
      for dir in /etc/nginx/sites-enabled /etc/nginx/conf.d; do
        [ -d "$dir" ] || continue
        while IFS= read -r f; do
          [ -e "$f" ] || [ -L "$f" ] || continue
          [ "$(basename "$f")" = "$APP_NAME" ] || [ "$(basename "$f")" = "$APP_NAME.conf" ] && continue
          grep -qE "^[[:space:]]*server_name[^;]*${DOMAIN//./\\.}([[:space:];]|$)" "$f" 2>/dev/null &&
            CONFLICTS="${CONFLICTS}${CONFLICTS:+$'\n'}$f"
        done < <(find "$dir" \( -type f -o -type l \) -print 2>/dev/null)
      done
    fi
    while IFS= read -r f; do
      [ -n "$f" ] || continue
      [ -e "$f" ] || [ -L "$f" ] || continue
      if [ "$f" = "/etc/nginx/sites-available/$APP_NAME" ] || [ "$f" = "/etc/nginx/sites-enabled/$APP_NAME" ] || [ "$f" = "/etc/nginx/sites-available/$APP_NAME.conf" ] || [ "$f" = "/etc/nginx/sites-enabled/$APP_NAME.conf" ]; then continue; fi
      relative="${f#/}"
      install -d -m 0700 "$BACKUP_DIR/$(dirname "$relative")"
      mv "$f" "$BACKUP_DIR/$relative"
      printf '# Budget Bath disabled conflicting domain vhost: original saved in %s/%s\n' "$BACKUP_DIR" "$relative" >"$f"
      warn "Moved conflicting nginx vhost $f to $BACKUP_DIR/$relative (restore it to undo)."
    done <<<"$CONFLICTS"
  fi
  write_nginx_vhost
  rm -f "/etc/nginx/sites-enabled/$APP_NAME"
  ln -sf "/etc/nginx/sites-available/$APP_NAME.conf" "/etc/nginx/sites-enabled/$APP_NAME.conf"
  [ -n "$DOMAIN" ] && rm -f /etc/nginx/sites-enabled/default
  nginx -t >/dev/null 2>&1 || { nginx -t; die "nginx configuration test failed."; }
  systemctl enable nginx >/dev/null 2>&1
  if ! { systemctl reload nginx 2>/dev/null || systemctl restart nginx 2>/dev/null; }; then
    warn "nginx would not start. Checking who holds port 80/443:"
    ss -tlnp 2>/dev/null | grep -E ':(80|443)\s' >&2 || true
    die "nginx failed to start; stop whatever else listens on port 80/443 (shown above) and re-run."
  fi
  if [ -n "$DOMAIN" ]; then
    ACME_CHALLENGE_DIR="$ACME_ROOT/.well-known/acme-challenge"
    ACME_PROBE="budgetbath-$(date +%s)-$$"
    install -d -m 0755 "$ACME_CHALLENGE_DIR"
    printf '%s' "$ACME_PROBE" >"$ACME_CHALLENGE_DIR/$ACME_PROBE"
    if [ "$(curl -fsS --max-time 10 -H "Host: $DOMAIN" "http://127.0.0.1/.well-known/acme-challenge/$ACME_PROBE" 2>/dev/null || true)" != "$ACME_PROBE" ]; then
      rm -f "$ACME_CHALLENGE_DIR/$ACME_PROBE"
      nginx -T 2>&1 | grep -E -B2 -A8 "server_name|budgetbathsolutions\\.com" >&2 || true
      die "The active nginx configuration is not serving Let's Encrypt challenges for $DOMAIN. No certificate attempt was made; inspect the server_name blocks above."
    fi
    rm -f "$ACME_CHALLENGE_DIR/$ACME_PROBE"
    ok "nginx serves Let's Encrypt challenges for $DOMAIN"
  fi
  ok "nginx proxies port 80 to the app"
fi

HTTPS_OK=0
if [ "$WITH_SSL" -eq 1 ]; then
  step "Getting a free HTTPS certificate"
  CERT_EXISTED=0
  [ -e "/etc/letsencrypt/renewal/$DOMAIN.conf" ] && CERT_EXISTED=1
  CERT_ARGS=(certonly --cert-name "$DOMAIN" --webroot -w "$ACME_ROOT" --non-interactive --agree-tos --keep-until-expiring -d "$DOMAIN")
  if [ -n "$LE_EMAIL" ]; then CERT_ARGS+=(-m "$LE_EMAIL"); else CERT_ARGS+=(--register-unsafely-without-email); fi
  getent hosts "www.$DOMAIN" >/dev/null 2>&1 && CERT_ARGS+=(-d "www.$DOMAIN")
  if certbot "${CERT_ARGS[@]}" >/tmp/certbot-install.log 2>&1; then
    if [ "$CERT_EXISTED" -eq 1 ] &&
      ! certbot reconfigure --cert-name "$DOMAIN" --webroot -w "$ACME_ROOT" --non-interactive >>/tmp/certbot-install.log 2>&1; then
      cat /tmp/certbot-install.log >&2
      die "The certificate exists, but Certbot could not update its renewal configuration to use the installer-managed webroot."
    fi
    write_nginx_vhost 1
    if nginx -t >/dev/null 2>&1 && { systemctl reload nginx 2>/dev/null || systemctl restart nginx; }; then
      install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
      cat > /etc/letsencrypt/renewal-hooks/deploy/budgetbath-nginx <<'HOOK'
#!/bin/sh
systemctl reload nginx
HOOK
      chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/budgetbath-nginx
      HTTPS_OK=1; ok "HTTPS enabled for $DOMAIN (renews automatically)"
    else
      warn "The certificate was created, but nginx rejected the HTTPS configuration. Restoring HTTP while keeping the certificate for the next repair."
      nginx -t >&2 || true
      write_nginx_vhost
      nginx -t >/dev/null 2>&1 || { nginx -t; die "Could not restore the HTTP nginx configuration after the TLS configuration failed."; }
      systemctl reload nginx 2>/dev/null || systemctl restart nginx
      set_env SITE_URL "http://$DOMAIN"; systemctl restart "$SERVICE"; SITE_URL="http://$DOMAIN"
    fi
  else
    warn "Could not get a certificate. Make sure $DOMAIN points at this server's IP and port 80 is open, then run: sudo ./install.sh --repair --yes  (log: /tmp/certbot-install.log)"
    tail -25 /tmp/certbot-install.log >&2 || true
    write_nginx_vhost
    nginx -t >/dev/null 2>&1 || { nginx -t; die "Could not restore the HTTP nginx configuration after the certificate attempt."; }
    systemctl reload nginx 2>/dev/null || systemctl restart nginx
    set_env SITE_URL "http://$DOMAIN"; systemctl restart "$SERVICE"; SITE_URL="http://$DOMAIN"
  fi
fi

if [ "$WITH_FIREWALL" -eq 1 ]; then
  step "Turning on the firewall"
  SSH_PORT="$(ss -tlnp 2>/dev/null | awk '/sshd/ {n=split($4,a,":"); print a[n]; exit}')"
  ufw allow "${SSH_PORT:-22}/tcp" >/dev/null
  if [ "$WITH_NGINX" -eq 1 ]; then ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; else ufw allow "$PORT/tcp" >/dev/null; fi
  ufw --force enable >/dev/null
  ok "Firewall on: SSH (${SSH_PORT:-22})$([ "$WITH_NGINX" -eq 1 ] && echo ", 80 and 443" || echo ", $PORT")"
fi

# ---------------------------------------------------------------- verification
step "Checking that everything works"
check() { # check "label" command...
  local label=$1; shift
  if "$@" >/dev/null 2>&1; then ok "$label"; else printf '  %s✖%s %s\n' "$R" "$N" "$label"; FAILS=$((FAILS + 1)); fi
}
http_code() { curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$@" 2>/dev/null || echo 000; }
expect() { # expect "label" url [grep-pattern] [curl-options...]
  local label=$1 url=$2 pat=${3:-} body
  shift 3 2>/dev/null || shift $#
  body="$(curl -fsS --max-time 15 "$@" "$url" 2>/dev/null)" || { printf '  %s✖%s %s (%s)\n' "$R" "$N" "$label" "$url"; FAILS=$((FAILS + 1)); return; }
  if [ -n "$pat" ] && ! grep -qE "$pat" <<<"$body"; then printf '  %s✖%s %s (unexpected content)\n' "$R" "$N" "$label"; FAILS=$((FAILS + 1)); return; fi
  ok "$label"
}

check "Service is running" systemctl is-active --quiet "$SERVICE"
check "Service starts on boot" systemctl is-enabled --quiet "$SERVICE"
check "Runs as the unprivileged user" bash -c "[ \"\$(ps -o user= -p \$(systemctl show -p MainPID --value $SERVICE))\" = $APP_USER ]"
LOCAL="http://127.0.0.1:$PORT"
expect "Health check (/healthz)" "$LOCAL/healthz" '"ok"'
expect "Home page" "$LOCAL/" 'Budget Bath'
expect "Booking page (/book/)" "$LOCAL/book/" 'data-booking="book"'
expect "Booking availability API" "$LOCAL/api/book/config" '"enabled"'
expect "Services page" "$LOCAL/services/" '<h1'
expect "sitemap.xml" "$LOCAL/sitemap.xml" '<urlset'
expect "robots.txt" "$LOCAL/robots.txt" 'Sitemap'
expect "llms.txt" "$LOCAL/llms.txt" '.'
expect "llms-full.txt" "$LOCAL/llms-full.txt" '.'
expect "Page metadata (canonical, structured data)" "$LOCAL/" 'rel="canonical".*|application/ld\+json'
for p in /admin/ /account/ /employee/ /estimator/; do
  [ "$(http_code "$LOCAL$p")" = 200 ] && ok "Portal page $p loads" || { printf '  %s✖%s Portal page %s\n' "$R" "$N" "$p"; FAILS=$((FAILS + 1)); }
done
# Every script and stylesheet the home page links to must load.
ASSET_FAIL=0 ASSET_N=0
while read -r a; do
  [ -z "$a" ] && continue; ASSET_N=$((ASSET_N + 1))
  [ "$(http_code "$LOCAL$a")" = 200 ] || { ASSET_FAIL=$((ASSET_FAIL + 1)); printf '    missing: %s\n' "$a"; }
done < <(curl -fsS "$LOCAL/" | grep -oE '(src|href)="/[^"#]+\.(js|css|woff2|png|webp|jpg|svg)[^"]*"' | sed -E 's/^[a-z]+="//; s/"$//' | sort -u)
if [ "$ASSET_FAIL" -eq 0 ] && [ "$ASSET_N" -gt 0 ]; then ok "All $ASSET_N home page scripts, styles and images load"; else printf '  %s✖%s Some home page assets failed (%s of %s)\n' "$R" "$N" "$ASSET_FAIL" "$ASSET_N"; FAILS=$((FAILS + 1)); fi
[ "$(http_code "$LOCAL/definitely-not-a-page/")" = 404 ] && ok "Unknown pages return 404" || { warn "Unknown pages do not return 404"; }
check "Admin API refuses signed-out visitors" bash -c "[ \"\$(curl -s -o /dev/null -w '%{http_code}' $LOCAL/api/admin/bookings)\" != 200 ]"
check "Database exists and is readable" bash -c "ls $DATA_DIR/*.db"
check "Data folder is private (not world readable)" bash -c "[ \"\$(stat -c %a $DATA_DIR | cut -c3)\" = 0 ]"
check "Settings file is private" bash -c "[ \"\$(stat -c %a $ENV_FILE | cut -c3)\" = 0 ]"
if [ "$WITH_NGINX" -eq 1 ]; then
  check "nginx configuration is valid" nginx -t
  check "nginx is running" systemctl is-active --quiet nginx
  expect "Reachable through nginx on port 80" "http://127.0.0.1/" 'Budget Bath' -H "Host: ${DOMAIN:-$SERVER_NAME}"
  check "nginx listens on all network interfaces" bash -c "ss -tln | awk '{print \$4}' | grep -qE '^(0\\.0\\.0\\.0|\\*|\\[::\\]):80\$'"
  if [ "$WITH_FIREWALL" -eq 1 ] && [ -n "$(command -v ss)" ]; then
    check "App port $PORT is closed to the internet" bash -c "ss -tln | awk '{print \$4}' | grep -qE '^127\.0\.0\.1:$PORT\$'"
    check "Firewall allows the web ports" bash -c "ufw status | grep -q '80/tcp.*ALLOW' && ufw status | grep -q '443/tcp.*ALLOW'"
  fi
else
  check "App listens on all network interfaces" bash -c "ss -tln | awk '{print \$4}' | grep -qE '^(0\\.0\\.0\\.0|\\*|\\[::\\]):$PORT\$'"
  [ "$WITH_FIREWALL" -eq 1 ] && check "Firewall allows the app port" bash -c "ufw status | grep -q '$PORT/tcp.*ALLOW'"
fi
if [ "$HTTPS_OK" -eq 1 ]; then
  expect "HTTPS works at $SITE_URL" "$SITE_URL/healthz" '"ok"'
  check "HTTP redirects to HTTPS" bash -c "curl -s -o /dev/null -w '%{redirect_url}' http://127.0.0.1/ -H 'Host: $DOMAIN' | grep -q '^https://'"
  check "Certificate auto-renewal is scheduled" bash -c "systemctl is-enabled certbot.timer || ls /etc/cron.d/certbot"
fi
if [ -n "$DOMAIN" ] && [ -n "$SERVER_IP" ]; then
  check "DNS still points at this server" bash -c "getent ahosts '$DOMAIN' | awk '{print \$1}' | sort -u | grep -Fxq '$SERVER_IP'"
fi
if [ -n "$(get_env BUSINESS_PHONE)" ]; then expect "Business phone appears on the site" "$LOCAL/" "$(get_env BUSINESS_PHONE | tr -cd '0-9' | tail -c 4)"; fi
if [ "$RUN_TESTS" -eq 1 ]; then
  step "Running the full test suite"
  TEST_LOG="$(mktemp)"
  if (cd "$APP_DIR" && node --test >"$TEST_LOG" 2>&1); then
    tail -8 "$TEST_LOG"
    ok "Full test suite passed"
  else
    tail -30 "$TEST_LOG"
    FAILS=$((FAILS + 1))
    printf '  %s✖%s Full test suite failed.\n' "$R" "$N"
  fi
  rm -f "$TEST_LOG"
fi

# ---------------------------------------------------------------- summary
echo
if [ "$FAILS" -gt 0 ]; then
  printf '%s✖ %s check(s) failed.%s The installer will not claim the site is live. See: journalctl -u %s -n 80 --no-pager; journalctl -u nginx -n 80 --no-pager\n' "$R" "$FAILS" "$N" "$SERVICE"
  exit 1
fi
if [[ "$SITE_URL" == *"YOUR_SERVER_IP"* ]]; then
  printf '%s✔ Installed and healthy locally. Public reachability cannot be named until the server IP is configured.%s\n' "$G$B" "$N"
else
  printf '%s✔ Installed and verified. Your website is available at %s%s\n' "$G$B" "$SITE_URL" "$N"
fi
if [ -n "$ALL_ACCOUNTS" ]; then
  printf '\n%sSign-in accounts (temporary passwords; you must change them at first sign-in)%s\n' "$B" "$N"
  printf '%s' "$ALL_ACCOUNTS" | sed 's/^/  /'
  [ -n "$NEW_ACCOUNTS" ] && echo "  Also saved to $CRED_FILE"
  printf '  Admin alerts, leads and bookings go to: %s\n' "$NOTIFY_EMAIL"
fi
[ "$WARNINGS" -gt 0 ] && printf '%s%s item(s) need your attention (see the "!" lines above).%s\n' "$Y" "$WARNINGS" "$N"
cat <<EOF

Next steps
  1. Sign in at $SITE_URL/account/login/ with the admin or developer account, choose a new password when asked, then open $SITE_URL/admin/.
  2. In Admin > Bookings > Availability set your real business hours.
  3. Edit settings any time: nano $ENV_FILE  then  systemctl restart $SERVICE

Handy commands
  Status:   systemctl status $SERVICE
  Logs:     journalctl -u $SERVICE -f
  Update:   git pull && sudo ./install.sh --yes     (keeps your settings and data)
  Backup:   copy $DATA_DIR (database, uploads) and $ENV_FILE
  Remove:   sudo ./install.sh --uninstall
  Diagnose/repair: sudo ./install.sh --repair --yes
EOF
