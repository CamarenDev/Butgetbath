const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');
const { openDb } = require('../lib/db');
const { createAccounts } = require('../scripts/create-accounts');

test('error log: records browser and server errors, hides secrets and is admin-only', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bbs-errors-'));
  const db = openDb(dataDir);
  const { created } = await createAccounts(db, [{ email: 'admin@example.com', name: 'Administrator', role: 'admin' }]);
  db.close();
  const server = createServer({ dataDir, siteUrl: 'http://localhost', adminEmails: ['admin@example.com'], mailer: async () => {} });
  await new Promise(resolve => server.listen(0, resolve));
  const base = `http://localhost:${server.address().port}`;
  const post = (url, body, cookie) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: JSON.stringify(body) });
  try {
    const report = await post('/api/client-error', { kind: 'js_error', message: '{"password":"message-secret"} x is not a function Authorization: Bearer header-secret', stack: 'TypeError: token=stack-secret\n    at foo (app.js:1:1)', url: 'http://localhost/reset?token=abc123secret', context: { line: 4, token: 'context-secret', headers: { authorization: 'Bearer hidden-auth', cookie: 'session=hidden-cookie' }, trail: ['click: a'] } });
    assert.equal(report.status, 202);
    assert.equal((await post('/api/client-error', { nope: true })).status, 400);
    const id = server.errors.record({ source: 'server', kind: 'request_failed', error: new Error('boom'), url: '/api/x?password=hunter2', method: 'POST', status: 500 });
    assert.ok(id > 0);
    assert.equal((await fetch(base + '/api/admin/errors')).status, 401);

    const login = await post('/api/auth/login', { email: 'admin@example.com', password: created[0].password });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    await post('/api/auth/change-password', { current: created[0].password, password: 'a-brand-new-pass' }, cookie);
    const data = await (await fetch(base + '/api/admin/errors?days=1', { headers: { Cookie: cookie } })).json();
    assert.equal(data.errors.length, 2);
    const text = JSON.stringify(data);
    assert.ok(!/abc123secret|hunter2|message-secret|header-secret|stack-secret|context-secret|hidden-auth|hidden-cookie/.test(text));
    const browser = data.errors.find(e => e.source === 'browser');
    assert.equal(browser.context.line, '4');
    assert.deepEqual(browser.context, { line: '4' });
    assert.equal(browser.url, '/reset?[redacted]');
    assert.equal(browser.userAgent, '');
    assert.equal(browser.userEmail, null);
    assert.match(data.errors.find(e => e.source === 'server').stack, /boom/);
    assert.equal(data.summary.open, 2);
    assert.equal((await post(`/api/admin/errors/${id}/resolve`, {}, cookie)).status, 200);
    assert.equal((await (await fetch(base + '/api/admin/errors?days=1', { headers: { Cookie: cookie } })).json()).errors.length, 1);
  } finally { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('error alerts only email admin for actionable server/process errors, not browser noise', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bbs-errors-quiet-'));
  const sent = [];
  const operations = {
    problems: [],
    problem(event, details) { this.problems.push({ event, details }); sent.push(details); },
    log() {},
    close() {}
  };
  const server = createServer({ dataDir, siteUrl: 'http://localhost', adminEmails: ['admin@example.com'], mailer: async () => {}, operations });
  await new Promise(resolve => server.listen(0, resolve));
  const base = `http://localhost:${server.address().port}`;
  try {
    const res = await fetch(`${base}/api/client-error`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'network_error', level: 'error', message: 'GET /api/employee/alerts failed: Failed to fetch' })
    });
    assert.equal(res.status, 202);
    assert.equal(sent.length, 0);
    server.errors.record({ source: 'server', kind: 'request_failed', level: 'error', message: 'Real server crash' });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].source, 'server');
  } finally { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});
