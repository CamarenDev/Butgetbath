const CACHE = 'bbs-v12';
const OFFLINE = '/offline/';

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.add(OFFLINE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin/') || url.pathname.startsWith('/account/') || url.pathname.startsWith('/employee/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE)));
    return;
  }
  if (/\.(css|js|svg|png|webp|jpg)$/.test(url.pathname)) {
    // Network first so a new release is never hidden behind stale cached styles or scripts.
    event.respondWith(fetch(request).then(res => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(request, copy)); } return res; }).catch(() => caches.match(request)));
  }
});

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data?.json() || {}; } catch { data = { body: event.data?.text() || '' }; }
  const title = String(data.title || 'Budget Bath Solutions');
  const options = {
    body: String(data.body || 'You have a new update.').slice(0, 240),
    icon: data.icon || '/icon-192.png',
    badge: data.badge || '/favicon.svg',
    tag: data.tag || 'budget-bath-update',
    renotify: true,
    data: { url: data.url || '/' },
    actions: [{ action: 'open', title: 'View update' }, { action: 'dismiss', title: 'Dismiss' }]
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  if (event.action === 'dismiss') return;
  const target = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windows => {
    const same = windows.find(client => {
      try { return new URL(client.url).origin === self.location.origin; } catch { return false; }
    });
    if (same) return same.focus().then(client => client.navigate ? client.navigate(target) : client);
    return clients.openWindow(target);
  }));
});

self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil((async () => {
    const response = await fetch('/api/push/config', { credentials: 'include', cache: 'no-store' });
    if (!response.ok) return;
    const config = await response.json();
    if (!config.enabled || !config.publicKey) return;
    const base64 = config.publicKey.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(config.publicKey.length / 4) * 4, '=');
    const binary = atob(base64);
    const key = Uint8Array.from(binary, char => char.charCodeAt(0));
    const subscription = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await fetch('/api/push/subscription', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(subscription.toJSON())
    });
  })());
});
