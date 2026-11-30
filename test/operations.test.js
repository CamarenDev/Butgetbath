const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createOperations } = require('../lib/operations');

test('operations log records activity and rate-limits repeated alerts', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bbs-ops-'));
  const sent = [];
  const mailer = async message => { sent.push(message); return { ok: true }; };
  const templates = { officeAlert: ({ subject, body, url }) => ({ subject, html: body, text: `${body}\n${url}` }) };
  const time = Date.parse('2026-01-01T00:00:00Z');
  const operations = createOperations({ dataDir, mailer, templates, notifyEmail: 'owner@example.test', siteUrl: 'https://example.test', alertCooldownMs: 60_000, now: () => time, maxBytes: 1_000_000 });
  try {
    operations.log('server_started', { pid: 123 });
    await operations.activity('customer_signup', { email: 'casey@example.test', password: 'hidden' }, { notify: true, subject: 'New customer signup', body: 'Casey signed up.' });
    await operations.problem('server_down', { message: 'No response', fingerprint: 'down-1' });
    await operations.problem('server_down', { message: 'No response again', fingerprint: 'down-1' });
    const lines = fs.readFileSync(operations.file, 'utf8').trim().split('\n').map(JSON.parse);
    assert.strictEqual(lines[0].event, 'server_started');
    assert.ok(lines.some(line => line.event === 'customer_signup' && line.email === 'casey@example.test' && !('password' in line)));
    assert.ok(lines.some(line => line.event === 'admin_email_throttled'));
    assert.strictEqual(sent.length, 2);
    assert.match(sent[0].subject, /New customer signup/);
    assert.match(sent[1].subject, /No response/);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('operations log rotates without losing the newest event', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bbs-ops-rotate-'));
  try {
    const operations = createOperations({ dataDir, maxBytes: 150 });
    operations.log('one', { value: 'x'.repeat(80) });
    operations.log('two', { value: 'y'.repeat(80) });
    assert.ok(fs.existsSync(`${operations.file}.1`));
    assert.match(fs.readFileSync(operations.file, 'utf8'), /"event":"two"/);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
