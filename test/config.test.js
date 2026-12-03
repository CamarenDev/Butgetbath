const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { validateConfig } = require('../lib/config');
const { requestHealth } = require('../scripts/start-server');

test('runtime config validates core settings and degrades incomplete optional integrations', () => {
  assert.throws(() => validateConfig({ PORT: '90000' }), /PORT/);
  assert.throws(() => validateConfig({ SITE_URL: 'file:///tmp/app' }), /http/);
  assert.throws(() => validateConfig({ TRUST_PROXY_IPS: 'not-an-address' }), /TRUST_PROXY_IPS/);

  const warnings = [];
  const config = validateConfig({
    RESEND_API_KEY: 'test-key',
    GOOGLE_CALENDAR_ID: 'calendar-id',
    GOOGLE_SERVICE_ACCOUNT_JSON: '{"not":"complete"}',
    TRUST_PROXY: '1'
  }, { warn: message => warnings.push(message) });
  assert.equal(config.email.enabled, false);
  assert.equal(config.calendar.enabled, false);
  assert.equal(config.push.enabled, false);
  assert.equal(config.trustProxy, true);
  assert.deepEqual(config.trustedProxyIps, []);
  assert.ok(warnings.some(message => /Email is disabled/.test(message)));
  assert.ok(warnings.some(message => /Google Calendar sync is disabled/.test(message)));
  assert.ok(warnings.some(message => /loopback proxies/.test(message)));
});

test('supervisor rejects a successful response from the wrong service', async t => {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<p>not the Budget Bath health endpoint</p>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;
  await assert.rejects(requestHealth({ host: '127.0.0.1', port }, 1000), /invalid JSON/);
});
