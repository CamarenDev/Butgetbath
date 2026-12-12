'use strict';

const fs = require('node:fs');
const path = require('node:path');

const clean = value => {
  if (value instanceof Error) return { message: value.message, name: value.name };
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(clean);
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (/password|secret|token|authorization|cookie|api[_-]?key/i.test(key)) continue;
    result[key] = clean(item);
  }
  return result;
};

function createOperations({ dataDir, mailer = null, templates = null, notifyEmail = '', siteUrl = '', logName = 'operations.log', maxBytes = 10 * 1024 * 1024, alertCooldownMs = 60 * 60 * 1000, now = () => Date.now() } = {}) {
  const file = path.join(dataDir, logName);
  const alerts = new Map();
  let closed = false;
  fs.mkdirSync(dataDir, { recursive: true });
  try { fs.writeFileSync(file, '', { flag: 'a', mode: 0o640 }); } catch (error) {
    console.error('Unable to create operations log:', error.message);
  }

  function log(event, details = {}, level = 'info') {
    if (closed) return null;
    const entry = {
      ...clean(details),
      at: new Date(now()).toISOString(),
      level,
      event
    };
    const line = `${JSON.stringify(entry)}\n`;
    try {
      if (maxBytes > 0 && fs.existsSync(file) && fs.statSync(file).size + Buffer.byteLength(line) > maxBytes) {
        fs.rmSync(`${file}.1`, { force: true });
        fs.renameSync(file, `${file}.1`);
      }
      fs.appendFileSync(file, line, { mode: 0o640 });
    } catch (error) {
      console.error('Operations log write failed:', error.message);
    }
    return entry;
  }

  async function email({ subject, body, url = '' }) {
    if (!notifyEmail) {
      log('admin_email_skipped', { subject, reason: 'NOTIFY_EMAIL is not configured' }, 'warn');
      return { ok: false, skipped: true };
    }
    if (!mailer || !templates) {
      log('admin_email_skipped', { subject, reason: 'Email provider is not initialized' }, 'warn');
      return { ok: false, skipped: true };
    }
    try {
      const result = await mailer({ to: notifyEmail, ...templates.officeAlert({ subject, body, url, cta: 'Open the site' }) });
      if (result?.skipped) log('admin_email_skipped', { subject, reason: result.error || 'Email is disabled' }, 'warn');
      else log('admin_email_sent', { subject, recipient: notifyEmail });
      return result;
    } catch (error) {
      log('admin_email_failed', { subject, message: error.message }, 'error');
      return { ok: false, error: error.message };
    }
  }

  async function activity(event, details, { subject, body, url = '', notify = false } = {}) {
    log(event, details);
    if (notify) return email({ subject: subject || event, body: body || JSON.stringify(clean(details)), url });
    return null;
  }

  async function problem(event, details = {}) {
    log(event, details, 'error');
    const key = String(details.fingerprint || details.kind || event);
    const last = alerts.get(key);
    if (last !== undefined && now() - last < alertCooldownMs) {
      log('admin_email_throttled', { event, fingerprint: key }, 'warn');
      return { ok: false, throttled: true };
    }
    alerts.set(key, now());
    if (alerts.size > 1000) alerts.clear();
    const summary = details.message || details.reason || event.replaceAll('_', ' ');
    return email({
      subject: `[Budget Bath alert] ${summary}`,
      body: [
        `A site or server problem was detected: ${summary}`,
        details.url && `URL: ${details.url}`,
        details.status && `HTTP status: ${details.status}`,
        details.exitCode !== undefined && `Process exit code: ${details.exitCode}`,
        `Time: ${new Date(now()).toISOString()}`,
        `Operations log: ${file}`
      ].filter(Boolean).join('\n\n'),
      url: `${siteUrl}/admin/#errors`
    });
  }

  const close = details => {
    if (closed) return;
    if (fs.existsSync(dataDir)) log('operations_closed', details || {});
    closed = true;
  };

  return { file, log, email, activity, problem, close };
}

module.exports = { createOperations, cleanOperationDetails: clean };
