(() => {
  const path = location.pathname;
  if (!['/account/', '/account/admin/', '/admin/'].some(prefix => path === prefix || path.startsWith(prefix))) return;
  if (!window.isSecureContext) return;

  const supported = 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
  const icon = () => {
    const span = document.createElement('span');
    span.className = 'notification-bell';
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm7-6v-5a7 7 0 0 0-5.2-6.77V3a1.8 1.8 0 0 0-3.6 0v1.23A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2Z"/></svg>';
    return span;
  };
  const card = document.createElement('aside');
  card.className = 'push-card';
  if (document.querySelector('.mobile-cta')) card.classList.add('push-above-mobile');
  card.setAttribute('aria-label', 'Browser notifications');
  const body = document.createElement('div');
  body.className = 'push-card-body';
  const title = document.createElement('strong');
  title.className = 'push-card-title';
  title.textContent = 'Stay up to date';
  const copy = document.createElement('p');
  copy.className = 'push-card-copy';
  const action = document.createElement('button');
  action.className = 'btn btn-sm btn-brass';
  action.type = 'button';
  const close = document.createElement('button');
  close.className = 'push-card-close';
  close.type = 'button';
  close.setAttribute('aria-label', 'Dismiss notification prompt');
  close.textContent = '\u00d7';
  close.addEventListener('click', () => card.remove());
  card.append(icon(), body, close);
  body.append(title, copy, action);

  const json = async (url, options = {}) => {
    const response = await fetch(url, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not update notifications.');
    return data;
  };
  const base64UrlToBytes = value => {
    const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    const binary = atob(padded);
    return Uint8Array.from(binary, c => c.charCodeAt(0));
  };
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  async function init() {
    try {
      const config = await json('/api/push/config');
      if (!config.enabled || !config.authenticated || sessionStorage.getItem('bbs-push-dismissed')) return;
      if (!supported) {
        copy.textContent = ios
          ? 'On iPhone or iPad, add this site to your Home Screen, then turn notifications on from there.'
          : 'Browser notifications are not supported here. Your email and in-account updates will still arrive.';
        action.hidden = true;
      } else {
        const registration = await navigator.serviceWorker.register('/sw.js');
        if (ios && !standalone) {
          copy.textContent = 'iPhone and iPad need the site on your Home Screen before browser notifications can work.';
          action.textContent = 'Show me how';
          action.addEventListener('click', () => {
            copy.textContent = 'Tap Share, then “Add to Home Screen.” Open Budget Bath from its new app icon, sign in, and turn on updates.';
            action.textContent = 'Got it';
            action.addEventListener('click', () => card.remove(), { once: true });
          }, { once: true });
          document.body.append(card);
          return;
        }
        const current = await registration.pushManager.getSubscription();
        if (current && config.subscribed) {
          copy.textContent = 'Browser updates are on for new replies, project changes, and team alerts.';
          action.textContent = 'Turn off';
          action.className = 'btn btn-sm btn-outline-secondary';
          action.addEventListener('click', async () => {
            action.disabled = true;
            try {
              await json('/api/push/subscription', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: current.endpoint }) });
              await current.unsubscribe();
              copy.textContent = 'Browser notifications are off. You can turn them on again at any time.';
              action.textContent = 'Turn on updates';
              action.className = 'btn btn-sm btn-brass';
              action.addEventListener('click', () => location.reload(), { once: true });
            } catch (error) { copy.textContent = error.message; }
            action.disabled = false;
          }, { once: true });
        } else {
          copy.textContent = 'Get a polished alert on this device when a project, message, or request changes.';
          action.textContent = Notification.permission === 'denied' ? 'Check browser settings' : 'Turn on updates';
          action.addEventListener('click', async () => {
            if (Notification.permission === 'denied') { copy.textContent = 'Notifications are blocked. Open this site in your browser settings and allow notifications.'; return; }
            action.disabled = true;
            try {
              const permission = await Notification.requestPermission();
              if (permission !== 'granted') { copy.textContent = 'No problem. Email and in-account updates will continue.'; return; }
              const subscription = current || await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(config.publicKey) });
              await json('/api/push/subscription', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(subscription.toJSON()) });
              copy.textContent = 'Notifications are on. We will alert you when something important changes.';
              action.textContent = 'Enabled';
              action.className = 'btn btn-sm btn-outline-success';
            } catch (error) { copy.textContent = error.message || 'Could not enable notifications.'; }
            finally { action.disabled = false; }
          });
        }
      }
      document.body.append(card);
    } catch {
      // The portal remains fully usable through in-account and email updates.
    }
  }

  close.addEventListener('click', () => sessionStorage.setItem('bbs-push-dismissed', '1'));
  const start = () => setTimeout(init, 700);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
