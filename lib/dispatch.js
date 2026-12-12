'use strict';
// Job matching queue, atomic first-claim pickup, and fair round-robin auto-dispatch.
// When a job is queued:
// 1) Matching employees see it in Open Jobs and the first employee to tap Claim gets it atomically.
// 2) If unclaimed when queue_deadline_at passes (or on manual auto-dispatch), the job goes to the
//    eligible employee who has gone longest without a dispatch (last_dispatched_at ASC, active_jobs ASC),
//    so work distributes evenly across the crew.

const DEFAULT_WINDOW_MINUTES = 120;

const TRADE_KEYWORDS = [
  ['Tile setter', /\btile|grout|shower pan|waterproof|kerdi|mosaic|schluter|thinset|backer\b/i],
  ['Plumber', /\bplumb|shower valve|toilet|vanity|faucet|drain|tub|repipe|water heater|angle stop|flange|p-trap\b/i],
  ['Electrician', /\belectric|gfci|fan|light|recessed|wiring|breaker|circuit|switch|outlet|panel\b/i],
  ['Drywall', /\bdrywall|sheetrock|tape|mud|ceiling patch\b/i],
  ['Painter / finisher', /\bpaint|primer|caulk|trim|baseboard|wallpaper|wainscot\b/i],
  ['Remodeler / carpenter', /\bframing|subfloor|remodel|demo|demolition|cabinet|door|window|bench|niche|pocket\b/i],
  ['General handyman', /\bhandyman|repair|punch|grab bar|mount|shelf|mirror\b/i]
];

const TRADE_TASKS = {
  'Tile setter': ['tile-floor', 'tile-wall', 'waterproofing', 'grout-caulk'],
  'Tile helper': ['grout-caulk', 'demolition', 'tile-floor'],
  'Remodeler / carpenter': ['framing', 'demolition', 'vanity', 'trim', 'flooring'],
  Plumber: ['fixture-swap', 'rough-plumbing', 'vanity'],
  Electrician: ['electrical-devices', 'exhaust-ventilation'],
  'Painter / finisher': ['painting', 'trim'],
  Drywall: ['drywall'],
  'General handyman': ['handyman', 'fixture-swap', 'painting', 'drywall', 'trim']
};

function parseTrades(raw) {
  try {
    const arr = Array.isArray(raw) ? raw : JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr.filter(x => typeof x === 'string' && x.trim()) : [];
  } catch { return []; }
}

function inferTrades(title = '', description = '', items = []) {
  const hay = `${title}\n${description}\n${(items || []).map(i => `${i.section || ''} ${i.name || ''}`).join('\n')}`;
  const found = [];
  for (const [trade, re] of TRADE_KEYWORDS) if (re.test(hay)) found.push(trade);
  if (!found.length && (items || []).length) found.push('Remodeler / carpenter');
  return [...new Set(found)];
}

function parseExp(row) {
  try { return row?.body ? JSON.parse(row.body) : null; } catch { return null; }
}

function scoreEmployeeMatch(employee, requiredTrades, exp, passedTrades) {
  if (!requiredTrades.length) return { matched: true, score: 1, reasons: ['Open to all trades'] };
  const roleLower = String(employee.role_title || '').toLowerCase();
  const reasons = [];
  let score = 0;
  for (const trade of requiredTrades) {
    const baseWord = trade.toLowerCase().split(/[\s/]+/)[0];
    if (roleLower && (roleLower.includes(trade.toLowerCase()) || (baseWord.length > 3 && roleLower.includes(baseWord)))) {
      score += 3;
      reasons.push(`Role: ${employee.role_title}`);
    }
    const expTrade = exp?.trades?.find(t => t.name === trade);
    if (expTrade && expTrade.level > 0) {
      score += expTrade.level * 2;
      reasons.push(`${trade} (lvl ${expTrade.level})`);
    }
    for (const taskKey of (TRADE_TASKS[trade] || [])) {
      const lvl = exp?.tasks?.[taskKey] || 0;
      if (lvl > 0) {
        score += lvl;
        if (reasons.length < 4) reasons.push(taskKey);
      }
    }
    if (passedTrades.has(trade)) {
      score += 2;
      reasons.push(`Passed ${trade} test`);
    }
  }
  return { matched: score > 0, score, reasons: [...new Set(reasons)] };
}

function getWindowMinutes(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'dispatch.window_minutes'").get();
  const n = row ? Number(row.value) : DEFAULT_WINDOW_MINUTES;
  return Number.isFinite(n) && n >= 0 && n <= 10080 ? Math.round(n) : DEFAULT_WINDOW_MINUTES;
}

function setWindowMinutes(db, minutes) {
  const n = Number(minutes);
  if (!Number.isInteger(n) || n < 0 || n > 10080) throw new RangeError('Pickup window must be 0 to 10080 minutes.');
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('dispatch.window_minutes', ?)").run(String(n));
  return n;
}

