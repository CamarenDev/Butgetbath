const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');
const dispatch = require('../lib/dispatch');

test('job dispatch: skill-matched queue, first-to-claim race, and even round-robin rotation', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bbs-disp-'));
  const sent = [];
  const server = createServer({ dataDir, siteUrl: 'http://localhost', adminEmails: ['admin@example.com'], notifyEmail: 'office@example.com', mailer: async m => { sent.push(m); }, gcal: { enabled: false, sync: async () => null, remove: async () => null }, receiver: null });
  await new Promise(r => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const jar = {};
  const call = async (who, method, url, body) => {
    const res = await fetch(base + url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(jar[who] ? { Cookie: jar[who] } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) jar[who] = set.split(';')[0];
    return { res, data: (res.headers.get('content-type') || '').includes('json') ? await res.json() : null };
  };
  const token = to => sent.filter(m => m.to === to).at(-1).text.match(/token=([\w-]+)/)[1];

  try {
    await call('admin', 'POST', '/api/auth/register', { name: 'Admin', email: 'admin@example.com', password: 'correct-horse-1', consent: true });
    await call('admin', 'POST', '/api/auth/verify', { token: token('admin@example.com') });
    await call('admin', 'POST', '/api/auth/login', { email: 'admin@example.com', password: 'correct-horse-1' });

    // Submit application and verify HR fit score & hiring with rate/training days
    await call('anon', 'POST', '/api/applications', {
      name: 'Tile Tim', email: 'tim@example.com', phone: '6305550101', city: 'Aurora',
      trades: ['Tile setter'], years: '7', ownVehicle: 'yes', ownTools: 'yes', workAuthorized: 'yes',
      experience: 'Seven years custom shower tile and waterproofing.', over18: 'yes', consent: true
    });
    const apps = (await call('admin', 'GET', '/api/admin/applications')).data.applications;
    assert.ok(apps[0].fitScore >= 40, 'applicant receives server-computed fit score');

    // Hire two tile setters (signed-off) and one plumber
    for (const [who, name, email, roleTitle, appId] of [
      ['t1', 'Tile Tim', 'tim@example.com', 'Tile setter', apps[0].id],
      ['t2', 'Tile Tina', 'tina@example.com', 'Tile setter', undefined],
      ['p1', 'Plumber Pat', 'pat@example.com', 'Plumber', undefined]
    ]) {
      const emp = (await call('admin', 'POST', '/api/admin/employees', { name, email, roleTitle, rate: 30, skipOnboarding: true, ...(appId ? { applicationId: appId } : {}) })).data;
      assert.ok(emp.id);
      await call(who, 'POST', '/api/auth/reset', { token: token(email), password: 'correct-horse-2' });
      await call(who, 'POST', '/api/auth/login', { email, password: 'correct-horse-2' });
    }

    // Employee App/Training handbook & Field SOPs are accessible
    const guide = await call('t1', 'GET', '/api/employee/guide');
    assert.equal(guide.res.status, 200);
    assert.ok(guide.data.modules.some(m => m.key === 'app-system'));
    assert.ok(guide.data.sops.some(s => /How the Employee App Works/i.test(s.title)));

    // First-to-claim race: matching job appears in queue, first to claim wins, second gets 409
    const qJob = (await call('admin', 'POST', '/api/admin/jobs', {
      title: 'Walk-in shower tile install', area: 'Aurora', address: '123 Maple St',
      description: 'Kerdi waterproofing and porcelain wall tile', requiredTrades: ['Tile setter'], queueMode: 'queue'
    })).data.id;
    const t1Open = (await call('t1', 'GET', '/api/employee/jobs')).data.open;
    const p1Open = (await call('p1', 'GET', '/api/employee/jobs')).data.open;
    assert.equal(t1Open.find(j => j.id === qJob).matched, true);
    assert.equal(p1Open.find(j => j.id === qJob).matched, false);

    assert.equal((await call('t1', 'POST', `/api/employee/jobs/${qJob}/claim`, {})).res.status, 200);
    assert.equal((await call('t2', 'POST', `/api/employee/jobs/${qJob}/claim`, {})).res.status, 409);
    const t1Active = (await call('t1', 'GET', '/api/employee/jobs')).data.active;
    assert.equal(t1Active.find(j => j.id === qJob).address, '123 Maple St');
    assert.equal((await call('t2', 'GET', '/api/employee/jobs')).data.open.length, 0);

    // Fair round-robin auto-dispatch when unclaimed (queueWindowMinutes = 0 expires immediately)
    const j2 = (await call('admin', 'POST', '/api/admin/jobs', {
      title: 'Hall bath floor tile', area: 'Naperville', address: '45 Oak Ave',
      requiredTrades: ['Tile setter'], queueMode: 'queue', queueWindowMinutes: 0
    })).data.id;
    const j3 = (await call('admin', 'POST', '/api/admin/jobs', {
      title: 'Subway wall tile repair', area: 'Geneva', address: '88 River Rd',
      requiredTrades: ['Tile setter'], queueMode: 'queue', queueWindowMinutes: 0
    })).data.id;

    // Trigger sweep: Tina never got a job yet so Tina gets j2, then Tim gets j3 evenly in order!
    const sweep1 = (await call('admin', 'POST', '/api/admin/dispatch', { runSweep: true })).data.sweep;
    assert.equal(sweep1.assigned, 2);
    const t2ActiveIds = (await call('t2', 'GET', '/api/employee/jobs')).data.active.map(j => j.id);
    const t1ActiveIds = (await call('t1', 'GET', '/api/employee/jobs')).data.active.map(j => j.id);
    assert.ok(t2ActiveIds.includes(j2), 'Tile Tina (longest since last dispatch) gets job 2');
    assert.ok(t1ActiveIds.includes(j3), 'Tile Tim next in rotation gets job 3');

    // Plumbing job prefers Plumber Pat
    const j4 = (await call('admin', 'POST', '/api/admin/jobs', {
      title: 'Shower valve & drain rough-in', area: 'Oswego', address: '12 Pine Ct',
      requiredTrades: ['Plumber'], queueMode: 'queue', queueWindowMinutes: 0
    })).data.id;
    const manualDispatch = await call('admin', 'POST', `/api/admin/jobs/${j4}/dispatch`, {});
    assert.equal(manualDispatch.res.status, 200);
    assert.equal(manualDispatch.data.employee.name, 'Plumber Pat');
  } finally {
    await new Promise(r => server.close(r));
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  }
});

test('dispatch.inferTrades detects specialty trades from estimate scope', () => {
  assert.deepEqual(dispatch.inferTrades('Bathroom remodel', 'Install porcelain floor tile and shower valve', []), ['Tile setter', 'Plumber', 'Remodeler / carpenter']);
  assert.ok(dispatch.inferTrades('Electrical GFCI and bath fan', '', []).includes('Electrician'));
});
