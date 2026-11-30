const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

test('project lifecycle connects office workflow, purchasing, punch and customer closeout', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bbs-project-'));
  const sent = [];
  const server = createServer({ dataDir, siteUrl: 'http://localhost', adminEmails: ['admin@example.test'], notifyEmail: 'admin@example.test', mailer: async message => { sent.push(message); }, gcal: { enabled: false, upsert: async () => null, remove: async () => null } });
  await new Promise(resolve => server.listen(0, resolve));
  const base = `http://localhost:${server.address().port}`;
  const jar = {};
  const call = async (who, method, url, body) => {
    const response = await fetch(base + url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(jar[who] ? { Cookie: jar[who] } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const cookie = response.headers.get('set-cookie'); if (cookie) jar[who] = cookie.split(';')[0];
    return { status: response.status, data: (response.headers.get('content-type') || '').includes('json') ? await response.json() : null };
  };
  const token = email => sent.filter(m => m.to === email).at(-1).text.match(/token=([\w-]+)/)?.[1];
  const signup = async (who, name, email) => {
    await call(who, 'POST', '/api/auth/register', { name, email, password: 'correct-horse-1', consent: true });
    await call(who, 'POST', '/api/auth/verify', { token: token(email) });
    await call(who, 'POST', '/api/auth/login', { email, password: 'correct-horse-1' });
  };
  try {
    await signup('admin', 'Office Admin', 'admin@example.test');
    await signup('customer', 'Casey Customer', 'casey@example.test');
    const customer = await call('admin', 'POST', '/api/admin/customers', { name: 'Casey Customer', email: 'casey@example.test', phone: '555-0100', address: '1 Main St' });
    const job = await call('admin', 'POST', '/api/admin/jobs', { title: 'Kitchen refresh', customerId: customer.data.id, description: 'Paint and install flooring', address: '1 Main St' });
    assert.equal(job.status, 201);
    const id = job.data.id;
    const first = await call('admin', 'GET', `/api/projects/${id}`);
    assert.equal(first.data.project.percent, 20);
    assert.equal(first.data.project.milestones.length, 10);
    await call('admin', 'POST', `/api/projects/${id}/materials`, { vendor: 'Floor supplier', item: 'LVP flooring', qty: 250, unit: 'sf', estimated: 1200, orderBy: '2026-12-10' });
    const punch = await call('admin', 'POST', `/api/projects/${id}/punch`, { title: 'Touch up trim', area: 'Kitchen' });
    const customerView = await call('customer', 'GET', '/api/account/projects');
    assert.equal(customerView.data.projects.length, 1);
    assert.equal(customerView.data.projects[0].materials[0].item, 'LVP flooring');
    assert.equal((await call('customer', 'POST', `/api/projects/${id}/materials`, { item: 'bad' })).status, 403);
    assert.equal((await call('customer', 'POST', `/api/projects/${id}/closeout`, { name: 'Casey Customer', agree: true })).status, 409);
    await call('admin', 'POST', `/api/projects/${id}/punch/1`, { status: 'resolved' });
    await call('admin', 'POST', `/api/admin/jobs/${id}`, { status: 'completed' });
    assert.equal((await call('customer', 'POST', `/api/projects/${id}/closeout`, { name: 'Casey Customer', agree: true })).status, 200);
    const closed = await call('customer', 'GET', `/api/projects/${id}`);
    assert.ok(closed.data.project.closeout.signedAt);
    await call('admin', 'POST', `/api/projects/${id}/closeout`, { requestReview: true });
    assert.ok(sent.some(m => m.to === 'casey@example.test' && /How did we do/.test(m.subject)));
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
