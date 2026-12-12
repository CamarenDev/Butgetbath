'use strict';

// Customer retention email campaigns, automated follow-ups, open/click tracking, referral attribution & social showcase sharing.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const DEFAULT_REWARD_CENTS = 15000; // $150 referral credit / reward
const DAY_MS = 864e5;
const GIF_1X1 = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const SOCIAL_PLATFORMS = new Set(['facebook', 'instagram', 'nextdoor', 'x', 'pinterest', 'native', 'copy', 'download_card', 'showcase_publish']);
const SEGMENTS = {
  all: { label: 'All emailable customers', where: '1 = 1' },
  completed: { label: 'Past completed customers', where: "(c.status = 'completed' OR EXISTS (SELECT 1 FROM jobs j WHERE j.customer_id = c.id AND j.status = 'completed'))" },
  leads: { label: 'Open leads (no accepted estimate)', where: "c.status = 'lead' AND NOT EXISTS (SELECT 1 FROM estimates e WHERE e.customer_id = c.id AND e.status = 'accepted')" },
  idle_90d: { label: 'Idle 90+ days', where: "c.updated_at <= datetime('now', '-90 days')" },
  repeat: { label: 'Repeat / VIP customers', where: "(SELECT COUNT(*) FROM estimates e WHERE e.customer_id = c.id AND e.status = 'accepted') >= 1" }
};
const AUTOMATION_DEFS = [
  { key: 'post_project_3d', title: 'Post-project 3-day thank you + referral invite', desc: 'Sends 3 to 21 days after job completion asking for a review and sharing their personal $150 referral link.' },
  { key: 'quote_followup_7d', title: 'Open quote 7-day check-in', desc: 'Follows up 7 to 21 days after sending an estimate that is still awaiting a decision.' },
  { key: 'winback_60d', title: '60-day cold lead win-back', desc: 'Reaches out to unclosed leads after 60 days with an easy link to refresh pricing or schedule.' },
  { key: 'annual_checkup_365d', title: '1-year remodeling anniversary & care check', desc: 'Checks in around the 1-year mark after job completion for seasonal care and new referrals.' }
];

