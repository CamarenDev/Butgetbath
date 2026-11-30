const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDb } = require('../lib/db');
const { createPush, endpointOk } = require('../lib/push');

test('push subscriptions are account-scoped and deliver customer/admin payloads', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bbs-push-'));
  const db = openDb(dataDir);
  const sent = [];
  const events = [];
  db.prepare("INSERT INTO users (id, email, name, password_hash, created_at, verified) VALUES (1, 'owner@example.test', 'Owner', 'x', ?, 1), (2, 'casey@example.test', 'Casey', 'x', ?, 1)").run(new Date().toISOString(), new Date().toISOString());
  let body = {};
  const response = {};
  const push = createPush({
    db,
    config: { enabled: true, publicKey: 'public', privateKey: 'private', subject: 'mailto:owner@example.test' },
    json: (_res, status, value) => Object.assign(response, { status, ...value }),
    fail: (_res, status, error) => Object.assign(response, { status, error }),
    readJson: async () => ({ body }),
    currentUser: req => req.user,
    operations: { log: (...args) => events.push(args), activity: (...args) => events.push(args), problem: (...args) => events.push(args) },
    transport: {
      setVapidDetails: () => {},
      sendNotification: async (subscription, payload) => sent.push({ subscription, payload: JSON.parse(payload) })
    }
  });
  try {
    body = { endpoint: 'https://push.example.test/sub/owner', keys: { p256dh: 'owner-key', auth: 'owner-auth' } };
    await push.handle({ user: { id: 1 } }, {}, '/api/push/subscription', 'POST');
    assert.equal(response.status, 201);
    body = { endpoint: 'https://push.example.test/sub/customer', keys: { p256dh: 'customer-key', auth: 'customer-auth' } };
    await push.handle({ user: { id: 2 } }, {}, '/api/push/subscription', 'POST');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n, 2);

    const admin = await push.notifyUser(1, { title: 'New customer request', body: 'Casey sent a request.', url: '/account/request/?id=42', tag: 'request-42' });
    const customer = await push.notifyUser(2, { title: 'New reply', body: 'We can help.', url: '/account/request/?id=42', tag: 'request-42' });
    assert.deepEqual({ admin, customer }, { admin: { sent: 1, subscriptions: 1 }, customer: { sent: 1, subscriptions: 1 } });
    assert.equal(sent[0].payload.title, 'New customer request');
    assert.equal(sent[1].payload.url, '/account/request/?id=42');

    body = { endpoint: 'https://push.example.test/sub/customer' };
    await push.handle({ user: { id: 1 } }, {}, '/api/push/subscription', 'DELETE');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n, 2, 'a user cannot delete another account subscription');
  } finally {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('push endpoints are validated', () => {
  assert.ok(endpointOk('https://updates.push.services.mozilla.com/sub/123'));
  assert.ok(!endpointOk('http://example.test/sub'));
  assert.ok(!endpointOk('https://user:secret@example.test/sub'));
});
