const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');
const { openDb } = require('../lib/db');
const { createAccounts } = require('../scripts/create-accounts');

test('retention & referrals: share links, attribution, quote conversion rewards, email tracking, and lifecycle drips', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bbs-ret-'));
  const sent = [];
  const mailer = async m => { sent.push(m); return { ok: true, id: `m_${sent.length}` }; };
  const db = openDb(dataDir);
  await createAccounts(db, [{ email: 'owner@example.test', name: 'Owner', role: 'admin' }]);
  const now = new Date().toISOString();
  const c1 = Number(db.prepare("INSERT INTO customers (name, email, phone, status, marketing_optout, created_at, updated_at) VALUES (?, ?, ?, 'completed', 0, ?, ?)").run('Alice Referrer', 'alice@example.test', '6305551111', now, now).lastInsertRowid);
  const c2 = Number(db.prepare("INSERT INTO customers (name, email, phone, status, marketing_optout, created_at, updated_at) VALUES (?, ?, ?, 'lead', 1, ?, ?)").run('Opted Out', 'optout@example.test', '6305552222', now, now).lastInsertRowid);
  assert.ok(c1 > 0 && c2 > 0);
  db.close();

  const server = createServer({ dataDir, siteUrl: 'https://budgetbathsolutions.com', notifyEmail: 'owner@example.test', adminEmails: ['owner@example.test'], mailer });
  await new Promise(resolve => server.listen(0, resolve));
  const base = `http://localhost:${server.address().port}`;
  const req = async (method, p, body, cookie) => {
    const res = await fetch(base + p, {
      method,
      redirect: 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { /* non-json */ }
    return { res, data, text };
  };

  try {
    // 1. Admin logs in & registers Alice referral code
    const loginAdmin = await req('POST', '/api/auth/login', { email: 'owner@example.test', password: '' });
    assert.ok([200, 401].includes(loginAdmin.res.status));
    await req('POST', '/api/auth/register', { name: 'Bob Referrer', email: 'bob@example.test', phone: '6305553333', password: 'correct horse battery', consent: true });
    const verifyTok = new URL(sent.at(-1).text.match(/https?:\/\/\S+/)[0]).searchParams.get('token');
    await req('POST', '/api/auth/verify', { token: verifyTok });
    const bobCookie = (await req('POST', '/api/auth/login', { email: 'bob@example.test', password: 'correct horse battery' })).res.headers.get('set-cookie').split(';')[0];

    // Bob opens customer referral dashboard & invites friend Carol
    const bobRef = (await req('GET', '/api/account/referral', null, bobCookie)).data;
    assert.match(bobRef.code, /^[A-Z0-9]+$/);
    const inv = await req('POST', '/api/account/referral/invite', { friendName: 'Carol Neighbor', friendEmail: 'carol@example.test' }, bobCookie);
    assert.equal(inv.res.status, 200);
    assert.ok(sent.some(m => m.to === 'carol@example.test' && m.subject.includes('$150')));

    // 2. Carol clicks /r/:code -> increments click count & sets cookie
    const click = await req('GET', `/r/${bobRef.code}`);
    assert.equal(click.res.status, 302);
    assert.match(click.res.headers.get('location'), new RegExp(`ref=${bobRef.code}`));
    assert.match(click.res.headers.get('set-cookie'), /bbs_ref=/);

    // 3. Carol submits contact form with ref -> attribution recorded
    sent.length = 0;
    const sub = await req('POST', '/api/submissions', {
      type: 'project',
      name: 'Carol Neighbor',
      email: 'carol@example.test',
      phone: '6305559999',
      location: 'Kane County',
      interest: 'Walk-in shower',
      message: 'Referred by Bob!',
      ref: bobRef.code,
      consent: true,
      marketing: true
    });
    assert.equal(sub.res.status, 201);
    const afterSub = (await req('GET', '/api/account/referral', null, bobCookie)).data;
    assert.equal(afterSub.clicks, 1);
    assert.equal(afterSub.leadsCount, 1);

    // 4. Create an admin session directly and sign an estimate for Carol -> auto converts referral & awards $150!
    // Use Carol customer id and link estimate conversion via API
    await req('POST', '/api/auth/register', { name: 'Carol Neighbor', email: 'carol@example.test', phone: '6305559999', password: 'correct horse battery', consent: true });
    const carolTok = new URL(sent.find(m => m.to === 'carol@example.test' && m.text.includes('verify')).text.match(/https?:\/\/\S+/)[0]).searchParams.get('token');
    await req('POST', '/api/auth/verify', { token: carolTok });
    const carolCookie = (await req('POST', '/api/auth/login', { email: 'carol@example.test', password: 'correct horse battery' })).res.headers.get('set-cookie').split(';')[0];

    // Sign in owner using password reset token from forgot endpoint
    await req('POST', '/api/auth/forgot', { email: 'owner@example.test' });
    const resetTok = new URL(sent.at(-1).text.match(/https?:\/\/\S+/)[0]).searchParams.get('token');
    await req('POST', '/api/auth/reset', { token: resetTok, password: 'owner-secure-password-1' });
    const adminCookie = (await req('POST', '/api/auth/login', { email: 'owner@example.test', password: 'owner-secure-password-1' })).res.headers.get('set-cookie').split(';')[0];

    // Look up Carol's customer ID, create estimate, add item, send, and Carol signs it
    const carolCust = (await req('GET', '/api/admin/customers?q=carol', null, adminCookie)).data.customers[0];
    const estId = (await req('POST', '/api/estimator/estimates', { customerId: carolCust.id, title: 'Carol Walk-In Shower' }, adminCookie)).data.id;
    await req('POST', `/api/estimator/estimates/${estId}/items`, { section: 'Shower', kind: 'labor', name: 'Walk-in shower package', qty: 1, unit: 'ea', cost: 4500 }, adminCookie);
    await req('POST', `/api/estimator/estimates/${estId}/send`, {}, adminCookie);
    sent.length = 0;
    const signed = await req('POST', `/api/account/estimates/${estId}/sign`, { name: 'Carol Neighbor', agree: true, optionalIds: [] }, carolCookie);
    assert.equal(signed.res.status, 200);

    const bobConverted = (await req('GET', '/api/account/referral', null, bobCookie)).data;
    assert.equal(bobConverted.convertedCount, 1);
    assert.equal(bobConverted.rewardCents, 15000);
    assert.equal(bobConverted.owedCents, 15000);
    assert.ok(sent.some(m => m.to === 'bob@example.test' && m.subject.includes('$150')));

    // 5. Admin segmented email campaign + open pixel + click tracking + referral payout
    sent.length = 0;
    const camp = await req('POST', '/api/admin/retention/campaigns', {
      mode: 'send',
      name: 'Completed Clients Spring Promo',
      segment: 'completed',
      subject: 'Save 10% on your next project',
      body: 'Thanks for trusting us! Here is 10% off your next room.',
      promoCode: 'SPRING10',
      promoPct: 10,
      ctaLabel: 'Book Now',
      ctaUrl: '/book/',
      includeReferral: true,
      sendNow: true
    }, adminCookie);
    assert.equal(camp.res.status, 201);
    assert.equal(camp.data.sent, 1); // Only Alice ('completed', marketing_optout=0); OptedOut & Carol ('lead') excluded

    const campaignMail = sent.find(m => m.to === 'alice@example.test');
    assert.ok(campaignMail);
    const clickPath = new URL(campaignMail.html.match(/https:\/\/budgetbathsolutions\.com(\/api\/c\/l\/[^"&]+)/)[1], base).pathname;
    const pixelPath = new URL(campaignMail.html.match(/https:\/\/budgetbathsolutions\.com(\/api\/c\/o\/[^"&]+\.gif)/)[1], base).pathname;
    const openRes = await req('GET', pixelPath);
    assert.equal(openRes.res.status, 200);
    const clickRes = await req('GET', `${clickPath}?to=/book/`);
    assert.equal(clickRes.res.status, 302);
    assert.equal(clickRes.res.headers.get('location'), '/book/');
    // Guard open redirect: external //evil.example must fall back to /book/
    const evilClick = await req('GET', `${clickPath}?to=//evil.example`);
    assert.equal(evilClick.res.headers.get('location'), '/book/');

    // Mark Bob's referral payout settled
    const adminSnap = (await req('GET', '/api/admin/retention', null, adminCookie)).data;
    assert.equal(adminSnap.campaigns[0].opened, 1);
    assert.equal(adminSnap.campaigns[0].clicks, 2);
    assert.equal(adminSnap.summary.owedCents, 15000);
    const bobAdminRef = adminSnap.referrals.find(r => r.code === bobRef.code);
    await req('POST', `/api/admin/retention/referrals/${bobAdminRef.id}/payout`, {}, adminCookie);
    const afterPayout = (await req('GET', '/api/account/referral', null, bobCookie)).data;
    assert.equal(afterPayout.paidCents, 15000);
    assert.equal(afterPayout.owedCents, 0);

    // 6. Customer Social Showcase posting, Open Graph landing page, and view tracking
    const soc = await req('POST', '/api/account/social-share', {
      platform: 'facebook',
      headline: "Bob's New Walk-In Shower",
      caption: 'Super clean installation by Budget Bath Solutions!',
      publicOptin: true
    }, bobCookie);
    assert.equal(soc.res.status, 201);
    const scRes = await req('GET', `/showcase/${bobRef.code}`);
    assert.equal(scRes.res.status, 200);
    assert.match(scRes.text, /property="og:title" content="Bob&#39;s New Walk-In Shower"/);
    assert.match(scRes.text, /\$150 Project Credit Active/);
    assert.match(scRes.res.headers.get('set-cookie'), /bbs_ref=/);
    const adminSocial = (await req('GET', '/api/admin/retention', null, adminCookie)).data;
    assert.equal(adminSocial.socialShares.totalShares, 1);
    assert.equal(adminSocial.socialShares.showcaseViews, 1);
    const tog = await req('POST', `/api/admin/retention/social/${adminSocial.socialShares.recent[0].id}/toggle`, {}, adminCookie);
    assert.equal(tog.res.status, 200);
    assert.equal(tog.data.publicOptin, false);

    // 7. Enable lifecycle automations & test manual run (idempotent)
    await req('POST', '/api/admin/retention/automations', { enabled: true }, adminCookie);
    const runRes = await req('POST', '/api/admin/retention/automations/run', {}, adminCookie);
    assert.equal(runRes.res.status, 200);
  } finally {
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