function createRetention({ db, dataDir = '', mailer, templates, siteUrl, notifyEmail = '', json, fail, readJson, currentUser, isAdmin, limited, text, operations = null }) {
  const q = sql => db.prepare(sql);
  const nowIso = () => new Date().toISOString();
  const money = c => `$${((c || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
  const emailOk = e => typeof e === 'string' && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  const mailSucceeded = r => !r || (r.ok !== false && !r.skipped && !['disabled', 'degraded'].includes(r.capability?.state));
  const getSetting = (k, d = '') => q('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? d;
  const setSetting = (k, v) => q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));

  let secret = getSetting('marketing_secret');
  if (!secret) { secret = crypto.randomBytes(24).toString('hex'); setSetting('marketing_secret', secret); }
  const unsubToken = email => crypto.createHmac('sha256', secret).update(String(email).toLowerCase()).digest('hex').slice(0, 32);
  const unsubUrl = email => `${siteUrl}/api/unsubscribe?e=${encodeURIComponent(email)}&t=${unsubToken(email)}`;

  const cleanCode = raw => String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
  const customerForUser = user => user ? q('SELECT * FROM customers WHERE user_id = ? OR LOWER(email) = LOWER(?) ORDER BY user_id IS NULL, id LIMIT 1').get(user.id, user.email || '') : null;

  function ensureReferral({ customerId = null, userId = null, name = '' } = {}) {
    let row = customerId ? q('SELECT * FROM referrals WHERE referrer_customer_id = ? LIMIT 1').get(customerId) : null;
    if (!row && userId) row = q('SELECT * FROM referrals WHERE referrer_user_id = ? LIMIT 1').get(userId);
    if (row) return row;

    const cust = customerId ? q('SELECT * FROM customers WHERE id = ?').get(customerId) : null;
    const usr = !cust && userId ? q('SELECT * FROM users WHERE id = ?').get(userId) : null;
    const baseName = String(name || cust?.name || usr?.name || 'BATH').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) || 'BATH';
    for (let attempt = 0; attempt < 8; attempt++) {
      const code = `${baseName}${crypto.randomInt(100, 9999)}`;
      try {
        const info = q('INSERT INTO referrals (referrer_customer_id, referrer_user_id, code, created_at) VALUES (?, ?, ?, ?)')
          .run(cust?.id ?? customerId ?? null, usr?.id ?? cust?.user_id ?? userId ?? null, code, nowIso());
        return q('SELECT * FROM referrals WHERE id = ?').get(info.lastInsertRowid);
      } catch { /* retry on code collision */ }
    }
    const fallback = `REF${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const info = q('INSERT INTO referrals (referrer_customer_id, referrer_user_id, code, created_at) VALUES (?, ?, ?, ?)')
      .run(cust?.id ?? customerId ?? null, usr?.id ?? cust?.user_id ?? userId ?? null, fallback, nowIso());
    return q('SELECT * FROM referrals WHERE id = ?').get(info.lastInsertRowid);
  }

  const shareUrlFor = code => `${siteUrl}/r/${encodeURIComponent(code)}`;
  const showcaseUrlFor = code => `${siteUrl}/showcase/${encodeURIComponent(code)}`;
  const escHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function customerPhotos(customer) {
    if (!customer) return [];
    const jobs = q('SELECT id, title, area FROM jobs WHERE customer_id = ? ORDER BY id DESC LIMIT 10').all(customer.id);
    if (!jobs.length) return [];
    const ids = jobs.map(j => j.id);
    const rows = q(`SELECT m.id, m.job_id, m.phase, m.caption, m.created_at, j.title AS job_title
      FROM job_media m JOIN jobs j ON j.id = m.job_id
      WHERE m.job_id IN (${ids.map(() => '?').join(',')}) AND m.type = 'image' AND m.kind != 'signature'
      ORDER BY CASE WHEN m.phase = 'after' THEN 0 WHEN m.phase = 'finish' THEN 1 WHEN m.phase = 'before' THEN 2 ELSE 3 END, m.created_at DESC LIMIT 40`).all(...ids);
    return rows.map(r => ({ id: r.id, jobId: r.job_id, jobTitle: r.job_title, phase: r.phase, caption: r.caption, url: `/api/job-media/${r.id}` }));
  }

  function socialStatsForReferral(refId) {
    const shares = q('SELECT * FROM social_shares WHERE referral_id = ? ORDER BY id DESC LIMIT 25').all(refId);
    const totalViews = q('SELECT COALESCE(SUM(views), 0) AS n FROM social_shares WHERE referral_id = ?').get(refId).n;
    return {
      totalPosts: q('SELECT COUNT(*) AS n FROM social_shares WHERE referral_id = ?').get(refId).n,
      totalViews,
      latest: shares[0] || null,
      recent: shares.map(s => ({ id: s.id, platform: s.platform, headline: s.headline, caption: s.caption, views: s.views, clicks: s.clicks, publicOptin: Boolean(s.public_optin), createdAt: s.created_at }))
    };
  }

  function showcaseHtml({ ref, shareRow, customerName }) {
    const first = String(customerName || 'A local homeowner').trim().split(/\s+/)[0] || 'A local homeowner';
    const title = shareRow?.headline || `${first}'s Bathroom Transformation | Budget Bath Solutions`;
    const desc = shareRow?.caption || `See how Budget Bath Solutions transformed ${first}'s bathroom and claim your $150 neighbor credit toward your remodel or repair.`;
    const afterImg = shareRow?.public_optin && shareRow?.photo_id ? `${siteUrl}/api/showcase/media/${encodeURIComponent(ref.code)}/${encodeURIComponent(shareRow.photo_id)}` : `${siteUrl}/gallery/tier-1-01.webp`;
    const beforeImg = shareRow?.public_optin && shareRow?.before_photo_id ? `${siteUrl}/api/showcase/media/${encodeURIComponent(ref.code)}/${encodeURIComponent(shareRow.before_photo_id)}` : (shareRow?.public_optin && shareRow?.photo_id ? '' : `${siteUrl}/gallery/before-01.webp`);
    const canonical = showcaseUrlFor(ref.code);
    const claimHref = `/r/${encodeURIComponent(ref.code)}`;
    return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(title)}</title>
<meta name="description" content="${escHtml(desc)}">
<meta name="robots" content="noindex, follow">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Budget Bath Solutions">
<meta property="og:title" content="${escHtml(title)}">
<meta property="og:description" content="${escHtml(desc)}">
<meta property="og:url" content="${escHtml(canonical)}">
<meta property="og:image" content="${escHtml(afterImg)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escHtml(title)}">
<meta name="twitter:description" content="${escHtml(desc)}">
<meta name="twitter:image" content="${escHtml(afterImg)}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/vendor/bootstrap.min.css"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/enterprise.css">
</head><body class="showcase-body">
<header class="portal-top">
  <a class="portal-brand text-dark text-decoration-none" href="/"><img src="/favicon.svg" alt="" width="30" height="30"><span>Budget Bath Solutions</span></a>
  <div class="portal-top-actions"><a class="btn btn-sm btn-brass" href="${escHtml(claimHref)}">Claim \$150 Credit &amp; Book</a></div>
</header>
<main class="portal-canvas">
  <div class="dash-panel ref-card">
    <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
      <span class="ref-code-pill">Neighbor Offer &middot; Code: ${escHtml(ref.code)}</span>
      <span class="badge text-bg-success">\$150 Project Credit Active</span>
    </div>
    <h1 class="h2 mb-2">${escHtml(title)}</h1>
    <p class="lead text-muted mb-4">${escHtml(desc)}</p>
    <div class="row g-3 mb-4">
      ${beforeImg ? `<div class="col-md-6"><figure class="mb-0"><img class="img-fluid rounded-4 border w-100" src="${escHtml(beforeImg)}" alt="Bathroom before remodel"><figcaption class="small text-muted mt-1">Before</figcaption></figure></div>` : ''}
      <div class="${beforeImg ? 'col-md-6' : 'col-12'}"><figure class="mb-0"><img class="img-fluid rounded-4 border w-100" src="${escHtml(afterImg)}" alt="Completed bathroom remodel by Budget Bath Solutions"><figcaption class="small text-muted mt-1">${beforeImg ? 'After · Completed by Budget Bath Solutions' : 'Completed by Budget Bath Solutions'}</figcaption></figure></div>
    </div>
    <div class="d-flex flex-wrap gap-2">
      <a class="btn btn-brass btn-lg" href="${escHtml(claimHref)}">Book Free In-Home Estimate (\$150 Off)</a>
      <a class="btn btn-outline-dark btn-lg" href="/gallery/">View More Transformations</a>
    </div>
  </div>
</main>
</body></html>`;
  }

  function resolveCode(raw) {
    const code = cleanCode(raw);
    return code ? q('SELECT * FROM referrals WHERE UPPER(code) = ?').get(code) : null;
  }

  async function attributeLead({ code, name = '', email = '', phone = '', customerId = null, contactId = null, estimateId = null, rewardCents = DEFAULT_REWARD_CENTS } = {}) {
    const ref = resolveCode(code);
    if (!ref) return null;
    const cleanEmail = String(email || '').trim().toLowerCase();
    // Never allow self-referral by email or customer id.
    const referrerCust = ref.referrer_customer_id ? q('SELECT * FROM customers WHERE id = ?').get(ref.referrer_customer_id) : null;
    const referrerUser = ref.referrer_user_id ? q('SELECT * FROM users WHERE id = ?').get(ref.referrer_user_id) : null;
    const referrerEmail = (referrerCust?.email || referrerUser?.email || '').toLowerCase();
    if (customerId && ref.referrer_customer_id && customerId === ref.referrer_customer_id) return null;
    if (cleanEmail && referrerEmail && cleanEmail === referrerEmail) return null;

    let linkedCustomerId = customerId;
    if (!linkedCustomerId && cleanEmail) {
      linkedCustomerId = q('SELECT id FROM customers WHERE LOWER(TRIM(email)) = ? LIMIT 1').get(cleanEmail)?.id ?? null;
    }

    const existing = cleanEmail
      ? q('SELECT * FROM referral_attributions WHERE referral_id = ? AND LOWER(referred_email) = ? LIMIT 1').get(ref.id, cleanEmail)
      : (linkedCustomerId ? q('SELECT * FROM referral_attributions WHERE referral_id = ? AND referred_customer_id = ? LIMIT 1').get(ref.id, linkedCustomerId) : null);
    if (existing) {
      if (linkedCustomerId && !existing.referred_customer_id) q('UPDATE referral_attributions SET referred_customer_id = ? WHERE id = ?').run(linkedCustomerId, existing.id);
      if (estimateId && !existing.estimate_id) q("UPDATE referral_attributions SET estimate_id = ?, status = CASE WHEN status = 'referred' THEN 'quoted' ELSE status END WHERE id = ?").run(estimateId, existing.id);
      return existing;
    }

    const now = nowIso();
    const info = q('INSERT INTO referral_attributions (referral_id, referred_name, referred_email, referred_phone, referred_customer_id, contact_id, estimate_id, status, reward_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(ref.id, String(name || '').slice(0, 120), cleanEmail, String(phone || '').slice(0, 40), linkedCustomerId ?? null, contactId ?? null, estimateId ?? null, estimateId ? 'quoted' : 'referred', Math.max(0, Number(rewardCents) || DEFAULT_REWARD_CENTS), now);
    q('UPDATE referrals SET leads_count = leads_count + 1 WHERE id = ?').run(ref.id);
    if (linkedCustomerId) {
      q('INSERT INTO customer_entries (customer_id, kind, subject, body, author, shared, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
        .run(linkedCustomerId, 'note', `Referred by ${referrerCust?.name || referrerUser?.name || ref.code}`, `Attributed automatically via referral code ${ref.code}.`, 'System', now);
    }
    operations?.activity('referral_attributed', { code: ref.code, referredEmail: cleanEmail, referredName: name });
    if (referrerEmail && emailOk(referrerEmail) && templates?.referralRewardNotice && mailer) {
      mailer({
        to: referrerEmail,
        ...templates.referralRewardNotice({
          referrerName: referrerCust?.name || referrerUser?.name || 'Friend',
          referredName: name || 'Your referral',
          reward: money(rewardCents),
          status: 'referred',
          accountUrl: `${siteUrl}/account/`
        })
      }).catch(() => {});
    }
    return q('SELECT * FROM referral_attributions WHERE id = ?').get(info.lastInsertRowid);
  }

  async function onEstimateAccepted(customer, estimate) {
    if (!customer && !estimate) return 0;
    const custId = customer?.id || estimate?.customer_id;
    const custEmail = String(customer?.email || '').trim().toLowerCase();
    const openAttrs = q(`SELECT a.*, r.referrer_customer_id, r.referrer_user_id, r.code
      FROM referral_attributions a
      JOIN referrals r ON r.id = a.referral_id
      WHERE a.status IN ('referred', 'quoted')
        AND ((? IS NOT NULL AND a.referred_customer_id = ?) OR (? != '' AND LOWER(a.referred_email) = ?))`).all(custId ?? null, custId ?? null, custEmail, custEmail);
    let converted = 0;
    const now = nowIso();
    for (const a of openAttrs) {
      q("UPDATE referral_attributions SET status = 'converted', estimate_id = COALESCE(estimate_id, ?), converted_at = ? WHERE id = ?")
        .run(estimate?.id ?? null, now, a.id);
      q('UPDATE referrals SET converted_count = converted_count + 1, reward_cents = reward_cents + ? WHERE id = ?')
        .run(a.reward_cents || DEFAULT_REWARD_CENTS, a.referral_id);
      converted++;
      const referrerCust = a.referrer_customer_id ? q('SELECT name, email FROM customers WHERE id = ?').get(a.referrer_customer_id) : null;
      const referrerUser = a.referrer_user_id ? q('SELECT name, email FROM users WHERE id = ?').get(a.referrer_user_id) : null;
      const refEmail = referrerCust?.email || referrerUser?.email || '';
      const refName = referrerCust?.name || referrerUser?.name || a.code;
      if (refEmail && emailOk(refEmail) && templates?.referralRewardNotice && mailer) {
        await mailer({
          to: refEmail,
          ...templates.referralRewardNotice({
            referrerName: refName,
            referredName: a.referred_name || customer?.name || 'Your friend',
            reward: money(a.reward_cents),
            status: 'converted',
            accountUrl: `${siteUrl}/account/`
          })
        }).catch(() => {});
      }
      if (notifyEmail && templates?.officeAlert && mailer) {
        await mailer({
          to: notifyEmail,
          ...templates.officeAlert({
            subject: `Referral converted (${a.code}) — ${money(a.reward_cents)} reward earned`,
            body: `${a.referred_name || customer?.name || 'Customer'} accepted estimate ${estimate?.number || ''}.\n\nReferrer: ${refName} (${refEmail || a.code})\nReward owed: ${money(a.reward_cents)}`,
            url: `${siteUrl}/admin/#marketing`,
            cta: 'Open Retention & Referrals'
          })
        }).catch(() => {});
      }
    }
    return converted;
  }

  function segmentRecipients(segmentKey = 'all') {
    const seg = SEGMENTS[segmentKey] || SEGMENTS.all;
    const rows = q(`SELECT c.*, COALESCE(u.notify_email, 1) AS user_notify
      FROM customers c
      LEFT JOIN users u ON u.id = c.user_id
      WHERE c.email != '' AND c.marketing_optout = 0 AND (${seg.where})
      ORDER BY c.id DESC`).all();
    const seen = new Set(), out = [];
    for (const c of rows) {
      const k = c.email.trim().toLowerCase();
      if (!emailOk(k) || seen.has(k) || !c.user_notify) continue;
      seen.add(k);
      out.push(c);
    }
    return out;
  }

  function audienceCounts() {
    const out = {};
    for (const key of Object.keys(SEGMENTS)) out[key] = segmentRecipients(key).length;
    out.optedOut = q("SELECT COUNT(DISTINCT LOWER(email)) AS n FROM customers WHERE email != '' AND marketing_optout = 1").get().n;
    return out;
  }

  function composeCampaignEmail(campaign, person, token = 'preview') {
    const ref = person.id ? ensureReferral({ customerId: person.id, userId: person.user_id, name: person.name }) : null;
    const referralCode = campaign.include_referral && ref ? ref.code : '';
    const referralUrl = referralCode ? shareUrlFor(referralCode) : '';
    const rawCta = String(campaign.cta_url || '/book/').trim();
    const targetPath = rawCta.startsWith('/') && !rawCta.startsWith('//') ? rawCta : '/book/';
    const trackedCta = token !== 'preview'
      ? `${siteUrl}/api/c/l/${token}?to=${encodeURIComponent(targetPath)}`
      : `${siteUrl}${targetPath}`;
    const pixelUrl = token !== 'preview' ? `${siteUrl}/api/c/o/${token}.gif` : '';
    return templates.retentionCampaign({
      name: person.name,
      subject: campaign.subject,
      headline: campaign.headline,
      body: campaign.body,
      ctaUrl: trackedCta,
      ctaLabel: campaign.cta_label || 'Book Free Estimate',
      promoCode: campaign.promo_code,
      promoPct: Number(campaign.promo_pct) || 0,
      referralCode,
      referralUrl,
      unsubscribeUrl: unsubUrl(person.email),
      pixelUrl,
      address: getSetting('hol_address', '')
    });
  }

  async function deliverCampaign(campaignId) {
    const camp = q('SELECT * FROM retention_campaigns WHERE id = ?').get(campaignId);
    if (!camp) return { sent: 0, failed: 0 };
    const list = segmentRecipients(camp.segment);
    q("UPDATE retention_campaigns SET status = 'sending', recipients = ? WHERE id = ?").run(list.length, camp.id);
    let sent = 0, failed = 0;
    for (const person of list) {
      const token = crypto.randomBytes(12).toString('hex');
      const existing = q('SELECT id FROM retention_sends WHERE campaign_id = ? AND email = ? COLLATE NOCASE').get(camp.id, person.email);
      if (existing) continue;
      let status = 'sent';
      try {
        const msg = composeCampaignEmail(camp, person, token);
        const outcome = await mailer({
          to: person.email,
          ...msg,
          headers: { 'List-Unsubscribe': `<${unsubUrl(person.email)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
          idempotencyKey: `retention-${camp.id}-${person.email.toLowerCase()}`
        });
        if (!mailSucceeded(outcome)) status = 'failed';
      } catch {
        status = 'failed';
      }
      q('INSERT OR IGNORE INTO retention_sends (campaign_id, customer_id, email, track_token, status, sent_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(camp.id, person.id, person.email, token, status, nowIso());
      if (status === 'sent') sent++; else failed++;
    }
    q("UPDATE retention_campaigns SET status = 'done', sent = (SELECT COUNT(*) FROM retention_sends WHERE campaign_id = ? AND status = 'sent'), failed = (SELECT COUNT(*) FROM retention_sends WHERE campaign_id = ? AND status = 'failed'), finished_at = ? WHERE id = ?")
      .run(camp.id, camp.id, nowIso(), camp.id);
    return { sent, failed, recipients: list.length };
  }

  async function runAutomations(now = Date.now(), { force = false } = {}) {
    if (!force && getSetting('ret_auto_enabled', '0') !== '1') return { skipped: true, sent: 0 };
    const sentCounts = { post_project_3d: 0, quote_followup_7d: 0, winback_60d: 0, annual_checkup_365d: 0 };
    const nowMs = now;
    const sendFollowup = async (customer, triggerKey, refId, jobTitle) => {
      if (!customer?.email || customer.marketing_optout || !emailOk(customer.email)) return false;
      const done = q('SELECT 1 FROM retention_automations WHERE customer_id = ? AND trigger_key = ? AND reference_id = ?').get(customer.id, triggerKey, refId || 0);
      if (done) return false;
      const ref = ensureReferral({ customerId: customer.id, userId: customer.user_id, name: customer.name });
      const msg = templates.retentionFollowup({
        name: customer.name,
        triggerKey,
        jobTitle,
        referralCode: ref.code,
        referralUrl: shareUrlFor(ref.code),
        reviewUrl: `${siteUrl}/gallery/#reviews`,
        bookUrl: `${siteUrl}/book/?ref=${encodeURIComponent(ref.code)}`,
        unsubscribeUrl: unsubUrl(customer.email)
      });
      const outcome = await mailer({
        to: customer.email,
        ...msg,
        headers: { 'List-Unsubscribe': `<${unsubUrl(customer.email)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
        idempotencyKey: `ret-auto-${triggerKey}-${customer.id}-${refId || 0}`
      });
      if (!mailSucceeded(outcome)) return false;
      q('INSERT OR IGNORE INTO retention_automations (customer_id, trigger_key, reference_id, sent_at) VALUES (?, ?, ?, ?)')
        .run(customer.id, triggerKey, refId || 0, new Date(nowMs).toISOString());
      sentCounts[triggerKey]++;
      return true;
    };

    // 1 & 4. Completed jobs (3-21 days -> post_project_3d, 350-380 days -> annual_checkup_365d)
    for (const j of q("SELECT j.id, j.title, j.completed_at, c.id AS cust_id, c.user_id, c.name, c.email, c.marketing_optout FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE j.status = 'completed' AND j.completed_at != ''").all()) {
      const ageDays = (nowMs - Date.parse(j.completed_at)) / DAY_MS;
      const cust = { id: j.cust_id, user_id: j.user_id, name: j.name, email: j.email, marketing_optout: j.marketing_optout };
      if (ageDays >= 3 && ageDays <= 21) await sendFollowup(cust, 'post_project_3d', j.id, j.title).catch(() => {});
      if (ageDays >= 350 && ageDays <= 385) await sendFollowup(cust, 'annual_checkup_365d', j.id, j.title).catch(() => {});
    }

    // 2. Open quotes awaiting response 7-21 days
    for (const e of q("SELECT e.id, e.title, e.updated_at, c.id AS cust_id, c.user_id, c.name, c.email, c.marketing_optout FROM estimates e JOIN customers c ON c.id = e.customer_id WHERE e.status = 'sent'").all()) {
      const ageDays = (nowMs - Date.parse(e.updated_at)) / DAY_MS;
      if (ageDays >= 7 && ageDays <= 21) {
        await sendFollowup({ id: e.cust_id, user_id: e.user_id, name: e.name, email: e.email, marketing_optout: e.marketing_optout }, 'quote_followup_7d', e.id, e.title).catch(() => {});
      }
    }

    // 3. Cold leads 60-150 days without accepted estimate
    for (const c of q("SELECT * FROM customers WHERE status = 'lead' AND marketing_optout = 0 AND email != '' AND NOT EXISTS (SELECT 1 FROM estimates e WHERE e.customer_id = customers.id AND e.status = 'accepted')").all()) {
      const ageDays = (nowMs - Date.parse(c.updated_at || c.created_at)) / DAY_MS;
      if (ageDays >= 60 && ageDays <= 150) await sendFollowup(c, 'winback_60d', 0, '').catch(() => {});
    }

    const total = Object.values(sentCounts).reduce((a, b) => a + b, 0);
    setSetting('ret_auto_last_run', new Date(nowMs).toISOString());
    return { skipped: false, sent: total, breakdown: sentCounts };
  }

  function start() {
    if (process.env.RETENTION_AUTOMATION === 'off') return () => {};
    const tick = () => runAutomations().catch(err => console.error('Retention automation error:', err.message));
    const first = setTimeout(tick, 45_000), interval = setInterval(tick, 30 * 60 * 1000);
    first.unref(); interval.unref();
    return () => { clearTimeout(first); clearInterval(interval); };
  }

  function adminSnapshot() {
    const referrals = q(`SELECT r.*, COALESCE(c.name, u.name, '') AS name, COALESCE(c.email, u.email, '') AS email
      FROM referrals r
      LEFT JOIN customers c ON c.id = r.referrer_customer_id
      LEFT JOIN users u ON u.id = r.referrer_user_id
      ORDER BY r.converted_count DESC, r.leads_count DESC, r.clicks DESC, r.id DESC`).all()
      .map(r => ({
        id: r.id, customerId: r.referrer_customer_id, userId: r.referrer_user_id,
        name: r.name || 'Customer', email: r.email, code: r.code, shareUrl: shareUrlFor(r.code),
        clicks: r.clicks, leadsCount: r.leads_count, convertedCount: r.converted_count,
        rewardCents: r.reward_cents, paidCents: r.paid_cents, owedCents: Math.max(0, r.reward_cents - r.paid_cents)
      }));
    const attributions = q(`SELECT a.*, r.code, COALESCE(c.name, u.name, r.code) AS referrer_name
      FROM referral_attributions a
      JOIN referrals r ON r.id = a.referral_id
      LEFT JOIN customers c ON c.id = r.referrer_customer_id
      LEFT JOIN users u ON u.id = r.referrer_user_id
      ORDER BY a.id DESC LIMIT 100`).all();
    const campaigns = q('SELECT * FROM retention_campaigns ORDER BY id DESC LIMIT 40').all().map(c => {
      const opened = q('SELECT COUNT(*) AS n FROM retention_sends WHERE campaign_id = ? AND opened_at IS NOT NULL').get(c.id).n;
      const clickedRecipients = q('SELECT COUNT(*) AS n FROM retention_sends WHERE campaign_id = ? AND clicked_at IS NOT NULL').get(c.id).n;
      return {
        id: c.id, name: c.name, segment: c.segment, segmentLabel: SEGMENTS[c.segment]?.label || c.segment,
        subject: c.subject, headline: c.headline, promoCode: c.promo_code, promoPct: c.promo_pct,
        status: c.status, recipients: c.recipients, sent: c.sent, failed: c.failed,
        opened, clicks: c.clicks, clickedRecipients,
        ctrPct: c.sent ? Math.round((clickedRecipients / c.sent) * 1000) / 10 : 0,
        openPct: c.sent ? Math.round((opened / c.sent) * 1000) / 10 : 0,
        createdAt: c.created_at, finishedAt: c.finished_at
      };
    });
    const autoCounts = Object.fromEntries(AUTOMATION_DEFS.map(d => [d.key, q('SELECT COUNT(*) AS n FROM retention_automations WHERE trigger_key = ?').get(d.key).n]));
    const totClicks = campaigns.reduce((a, c) => a + c.clicks, 0);
    const totSent = campaigns.reduce((a, c) => a + c.sent, 0);
    const socialRows = q(`SELECT s.*, r.code, COALESCE(c.name, 'Customer') AS customer_name
      FROM social_shares s
      LEFT JOIN referrals r ON r.id = s.referral_id
      LEFT JOIN customers c ON c.id = s.customer_id
      ORDER BY s.id DESC LIMIT 60`).all();
    const byPlatform = q('SELECT platform, COUNT(*) AS n, COALESCE(SUM(views), 0) AS views FROM social_shares GROUP BY platform ORDER BY n DESC').all();
    return {
      audience: audienceCounts(),
      segments: Object.entries(SEGMENTS).map(([k, v]) => ({ key: k, label: v.label })),
      campaigns,
      referrals,
      attributions,
      socialShares: {
        totalShares: q('SELECT COUNT(*) AS n FROM social_shares').get().n,
        showcaseViews: q('SELECT COALESCE(SUM(views), 0) AS n FROM social_shares').get().n,
        byPlatform,
        recent: socialRows.map(s => ({ id: s.id, code: s.code, customerName: s.customer_name, platform: s.platform, headline: s.headline, caption: s.caption, views: s.views, publicOptin: Boolean(s.public_optin), createdAt: s.created_at }))
      },
      summary: {
        totalReferrers: referrals.length,
        totalClicks: referrals.reduce((a, r) => a + r.clicks, 0),
        referredLeads: referrals.reduce((a, r) => a + r.leadsCount, 0),
        convertedReferrals: referrals.reduce((a, r) => a + r.convertedCount, 0),
        owedCents: referrals.reduce((a, r) => a + r.owedCents, 0),
        paidCents: referrals.reduce((a, r) => a + r.paidCents, 0),
        campaignSent: totSent,
        campaignClicks: totClicks
      },
      automations: {
        enabled: getSetting('ret_auto_enabled', '0') === '1',
        lastRun: getSetting('ret_auto_last_run', ''),
        rules: AUTOMATION_DEFS.map(d => ({ ...d, sentCount: autoCounts[d.key] || 0 }))
      }
    };
  }

  async function handle(req, res, pathname, method) {
    // 1. Public referral link redirect (/r/CODE) & Social Showcase landing page (/showcase/CODE)
    let m = pathname.match(/^\/r\/([A-Za-z0-9-]+)$/);
    if (m && (method === 'GET' || method === 'HEAD')) {
      const ref = resolveCode(m[1]);
      if (ref) q('UPDATE referrals SET clicks = clicks + 1 WHERE id = ?').run(ref.id);
      const target = ref ? `/book/?ref=${encodeURIComponent(ref.code)}` : '/book/';
      res.writeHead(302, {
        Location: target,
        'Cache-Control': 'no-store',
        ...(ref ? { 'Set-Cookie': `bbs_ref=${encodeURIComponent(ref.code)}; Path=/; Max-Age=2592000; SameSite=Lax` } : {})
      });
      res.end();
      return true;
    }

    m = pathname.match(/^\/showcase\/([A-Za-z0-9-]+)$/);
    if (m && (method === 'GET' || method === 'HEAD')) {
      const ref = resolveCode(m[1]);
      if (!ref) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Showcase not found.'); return true; }
      q('UPDATE referrals SET clicks = clicks + 1 WHERE id = ?').run(ref.id);
      const shareRow = q('SELECT * FROM social_shares WHERE referral_id = ? AND public_optin = 1 ORDER BY id DESC LIMIT 1').get(ref.id);
      if (shareRow) q('UPDATE social_shares SET views = views + 1 WHERE id = ?').run(shareRow.id);
      const cust = ref.referrer_customer_id ? q('SELECT name FROM customers WHERE id = ?').get(ref.referrer_customer_id) : null;
      const usr = !cust && ref.referrer_user_id ? q('SELECT name FROM users WHERE id = ?').get(ref.referrer_user_id) : null;
      const body = showcaseHtml({ ref, shareRow, customerName: cust?.name || usr?.name || 'Your Neighbor' });
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Set-Cookie': `bbs_ref=${encodeURIComponent(ref.code)}; Path=/; Max-Age=2592000; SameSite=Lax`
      });
      res.end(method === 'HEAD' ? undefined : body);
      return true;
    }

    m = pathname.match(/^\/api\/showcase\/media\/([A-Za-z0-9-]+)\/([a-f0-9]{32})$/);
    if (m && (method === 'GET' || method === 'HEAD')) {
      const ref = resolveCode(m[1]);
      const allowed = ref && q('SELECT 1 FROM social_shares WHERE referral_id = ? AND public_optin = 1 AND (photo_id = ? OR before_photo_id = ?) LIMIT 1').get(ref.id, m[2], m[2]);
      const media = allowed && q("SELECT file, mime FROM job_media WHERE id = ? AND type = 'image'").get(m[2]);
      if (!media || !dataDir) { fail(res, 404, 'Not found.'); return true; }
      try {
        const buf = await fs.readFile(path.join(dataDir, 'uploads', path.basename(media.file)));
        res.writeHead(200, { 'Content-Type': media.mime, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
        res.end(method === 'HEAD' ? undefined : buf);
      } catch {
        fail(res, 404, 'Not found.');
      }
      return true;
    }

    // 2. Public email open pixel & safe relative CTA click tracker
    m = pathname.match(/^\/api\/c\/o\/([a-f0-9]{16,32})\.gif$/);
    if (m && (method === 'GET' || method === 'HEAD')) {
      q('UPDATE retention_sends SET opened_at = COALESCE(opened_at, ?) WHERE track_token = ?').run(nowIso(), m[1]);
      res.writeHead(200, { 'Content-Type': 'image/gif', 'Content-Length': GIF_1X1.length, 'Cache-Control': 'no-store' });
      res.end(method === 'HEAD' ? undefined : GIF_1X1);
      return true;
    }
    m = pathname.match(/^\/api\/c\/l\/([a-f0-9]{16,32})$/);
    if (m && (method === 'GET' || method === 'HEAD')) {
      const sendRow = q('SELECT * FROM retention_sends WHERE track_token = ?').get(m[1]);
      if (sendRow) {
        q('UPDATE retention_sends SET clicked_at = COALESCE(clicked_at, ?), opened_at = COALESCE(opened_at, ?), clicks = clicks + 1 WHERE id = ?').run(nowIso(), nowIso(), sendRow.id);
        q('UPDATE retention_campaigns SET clicks = clicks + 1 WHERE id = ?').run(sendRow.campaign_id);
      }
      const rawTo = String(new URL(req.url, 'http://x').searchParams.get('to') || '/book/');
      const safeTo = rawTo.startsWith('/') && !rawTo.startsWith('//') ? rawTo : '/book/';
      res.writeHead(302, { Location: safeTo, 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }

    // 3. Customer portal referral & social sharing endpoints
    if (pathname.startsWith('/api/account/referral') || pathname === '/api/account/social-share') {
      const user = currentUser(req);
      if (!user) return fail(res, 401, 'Please sign in.'), true;
      const customer = customerForUser(user);
      const ref = ensureReferral({ customerId: customer?.id ?? null, userId: user.id, name: customer?.name || user.name });
      if (method === 'GET' && pathname === '/api/account/referral') {
        const attributions = q('SELECT id, referred_name, status, reward_cents, created_at, converted_at, rewarded_at FROM referral_attributions WHERE referral_id = ? ORDER BY id DESC LIMIT 50').all(ref.id);
        return json(res, 200, {
          code: ref.code,
          shareUrl: shareUrlFor(ref.code),
          showcaseUrl: showcaseUrlFor(ref.code),
          clicks: ref.clicks,
          leadsCount: ref.leads_count,
          convertedCount: ref.converted_count,
          rewardCents: ref.reward_cents,
          paidCents: ref.paid_cents,
          owedCents: Math.max(0, ref.reward_cents - ref.paid_cents),
          photos: customerPhotos(customer),
          socialShares: socialStatsForReferral(ref.id),
          attributions
        }), true;
      }
      if (method === 'POST' && pathname === '/api/account/social-share') {
        if (limited(req, 'social-share', 60, 60 * 60 * 1000)) return fail(res, 429, 'Too many social share updates. Try again in a bit.'), true;
        const parsed = await readJson(req, 12000);
        if (parsed.error) return fail(res, 400, 'Please check your post details.'), true;
        const b = parsed.body;
        const platform = SOCIAL_PLATFORMS.has(String(b.platform || '')) ? String(b.platform) : 'copy';
        const headline = text(b.headline || '', 160) ?? '';
        const caption = text(b.caption || '', 2000) ?? '';
        const publicOptin = b.publicOptin === false ? 0 : 1;
        const ownsPhoto = id => Boolean(id && /^[a-f0-9]{32}$/.test(id) && customer && q('SELECT 1 FROM job_media m JOIN jobs j ON j.id = m.job_id WHERE m.id = ? AND j.customer_id = ?').get(id, customer.id));
        const photoId = ownsPhoto(b.photoId) ? b.photoId : '';
        const beforePhotoId = ownsPhoto(b.beforePhotoId) ? b.beforePhotoId : '';
        const info = q('INSERT INTO social_shares (referral_id, customer_id, job_id, platform, headline, caption, photo_id, before_photo_id, public_optin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(ref.id, customer?.id ?? null, Number(b.jobId) || null, platform, headline, caption, photoId, beforePhotoId, publicOptin, nowIso());
        operations?.activity('customer_social_share', { userId: user.id, code: ref.code, platform });
        return json(res, 201, { ok: true, id: Number(info.lastInsertRowid), showcaseUrl: showcaseUrlFor(ref.code), shareUrl: shareUrlFor(ref.code), socialShares: socialStatsForReferral(ref.id) }), true;
      }
      if (method === 'POST' && pathname === '/api/account/referral/invite') {
        if (limited(req, 'referral-invite', 20, 60 * 60 * 1000)) return fail(res, 429, 'Please wait a little while before sending more invites.'), true;
        const parsed = await readJson(req, 8000);
        if (parsed.error) return fail(res, 400, 'Please enter your friend’s name and email.'), true;
        const friendName = text(parsed.body.friendName, 120), friendEmail = text(parsed.body.friendEmail, 200)?.toLowerCase();
        if (!friendName || !friendEmail || !emailOk(friendEmail)) return fail(res, 400, 'Enter a valid friend name and email address.'), true;
        if (friendEmail === user.email.toLowerCase()) return fail(res, 400, 'Enter a friend or neighbor email other than your own.'), true;
        const msg = templates.referralInvite({ referrerName: user.name, friendName, code: ref.code, referralUrl: shareUrlFor(ref.code) });
        const outcome = await mailer({ to: friendEmail, ...msg });
        if (!mailSucceeded(outcome)) return json(res, 503, { error: outcome?.error || 'Email delivery is unavailable right now.' }), true;
        operations?.activity('customer_referral_invite_sent', { userId: user.id, code: ref.code, friendEmail });
        return json(res, 200, { ok: true, code: ref.code, friendEmail }), true;
      }
      return fail(res, 404, 'Not found.'), true;
    }

    // 4. Admin retention & referral management endpoints
    if (!pathname.startsWith('/api/admin/retention')) return false;
    const user = currentUser(req);
    if (!user) return fail(res, 401, 'Please sign in.'), true;
    if (!isAdmin(user)) return fail(res, 403, 'Admin access required.'), true;
    if (method === 'GET' && pathname === '/api/admin/retention') return json(res, 200, adminSnapshot()), true;
    if (method !== 'POST') return fail(res, 405, 'Method not allowed.'), true;
    const parsed = await readJson(req, 32000);
    if (parsed.error) return fail(res, 400, 'Check your request and try again.'), true;
    const body = parsed.body;

    if (pathname === '/api/admin/retention/automations') {
      setSetting('ret_auto_enabled', body.enabled ? '1' : '0');
      return json(res, 200, { ok: true, enabled: body.enabled === true }), true;
    }
    if (pathname === '/api/admin/retention/automations/run') {
      const result = await runAutomations(Date.now(), { force: true });
      return json(res, 200, result), true;
    }
    if (pathname === '/api/admin/retention/campaigns') {
      const name = text(body.name, 140), segment = SEGMENTS[body.segment] ? body.segment : 'all';
      const subject = text(body.subject, 160), headline = text(body.headline || body.subject, 160), mailBody = text(body.body, 5000);
      const ctaLabel = text(body.ctaLabel || 'Book Free Estimate', 60) || 'Book Free Estimate';
      const rawCtaUrl = String(body.ctaUrl || '/book/').trim();
      const ctaUrl = rawCtaUrl.startsWith('/') && !rawCtaUrl.startsWith('//') ? rawCtaUrl.slice(0, 200) : '/book/';
      const promoCode = cleanCode(body.promoCode || ''), promoPct = Math.max(0, Math.min(90, Number(body.promoPct) || 0));
      const includeReferral = body.includeReferral !== false ? 1 : 0;
      if (!name || !subject || !mailBody) return fail(res, 400, 'Enter a campaign name, subject, and message.'), true;
      const campDraft = { name, segment, subject, headline, body: mailBody, cta_label: ctaLabel, cta_url: ctaUrl, promo_code: promoCode, promo_pct: promoPct, include_referral: includeReferral };
      if (body.mode === 'preview') {
        const preview = composeCampaignEmail(campDraft, { id: null, name: 'Alex Homeowner', email: 'alex@example.com' }, 'preview');
        return json(res, 200, { subject: preview.subject, text: preview.text, audienceCount: segmentRecipients(segment).length }), true;
      }
      if (body.mode === 'test') {
        const msg = composeCampaignEmail(campDraft, { id: null, name: user.name, email: user.email }, 'preview');
        const outcome = await mailer({ to: user.email, ...msg, subject: `[Test] ${msg.subject}` });
        if (!mailSucceeded(outcome)) return json(res, 503, { error: outcome?.error || 'Email delivery failed.' }), true;
        return json(res, 200, { ok: true, to: user.email }), true;
      }
      const info = q('INSERT INTO retention_campaigns (name, segment, subject, headline, body, cta_label, cta_url, promo_code, promo_pct, include_referral, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(name, segment, subject, headline, mailBody, ctaLabel, ctaUrl, promoCode, promoPct, includeReferral, 'draft', nowIso());
      const campId = Number(info.lastInsertRowid);
      const delivery = body.sendNow !== false ? await deliverCampaign(campId) : { sent: 0, failed: 0, recipients: 0 };
      return json(res, 201, { id: campId, ...delivery }), true;
    }

    m = pathname.match(/^\/api\/admin\/retention\/campaigns\/(\d+)\/send$/);
    if (m) {
      const result = await deliverCampaign(Number(m[1]));
      return json(res, 200, result), true;
    }

    if (pathname === '/api/admin/retention/referrals') {
      const custId = body.customerId ? Number(body.customerId) : null;
      const customer = custId ? q('SELECT * FROM customers WHERE id = ?').get(custId) : null;
      if (!customer) return fail(res, 400, 'Select a valid customer as referrer.'), true;
      const ref = ensureReferral({ customerId: customer.id, userId: customer.user_id, name: customer.name });
      let attribution = null;
      if (body.referredName || body.referredEmail) {
        attribution = await attributeLead({
          code: ref.code,
          name: body.referredName || '',
          email: body.referredEmail || '',
          phone: body.referredPhone || '',
          rewardCents: Math.round(Number(body.rewardDollars ?? 150) * 100)
        });
      }
      return json(res, 201, { referral: ref, attribution }), true;
    }

    m = pathname.match(/^\/api\/admin\/retention\/referrals\/(\d+)\/payout$/);
    if (m) {
      const ref = q('SELECT * FROM referrals WHERE id = ?').get(Number(m[1]));
      if (!ref) return fail(res, 404, 'Referral record not found.'), true;
      const now = nowIso();
      q('UPDATE referrals SET paid_cents = reward_cents WHERE id = ?').run(ref.id);
      q("UPDATE referral_attributions SET status = 'rewarded', rewarded_at = ? WHERE referral_id = ? AND status = 'converted'").run(now, ref.id);
      return json(res, 200, { ok: true }), true;
    }

    m = pathname.match(/^\/api\/admin\/retention\/social\/(\d+)\/toggle$/);
    if (m) {
      const s = q('SELECT id, public_optin FROM social_shares WHERE id = ?').get(Number(m[1]));
      if (!s) return fail(res, 404, 'Social share not found.'), true;
      const next = s.public_optin ? 0 : 1;
      q('UPDATE social_shares SET public_optin = ? WHERE id = ?').run(next, s.id);
      return json(res, 200, { ok: true, publicOptin: Boolean(next) }), true;
    }

    return fail(res, 404, 'Not found.'), true;
  }

  return { handle, ensureReferral, attributeLead, onEstimateAccepted, deliverCampaign, runAutomations, start, adminSnapshot };
}

module.exports = { createRetention, SEGMENTS, AUTOMATION_DEFS, DEFAULT_REWARD_CENTS };