// Returns active, signed-off employees ordered fairly (longest waiting since last dispatch first).
function dispatchRoster(db, requiredTrades = []) {
  const rows = db.prepare(`
    SELECT e.id, e.user_id, e.role_title, e.rate_cents, e.last_dispatched_at, e.dispatched_count,
           u.name, u.email, u.notify_email,
           ee.body AS exp_body,
           (SELECT COUNT(*) FROM job_assignments a JOIN jobs j ON j.id = a.job_id WHERE a.employee_id = e.id AND j.status IN ('open', 'in_progress')) AS active_jobs
    FROM employees e
    JOIN users u ON u.id = e.user_id
    LEFT JOIN employee_experience ee ON ee.employee_id = e.id
    WHERE e.status = 'active' AND e.onboarding = '' AND u.verified = 1
    ORDER BY COALESCE(NULLIF(e.last_dispatched_at, ''), '1970-01-01') ASC, active_jobs ASC, e.dispatched_count ASC, e.id ASC
  `).all();

  return rows.map(r => {
    const passed = new Set(db.prepare(`
      SELECT st.trade FROM skill_tests st
      JOIN applications ap ON ap.id = st.application_id
      WHERE ap.employee_id = ? AND st.passed = 1
    `).all(r.id).map(x => x.trade));
    const match = scoreEmployeeMatch(r, requiredTrades, parseExp({ body: r.exp_body }), passed);
    return {
      id: r.id,
      userId: r.user_id,
      name: r.name,
      email: r.email,
      notifyEmail: r.notify_email,
      roleTitle: r.role_title,
      activeJobs: r.active_jobs,
      lastDispatchedAt: r.last_dispatched_at || '',
      dispatchedCount: r.dispatched_count || 0,
      matched: match.matched,
      matchScore: match.score,
      matchReasons: match.reasons
    };
  });
}

// Picks the next eligible employee in rotation. Prefers trade-matched employees; falls back to next overall in rotation if zero match.
function pickNextCandidate(db, requiredTrades = []) {
  const roster = dispatchRoster(db, requiredTrades);
  if (!roster.length) return null;
  const matched = roster.filter(r => r.matched);
  // Roster is already sorted fairly by (last_dispatched_at ASC, active_jobs ASC, dispatched_count ASC, id ASC).
  return matched[0] || roster[0];
}

function queueJob(db, jobId, { requiredTrades, queueMode = 'queue', windowMinutes, now = new Date() } = {}) {
  const job = db.prepare('SELECT id, title, description, status FROM jobs WHERE id = ?').get(jobId);
  if (!job) return null;
  const trades = Array.isArray(requiredTrades) ? requiredTrades : inferTrades(job.title, job.description);
  const mins = windowMinutes !== undefined && windowMinutes !== null && windowMinutes !== '' ? Number(windowMinutes) : getWindowMinutes(db);
  const deadline = queueMode === 'queue' && Number.isFinite(mins) && mins >= 0
    ? new Date(now.getTime() + Math.round(mins) * 60000).toISOString()
    : '';
  db.prepare('UPDATE jobs SET required_trades = ?, queue_mode = ?, queue_deadline_at = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(trades), queueMode === 'manual' ? 'manual' : 'queue', deadline, now.toISOString(), jobId);
  return { requiredTrades: trades, queueMode: queueMode === 'manual' ? 'manual' : 'queue', queueDeadlineAt: deadline };
}

function recordDispatchAlert(db, emp, job, message, kind, mailFn, templates, siteUrl) {
  const nowIso = new Date().toISOString();
  const dedupe = `${kind}:${job.id}:${emp.id}:${nowIso.slice(0, 16)}`;
  db.prepare('INSERT OR IGNORE INTO employee_alerts (employee_id, job_id, kind, severity, message, dedupe_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(emp.id, job.id, kind, kind === 'queue_auto_assigned' ? 'warning' : 'info', message, dedupe, nowIso);
  if (mailFn && templates && emp.email && emp.notifyEmail !== 0) {
    mailFn({ to: emp.email, ...templates.staffNotice({ name: emp.name, subject: message.split('\n')[0].slice(0, 120), body: message, url: `${siteUrl}/employee/#jobs` }) }).catch(() => {});
  }
}

async function notifyMatchedQueue(db, jobId, { mail, templates, siteUrl, officeNotify } = {}) {
  const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
  if (!job || job.status !== 'open' || job.queue_mode !== 'queue') return [];
  const required = parseTrades(job.required_trades);
  const roster = dispatchRoster(db, required);
  const targets = roster.some(r => r.matched) ? roster.filter(r => r.matched) : roster;
  const deadlineLabel = job.queue_deadline_at ? ` Claim before auto-rotation or check the queue.` : '';
  const body = `New job in your queue: #${job.id} ${job.title}\nArea: ${job.area || 'Service area'}.${job.scheduled_at ? ` Scheduled: ${job.scheduled_at}.` : ''} First matching crew member to pick it up gets it.${deadlineLabel}`;
  for (const emp of targets) {
    recordDispatchAlert(db, emp, job, body, 'queue_new_job', mail, templates, siteUrl);
  }
  return targets;
}

// First-to-claim atomic assignment inside an IMMEDIATE transaction.
function claimJob(db, jobId, employeeId, claimerName) {
  const nowIso = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
    if (!job || job.status !== 'open') { db.exec('ROLLBACK'); return { error: 404, message: 'This job is no longer open.' }; }
    const count = db.prepare('SELECT COUNT(*) AS n FROM job_assignments WHERE job_id = ?').get(jobId).n;
    if (count > 0) { db.exec('ROLLBACK'); return { error: 409, message: 'Another crew member already picked up this job.' }; }
    db.prepare('INSERT INTO job_assignments (job_id, employee_id) VALUES (?, ?)').run(jobId, employeeId);
    db.prepare("UPDATE jobs SET assigned_via = 'claimed', queue_deadline_at = '', updated_at = ? WHERE id = ?").run(nowIso, jobId);
    db.prepare('UPDATE employees SET last_dispatched_at = ?, dispatched_count = dispatched_count + 1 WHERE id = ?').run(nowIso, employeeId);
    db.prepare('INSERT INTO job_updates (job_id, author, body, created_at) VALUES (?, ?, ?, ?)').run(jobId, claimerName || 'System', `Picked up job from open queue (${claimerName || 'crew'}).`, nowIso);
    db.exec('COMMIT');
    return { ok: true, job };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* noop */ }
    throw err;
  }
}

