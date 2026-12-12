(() => {
  const body = document.body;
  if (!body) return;
  const path = location.pathname;
  const isAdmin = path.startsWith('/admin/');
  const isCustomer = path.startsWith('/account/');
  const isEmployee = path.startsWith('/employee/');
  const metrics = new Map();
  if (window.navigator.doNotTrack !== '1' && !window.navigator.globalPrivacyControl && 'PerformanceObserver' in window) {
    let clsValue = 0;
    const capture = name => metric => {
      if (name === 'CLS' && metric.hadRecentInput) return;
      if (name === 'CLS') clsValue += Number(metric.value) || 0;
      const raw = name === 'CLS' ? clsValue : name === 'LCP' ? Number(metric.renderTime || metric.startTime) : Number(metric.duration);
      const current = metrics.get(name)?.value;
      const value = name === 'INP' ? Math.max(Math.round(raw), current || 0) : name === 'LCP' ? Math.max(Math.round(raw), current || 0) : Number(raw.toFixed(3));
      if (!Number.isFinite(value)) return;
      const rating = name === 'LCP' ? value <= 2500 ? 'good' : value <= 4000 ? 'needs-improvement' : 'poor' : name === 'INP' ? value <= 200 ? 'good' : value <= 500 ? 'needs-improvement' : 'poor' : value <= .1 ? 'good' : value <= .25 ? 'needs-improvement' : 'poor';
      metrics.set(name, { name, value, rating });
    };
    try {
      new PerformanceObserver(list => { for (const entry of list.getEntries()) capture('LCP')(entry); }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver(list => { for (const entry of list.getEntries()) capture('CLS')(entry); }).observe({ type: 'layout-shift', buffered: true });
      new PerformanceObserver(list => { for (const entry of list.getEntries()) if (entry.interactionId) capture('INP')(entry); }).observe({ type: 'event', buffered: true });
    } catch { /* unsupported performance entries */ }
    let sent = false;
    const sendMetrics = () => {
      if (sent || !metrics.size) return;
      sent = true;
      const device = innerWidth < 576 ? 'mobile' : innerWidth < 992 ? 'tablet' : 'desktop';
      const payload = JSON.stringify({ route: location.pathname, device, metrics: [...metrics.values()] });
      if (navigator.sendBeacon) navigator.sendBeacon('/api/client-metrics', new Blob([payload], { type: 'application/json' }));
      else fetch('/api/client-metrics', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, keepalive: true }).catch(() => {});
    };
    addEventListener('pagehide', sendMetrics, { once: true });
    addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') sendMetrics(); });
  }
  const publicDestinations = [
    ['Book a free estimate', '/book/', 'calendar'],
    ['Bathroom remodeling', '/services/bathroom-remodeling/', 'service'],
    ['Tile installation', '/services/tile-installation/', 'service'],
    ['Shower and tub remodeling', '/services/shower-and-tub-remodeling/', 'service'],
    ['Transformation gallery', '/gallery/', 'projects'],
    ['Bathroom remodel cost guide', '/bathroom-remodel-cost/', 'pricing'],
    ['Areas we serve', '/service-areas/', 'location'],
    ['How the process works', '/how-it-works/', 'process'],
    ['Homeowner help', '/homeowner-help/', 'guide'],
    ['Customer account', '/account/', 'account'],
    ['Contact the team', '/contact/', 'contact']
  ];
  const adminDestinations = [
    ['Dashboard', '#dashboard'], ['Customer requests', '/account/admin/'], ['Customers', '#customers'], ['Employees', '#employees'],
    ['Jobs', '#jobs'], ['Bookings', '#bookings'], ['Contacts', '#contacts'], ['Estimator', '/estimator/'], ['Accounting', '#accounting'],
    ['Reviews', '#reviews'], ['Projects', '#projects'], ['SEO files', '#seo'], ['Error log', '#errors'], ['Security log', '#security']
  ];
  const employeeDestinations = [['Clock in or out', '#clock'], ['Today’s jobs', '#jobs'], ['Hours', '#hours'], ['Pay', '#pay'], ['Contracts', '#contracts'], ['Requests', '#requests'], ['Knowledge base', '#kb'], ['Documents', '#documents']];
  const customerDestinations = [['My account', '/account/'], ['New project request', '/account/new/'], ['Book a visit', '/book/'], ['My requests', '/account/#requests'], ['Privacy and notification settings', '/account/'], ['Contact our team', '/contact/']];
  const destination = [...(isAdmin ? adminDestinations : isEmployee ? employeeDestinations : isCustomer ? customerDestinations : publicDestinations), ...publicDestinations];
  const seen = new Map(destination.map(([label, url]) => [url, { label, url, context: isAdmin ? 'Admin' : isEmployee ? 'Employee' : isCustomer ? 'Account' : 'Website' }]));
  const recentKey = 'bbs-recent-pages-v1';
  let recent = [];
  try { recent = JSON.parse(localStorage.getItem(recentKey) || '[]'); } catch { recent = []; }
  if (!path.startsWith('/api/') && !path.startsWith('/admin/')) {
    const label = document.querySelector('h1')?.textContent?.trim() || document.title.split('|')[0].trim() || 'Page';
    recent = [{ label, url: path + location.search, at: Date.now() }, ...recent.filter(item => item.url !== path + location.search)].slice(0, 8);
    try { localStorage.setItem(recentKey, JSON.stringify(recent)); } catch { /* private mode */ }
  }

  const dialog = document.createElement('dialog');
  dialog.className = 'command-dialog';
  dialog.setAttribute('aria-labelledby', 'command-title');
  const input = document.createElement('input');
  input.type = 'search';
  input.className = 'form-control form-control-lg';
  input.placeholder = isAdmin ? 'Search admin tools and pages…' : 'Search services, pages, or your next step…';
  input.autocomplete = 'off';
  input.setAttribute('aria-label', 'Search this website and portal');
  const list = document.createElement('div');
  list.className = 'command-results';
  const title = document.createElement('h2');
  title.id = 'command-title';
  title.textContent = 'Quick navigation';
  const close = document.createElement('button');
  close.className = 'command-close';
  close.type = 'button';
  close.setAttribute('aria-label', 'Close quick navigation');
  close.textContent = '×';
  close.addEventListener('click', () => dialog.close());
  const help = document.createElement('p');
  help.className = 'command-help';
  help.textContent = 'Type to search · Enter to open · Esc to close';
  dialog.append(title, close, input, list, help);
  body.append(dialog);

  const navigate = url => {
    dialog.close();
    if (url.startsWith('#')) {
      location.hash = url;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    } else location.assign(url);
  };
  let choices = [];
  let active = 0;
  const draw = () => {
    const term = input.value.trim().toLowerCase();
    const all = [...seen.values(), ...recent.map(item => ({ ...item, context: 'Recently viewed' }))];
    choices = all.filter((item, index, array) => array.findIndex(x => x.url === item.url) === index)
      .filter(item => !term || `${item.label} ${item.context} ${item.url}`.toLowerCase().includes(term))
      .slice(0, 12);
    active = Math.min(active, Math.max(0, choices.length - 1));
    list.replaceChildren(...(choices.length ? choices.map((item, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `command-result${index === active ? ' is-active' : ''}`;
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', String(index === active));
      const strong = document.createElement('strong');
      strong.textContent = item.label;
      const meta = document.createElement('small');
      meta.textContent = item.context || 'Website';
      button.append(strong, meta);
      button.addEventListener('click', () => navigate(item.url));
      return button;
    }) : [Object.assign(document.createElement('p'), { className: 'command-empty', textContent: 'No matches. Try “book”, “request”, “invoice”, or “jobs”.' })]));
  };
  const open = () => { if (dialog.open) return; active = 0; input.value = ''; draw(); dialog.showModal(); setTimeout(() => input.focus(), 0); };
  input.addEventListener('input', draw);
  dialog.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') { event.preventDefault(); active = (active + 1) % Math.max(1, choices.length); draw(); }
    if (event.key === 'ArrowUp') { event.preventDefault(); active = (active - 1 + Math.max(1, choices.length)) % Math.max(1, choices.length); draw(); }
    if (event.key === 'Enter' && choices[active]) { event.preventDefault(); navigate(choices[active].url); }
  });
  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); open(); }
    if (event.key === '/' && !/input|textarea|select/i.test(event.target.tagName || '') && !event.target.isContentEditable) { const search = document.querySelector('input[type=search]'); if (search && search !== input) { event.preventDefault(); search.focus(); } }
  });

  if (!document.body.classList.contains('admin-body')) {
    const launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.className = 'command-launcher';
    launcher.setAttribute('aria-label', 'Quick navigation. Keyboard shortcut Control or Command K');
    const key = document.createElement('kbd');
    key.textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
    launcher.append(document.createTextNode('Quick navigation '), key);
    launcher.addEventListener('click', open);
    body.append(launcher);
  }
  const mobileNav = document.querySelector('#nav .navbar-nav');
  if (mobileNav) {
    const li = document.createElement('li');
    li.className = 'nav-item d-xl-none';
    const navBtn = document.createElement('button');
    navBtn.type = 'button';
    navBtn.className = 'nav-link w-100 text-start border-0 bg-transparent';
    navBtn.textContent = 'Search & quick navigation';
    navBtn.addEventListener('click', open);
    li.append(navBtn);
    mobileNav.append(li);
  }

  if (isCustomer && path === '/account/') {
    const wait = setInterval(() => {
      const root = document.getElementById('account-root');
      if (!root || !root.querySelector('.request-list')) return;
      clearInterval(wait);
      const needsReply = root.querySelector('.request-card.is-unread');
      if (!needsReply) return;
      const card = document.createElement('a');
      card.href = needsReply.href;
      card.className = 'next-action-banner';
      card.innerHTML = '<strong>Your next step</strong><span>Our team needs your reply on a project request.</span><b aria-hidden="true">Open request →</b>';
      root.prepend(card);
    }, 150);
  }
})();
