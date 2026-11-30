'use strict';

const webpush = require('web-push');

const endpointOk = value => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && url.hostname.length <= 253;
  } catch { return false; }
};

function createPush({ db, config = {}, json, fail, readJson, currentUser, operations = null, transport = webpush }) {
  const enabled = Boolean(config.enabled && config.publicKey && config.privateKey && config.subject);
  if (enabled) transport.setVapidDetails(config.subject, config.publicKey, config.privateKey);
  const q = sql => db.prepare(sql);

  function removeSubscription(endpoint) {
    q('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
  }

  async function sendTo(subscription, payload) {
    try {
      await transport.sendNotification({
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.p256dh, auth: subscription.auth }
      }, JSON.stringify(payload), { TTL: 86400, urgency: payload.urgent ? 'high' : 'normal' });
      operations?.log('push_delivery_sent', { userId: subscription.user_id, tag: payload.tag || '', subject: payload.title || '' });
      return true;
    } catch (error) {
      if (error?.statusCode === 404 || error?.statusCode === 410) {
        removeSubscription(subscription.endpoint);
        operations?.log('push_subscription_expired', { userId: subscription.user_id }, 'warn');
        return false;
      }
      operations?.problem('push_delivery_failed', { message: error.message, status: error.statusCode, userId: subscription.user_id, fingerprint: `push:${error.statusCode || error.name || error.message}` });
      return false;
    }
  }

  async function notifyUser(userId, payload) {
    if (!enabled || !userId) return { sent: 0, skipped: true };
    const subscriptions = q('SELECT * FROM push_subscriptions WHERE user_id = ?').all(userId);
    const results = await Promise.all(subscriptions.map(subscription => sendTo(subscription, payload)));
    return { sent: results.filter(Boolean).length, subscriptions: results.length };
  }

  async function notifyUsers(userIds, payload) {
    let sent = 0, subscriptions = 0;
    for (const userId of new Set(userIds.filter(Boolean))) {
      const result = await notifyUser(userId, payload);
      sent += result.sent;
      subscriptions += result.subscriptions || 0;
    }
    return { sent, subscriptions };
  }

  async function handle(req, res, pathname, method) {
    if (pathname === '/api/push/config' && method === 'GET') {
      const user = currentUser(req);
      return json(res, 200, { enabled, publicKey: enabled ? config.publicKey : '', authenticated: Boolean(user), subscribed: user ? Boolean(q('SELECT 1 FROM push_subscriptions WHERE user_id = ?').get(user.id)) : false }), true;
    }
    if (pathname !== '/api/push/subscription') return false;
    const user = currentUser(req);
    if (!user) return fail(res, 401, 'Please sign in to enable browser notifications.'), true;
    if (method === 'DELETE') {
      const { body, error } = await readJson(req, 8000);
      if (error) return fail(res, 400, 'Invalid notification subscription.'), true;
      if (typeof body.endpoint !== 'string' || body.endpoint.length > 2048) return fail(res, 400, 'Invalid notification subscription.'), true;
      q('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(user.id, body.endpoint);
      operations?.activity('push_unsubscribed', { userId: user.id });
      return json(res, 200, { ok: true }), true;
    }
    if (method !== 'POST') return fail(res, 405, 'Method not allowed.'), true;
    if (!enabled) return fail(res, 503, 'Browser notifications are not configured yet.'), true;
    const { body, error } = await readJson(req, 8000);
    if (error) return fail(res, 400, 'Invalid notification subscription.'), true;
    const endpoint = body.endpoint;
    const p256dh = body.keys?.p256dh;
    const auth = body.keys?.auth;
    if (!endpointOk(endpoint) || endpoint.length > 2048 || typeof p256dh !== 'string' || p256dh.length > 1024 || typeof auth !== 'string' || auth.length > 512) {
      return fail(res, 400, 'Invalid notification subscription.'), true;
    }
    const now = new Date().toISOString();
    q(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, updated_at = excluded.updated_at`)
      .run(user.id, endpoint, p256dh, auth, now, now);
    operations?.activity('push_subscribed', { userId: user.id });
    return json(res, 201, { ok: true }), true;
  }

  return { enabled, publicKey: config.publicKey || '', handle, notifyUser, notifyUsers };
}

module.exports = { createPush, endpointOk };