// Round-robin auto-assignment for unclaimed queued jobs (or immediate admin auto-dispatch).
function autoAssignJob(db, jobId, { via = 'auto_round_robin', reason = 'Auto-assigned in fair rotation order because nobody claimed it in time.', mail, templates, siteUrl, officeNotify } = {}) {
  const nowIso = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  let picked = null, job = null;
  try {
    job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
    if (!job || job.status !== 'open') { db.exec('ROLLBACK'); return { assigned: false, reason: 'not_open' }; }
    const count = db.prepare('SELECT COUNT(*) AS n FROM job_assignments WHERE job_id = ?').get(jobId).n;
    if (count > 0) { db.exec('ROLLBACK'); return { assigned: false, reason: 'already_assigned' }; }
    const required = parseTrades(job.required_trades);
    picked = pickNextCandidate(db, required);
    if (!picked) { db.exec('ROLLBACK'); return { assigned: false, reason: 'no_eligible_employees' }; }
    db.prepare('INSERT INTO job_assignments (job_id, employee_id) VALUES (?, ?)').run(jobId, picked.id);
    db.prepare("UPDATE jobs SET assigned_via = ?, queue_deadline_at = '', updated_at = ? WHERE id = ?").run(via, nowIso, jobId);
    db.prepare('UPDATE employees SET last_dispatched_at = ?, dispatched_count = dispatched_count + 1 WHERE id = ?').run(nowIso, picked.id);
    db.prepare('INSERT INTO job_updates (job_id, author, body, created_at) VALUES (?, ?, ?, ?)').run(jobId, 'Dispatch System', `Assigned to ${picked.name}. ${reason}`, nowIso);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* noop */ }
    throw err;
  }
  const msg = `Job assigned to you (fair rotation): #${job.id} ${job.title}\nArea: ${job.area || 'Service area'}. ${reason} Open Jobs to review details and pack your tools.`;
  recordDispatchAlert(db, picked, job, msg, 'queue_auto_assigned', mail, templates, siteUrl);
  if (officeNotify) officeNotify(`Job #${job.id} auto-assigned to ${picked.name}`, `"${job.title}" was assigned automatically in rotation to ${picked.name} (${picked.matchReasons.join(', ') || 'next in order'}).`);
  return { assigned: true, employee: picked };
}

function sweepQueue(db, hooks = {}) {
  const nowIso = (hooks.now ? new Date(hooks.now()) : new Date()).toISOString();
  const dueJobs = db.prepare(`
    SELECT j.id FROM jobs j
    WHERE j.status = 'open'
      AND j.queue_mode = 'queue'
      AND j.queue_deadline_at != ''
      AND j.queue_deadline_at <= ?
      AND NOT EXISTS (SELECT 1 FROM job_assignments a WHERE a.job_id = j.id)
    ORDER BY j.queue_deadline_at ASC, j.id ASC
  `).all(nowIso);
  let assignedCount = 0;
  const results = [];
  for (const row of dueJobs) {
    const res = autoAssignJob(db, row.id, hooks);
    if (res.assigned) assignedCount++;
    results.push({ jobId: row.id, ...res });
  }
  return { checked: dueJobs.length, assigned: assignedCount, results };
}

module.exports = {
  DEFAULT_WINDOW_MINUTES,
  parseTrades,
  inferTrades,
  getWindowMinutes,
  setWindowMinutes,
  dispatchRoster,
  pickNextCandidate,
  queueJob,
  notifyMatchedQueue,
  claimJob,
  autoAssignJob,
  sweepQueue
};
