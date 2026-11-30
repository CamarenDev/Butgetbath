'use strict';

const STAGES = [
  ['lead', 'Contact & follow-up'],
  ['walkthrough', 'Walk-through'],
  ['estimate', 'Estimate & selections'],
  ['contract', 'Contract & disclosures'],
  ['deposit', 'Deposit & scheduling'],
  ['procurement', 'Materials & supplies'],
  ['work', 'Work & daily logs'],
  ['punch', 'Final walkthrough & punch list'],
  ['payment', 'Final payment'],
  ['closeout', 'Customer sign-off & review']
];

function createProjectLifecycle({ db, json, fail, readJson, currentUser, isAdmin, text, mailer = null, templates = null, notifyEmail = '', siteUrl = '', operations = null }) {
  const q = sql => db.prepare(sql);
  const now = () => new Date().toISOString();
  const mail = async message => { try { return await mailer?.(message); } catch (error) { console.error('Lifecycle email failed:', error.message); return null; } };

  function seed(jobId) {
    const job = q('SELECT * FROM jobs WHERE id = ?').get(jobId);
    if (!job) return;
    if (!q('SELECT 1 FROM project_milestones WHERE job_id = ? LIMIT 1').get(jobId)) {
      const estimate = q('SELECT id, status FROM estimates WHERE job_id = ? ORDER BY id LIMIT 1').get(jobId);
      const phase = STAGES.map(([code, title], index) => [code, title, index]);
      for (const [code, title, sort] of phase) {
        let status = 'pending';
        if (code === 'lead') status = 'complete';
        if (code === 'walkthrough') status = 'complete';
        if (code === 'estimate' && estimate) status = ['sent', 'accepted', 'declined'].includes(estimate.status) ? 'complete' : 'active';
        if (code === 'contract' && estimate?.status === 'accepted') status = 'active';
        q('INSERT OR IGNORE INTO project_milestones (job_id, code, title, status, sort) VALUES (?, ?, ?, ?, ?)').run(jobId, code, title, status, sort);
      }

    }
  }

  function seedPurchasing(jobId, items) {
    seed(jobId);
    if (q('SELECT 1 FROM material_orders WHERE job_id = ? LIMIT 1').get(jobId)) return;
    const insert = q('INSERT INTO material_orders (job_id, item, qty, unit, estimated_cents, status, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const item of items.filter(row => row.kind === 'material' && !row.optional)) {
      const qty = Math.ceil(item.qty * (1 + (item.waste_bp || 0) / 10000) * 100) / 100;
      insert.run(jobId, item.name, qty, item.unit, Math.round(qty * item.cost_cents), 'needed', 'Added from the signed estimate; confirm vendor, pack size and order date.', now(), now());
    }
  }

  function customerAccess(user, job) {
    if (!user || !job) return false;
    const customer = q('SELECT * FROM customers WHERE id = ?').get(job.customer_id);
    return Boolean(customer && (customer.user_id === user.id || customer.email.toLowerCase() === user.email.toLowerCase()));
  }

  function summary(jobId) {
    seed(jobId);
    const job = q('SELECT j.*, c.name AS customer_name, c.email AS customer_email, c.phone AS customer_phone FROM jobs j LEFT JOIN customers c ON c.id = j.customer_id WHERE j.id = ?').get(jobId);
    if (!job) return null;
    const estimateRows = q("SELECT id, number, title, status, signed_at, valid_until FROM estimates WHERE job_id = ? AND kind IN ('estimate', 'change_order') ORDER BY id").all(jobId);
    const estimates = estimateRows.map(e => ({ ...e, totalCents: (() => { const row = q("SELECT COALESCE(SUM(CASE WHEN (i.optional = 0 OR i.accepted = 1) THEN i.qty * (1 + i.waste_bp / 10000.0) * i.cost_cents * (1 + e.markup_bp / 10000.0) ELSE 0 END), 0) AS total FROM estimate_items i JOIN estimates e ON e.id = i.estimate_id WHERE e.id = ?").get(e.id); return Math.round(row.total); })() }));
    const paid = estimateRows.length ? q(`SELECT COALESCE(SUM(p.amount_cents), 0) AS n FROM estimate_payments p WHERE p.estimate_id IN (${estimateRows.map(() => '?').join(',')})`).get(...estimateRows.map(e => e.id)).n : 0;
    const costs = q('SELECT COALESCE(SUM(amount_cents), 0) AS n FROM expenses WHERE job_id = ?').get(jobId).n;
    const minutes = q("SELECT COALESCE(SUM(minutes), 0) AS n FROM time_entries WHERE job_id = ? AND status = 'approved'").get(jobId).n;
    const documents = estimateRows.length ? q(`SELECT d.id, d.title, d.status, d.signed_at FROM estimate_documents d WHERE d.estimate_id IN (${estimateRows.map(() => '?').join(',')}) ORDER BY d.id`).all(...estimateRows.map(e => e.id)) : [];
    const setStage = (code, status) => q("UPDATE project_milestones SET status = ?, completed_at = CASE WHEN ? = 'complete' THEN COALESCE(completed_at, ?) ELSE NULL END WHERE job_id = ? AND code = ? AND status != ?").run(status, status, now(), jobId, code, status);
    if (estimateRows.some(e => e.status === 'sent' || e.status === 'accepted')) setStage('estimate', 'complete');
    if (estimateRows.some(e => e.status === 'accepted')) setStage('contract', 'complete');
    if (paid > 0) setStage('deposit', 'complete');
    const milestones = q('SELECT * FROM project_milestones WHERE job_id = ? ORDER BY sort').all(jobId);
    const materials = q("SELECT * FROM material_orders WHERE job_id = ? ORDER BY CASE status WHEN 'blocked' THEN 0 WHEN 'needed' THEN 1 WHEN 'ordered' THEN 2 ELSE 3 END, id").all(jobId);
    const punch = q("SELECT p.*, u.name AS assigned_name FROM punch_items p LEFT JOIN employees e ON e.id = p.assigned_employee_id LEFT JOIN users u ON u.id = e.user_id WHERE p.job_id = ? ORDER BY p.status = 'resolved', p.id").all(jobId);
    const reports = q('SELECT r.*, u.name FROM job_reports r LEFT JOIN employees e ON e.id = r.employee_id LEFT JOIN users u ON u.id = e.user_id WHERE r.job_id = ? ORDER BY r.report_date DESC, r.id DESC LIMIT 20').all(jobId);
    const media = q("SELECT id, kind, phase, caption, created_at FROM job_media WHERE job_id = ? AND kind != 'signature' ORDER BY created_at DESC LIMIT 30").all(jobId).map(row => ({ ...row, url: `/api/job-media/${row.id}` }));
    const closeout = q('SELECT * FROM closeouts WHERE job_id = ?').get(jobId);
    if (materials.length && materials.every(m => m.status === 'delivered')) setStage('procurement', 'complete');
    else if (materials.some(m => ['ordered', 'blocked'].includes(m.status))) setStage('procurement', 'active');
    if (reports.length) setStage('work', job.status === 'completed' ? 'complete' : 'active');
    if (punch.length) setStage('punch', punch.every(p => p.status === 'resolved') ? 'complete' : 'active');
    if (paid > 0 && job.status === 'completed') setStage('payment', 'complete');
    if (closeout?.signed_at) setStage('closeout', 'complete');
    const reconciled = q('SELECT * FROM project_milestones WHERE job_id = ? ORDER BY sort').all(jobId);
    const percent = reconciled.filter(m => m.status === 'complete').length / reconciled.length * 100;
    const current = reconciled.find(m => m.status === 'active') || reconciled.find(m => m.status !== 'complete') || reconciled.at(-1);
    return {
      job: { id: job.id, title: job.title, status: job.status, description: job.description, address: job.address, scheduledAt: job.scheduled_at, completedAt: job.completed_at, customerName: job.customer_name, customerEmail: job.customer_email, customerPhone: job.customer_phone },
      percent: Math.round(percent), current: current && { code: current.code, title: current.title, status: current.status },
      milestones: reconciled.map(m => ({ id: m.id, code: m.code, title: m.title, status: m.status, ownerType: m.owner_type, dueOn: m.due_on, completedAt: m.completed_at, note: m.note })),
      estimates, documents, materials: materials.map(m => ({ id: m.id, vendor: m.vendor, item: m.item, qty: m.qty, unit: m.unit, estimatedCents: m.estimated_cents, actualCents: m.actual_cents, status: m.status, orderBy: m.order_by, orderedAt: m.ordered_at, deliveredAt: m.delivered_at, receivedBy: m.received_by, notes: m.notes })),
      punch: punch.map(p => ({ id: p.id, title: p.title, area: p.area, assignedName: p.assigned_name || '', status: p.status, dueOn: p.due_on, resolvedAt: p.resolved_at, note: p.note })),
      reports: reports.map(r => ({ date: r.report_date, status: r.status, percent: r.percent, summary: r.summary, remaining: r.remaining, problems: r.problems, materials: r.materials, by: r.name || '' })),
      media, financial: { paidCents: paid, expenseCents: costs, approvedMinutes: minutes }, closeout: closeout ? { signedAt: closeout.signed_at, customerName: closeout.customer_name, reviewRequestedAt: closeout.review_requested_at, reviewRating: closeout.review_rating, reviewNote: closeout.review_note, notes: closeout.notes } : null
    };
  }

  async function handle(req, res, pathname, method) {
    if (pathname === '/api/account/projects' && method === 'GET') {
      const user = currentUser(req);
      if (!user) return fail(res, 401, 'Please sign in.'), true;
      return json(res, 200, { projects: jobsForCustomer(user) }), true;
    }
    const m = pathname.match(/^\/api\/projects\/(\d+)(?:\/(milestones|materials|punch|closeout))?(?:\/(\d+))?$/);
    if (!m) return false;
    const user = currentUser(req);
    if (!user) return fail(res, 401, 'Please sign in.'), true;
    const job = q('SELECT * FROM jobs WHERE id = ?').get(Number(m[1]));
    if (!job) return fail(res, 404, 'Project not found.'), true;
    const admin = isAdmin(user);
    if (!admin && !customerAccess(user, job)) return fail(res, 403, 'Not allowed.'), true;
    const section = m[2], id = m[3] ? Number(m[3]) : null;
    if (!section && method === 'GET') return json(res, 200, { project: summary(job.id) }), true;
    if (method === 'GET') return json(res, 200, { project: summary(job.id) }), true;
    if (!admin && section !== 'closeout') return fail(res, 403, 'Only office staff can change project workflow records.'), true;
    const { body, error } = await readJson(req, 10000);
    if (error) return fail(res, 400, 'Check the form and try again.'), true;
    if (section === 'milestones' && id) {
      const milestone = q('SELECT * FROM project_milestones WHERE id = ? AND job_id = ?').get(id, job.id);
      if (!milestone) return fail(res, 404, 'Milestone not found.'), true;
      const status = ['pending', 'active', 'complete'].includes(body.status) ? body.status : milestone.status;
      q('UPDATE project_milestones SET status = ?, owner_type = ?, due_on = ?, note = ?, completed_at = ? WHERE id = ?').run(status, ['office', 'customer', 'crew'].includes(body.ownerType) ? body.ownerType : milestone.owner_type, text(body.dueOn || milestone.due_on, 10) || '', text(body.note || milestone.note, 1000) || '', status === 'complete' ? now() : null, milestone.id);
      operations?.activity('project_milestone_updated', { jobId: job.id, milestone: milestone.code, status });
    } else if (section === 'materials') {
      if (id) {
        const order = q('SELECT * FROM material_orders WHERE id = ? AND job_id = ?').get(id, job.id);
        if (!order) return fail(res, 404, 'Material order not found.'), true;
        const status = ['needed', 'ordered', 'delivered', 'blocked'].includes(body.status) ? body.status : order.status;
        q('UPDATE material_orders SET status = ?, ordered_at = ?, delivered_at = ?, received_by = ?, notes = ?, actual_cents = ?, updated_at = ? WHERE id = ?')
          .run(status, status === 'ordered' && !order.ordered_at ? now() : order.ordered_at, status === 'delivered' ? body.deliveredAt || now() : order.delivered_at, text(body.receivedBy || order.received_by, 120) || '', text(body.notes || order.notes, 1000) || '', Math.max(0, Math.round(Number(body.actual || order.actual_cents / 100) * 100)), now(), id);
        operations?.activity('material_order_updated', { jobId: job.id, orderId: id, status });
        return json(res, 200, { ok: true, project: summary(job.id) }), true;
      }
      const name = text(body.item, 200), vendor = text(body.vendor || '', 120), qty = Number(body.qty), estimated = Math.round(Number(body.estimated || 0) * 100), actual = Math.round(Number(body.actual || 0) * 100);
      if (!name || vendor === null || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(estimated) || !Number.isFinite(actual)) return fail(res, 400, 'Enter a material, vendor and valid quantity/cost.'), true;
      const status = ['needed', 'ordered', 'delivered', 'blocked'].includes(body.status) ? body.status : 'needed';
      q('INSERT INTO material_orders (job_id, vendor, item, qty, unit, estimated_cents, actual_cents, status, order_by, ordered_at, delivered_at, received_by, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(job.id, vendor, name, qty, text(body.unit || 'ea', 20) || 'ea', estimated, actual, status, text(body.orderBy || '', 10) || '', status === 'ordered' || status === 'delivered' ? body.orderedAt || now() : null, status === 'delivered' ? body.deliveredAt || now() : null, text(body.receivedBy || '', 120) || '', text(body.notes || '', 1000) || '', now(), now());
      operations?.activity('material_order_created', { jobId: job.id, item: name, status });
    } else if (section === 'punch') {
      if (id) {
        const item = q('SELECT * FROM punch_items WHERE id = ? AND job_id = ?').get(id, job.id);
        if (!item) return fail(res, 404, 'Punch item not found.'), true;
        const status = ['open', 'in_progress', 'resolved'].includes(body.status) ? body.status : item.status;
        q('UPDATE punch_items SET status = ?, resolved_by = ?, resolved_at = ?, assigned_employee_id = ?, note = ? WHERE id = ?')
          .run(status, status === 'resolved' ? user.name : item.resolved_by, status === 'resolved' ? now() : null, body.assignedEmployeeId ? Number(body.assignedEmployeeId) : item.assigned_employee_id, text(body.note || item.note, 1000) || '', id);
        operations?.activity('punch_item_updated', { jobId: job.id, punchId: id, status });
        return json(res, 200, { ok: true, project: summary(job.id) }), true;
      }
      const title = text(body.title, 200);
      if (!title) return fail(res, 400, 'Describe the punch-list item.'), true;
      q('INSERT INTO punch_items (job_id, title, area, assigned_employee_id, status, created_by, due_on, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(job.id, title, text(body.area || '', 120) || '', Number(body.assignedEmployeeId) || null, 'open', user.name, text(body.dueOn || '', 10) || '', text(body.note || '', 1000) || '', now());
    } else if (section === 'closeout') {
      if (!customerAccess(user, job) && !admin) return fail(res, 403, 'Not allowed.'), true;
      if (admin) {
        q('INSERT INTO closeouts (job_id, review_requested_at, review_rating, review_note, notes, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(job_id) DO UPDATE SET review_requested_at = excluded.review_requested_at, review_rating = excluded.review_rating, review_note = excluded.review_note, notes = excluded.notes')
          .run(job.id, body.requestReview ? now() : null, Number(body.reviewRating) || null, text(body.reviewNote || '', 2000) || '', text(body.notes || '', 2000) || '', now());
        const customer = q('SELECT email, name FROM customers WHERE id = ?').get(job.customer_id);
        if (body.requestReview && customer?.email) await mail({ to: customer.email, ...templates.reviewRequest({ name: customer.name, url: `${siteUrl}/gallery/#reviews`, job: job.title }) });
      } else {
        const name = text(body.name, 120);
        if (!name || name.toLowerCase() !== user.name.toLowerCase() || body.agree !== true) return fail(res, 400, 'Type your full name and confirm final acceptance.'), true;
        const openPunch = q("SELECT COUNT(*) AS n FROM punch_items WHERE job_id = ? AND status != 'resolved'").get(job.id).n;
        if (job.status !== 'completed' || openPunch) return fail(res, 409, openPunch ? 'Please wait until the office resolves the final walkthrough items.' : 'This project is still in progress. Final acceptance becomes available after the work is complete.'), true;
        q('INSERT INTO closeouts (job_id, customer_name, signed_at, signed_ip, signed_ua, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(job_id) DO UPDATE SET customer_name = excluded.customer_name, signed_at = excluded.signed_at, signed_ip = excluded.signed_ip, signed_ua = excluded.signed_ua')
          .run(job.id, name, now(), req.socket?.remoteAddress || '', String(req.headers['user-agent'] || '').slice(0, 500), now());
        q("UPDATE jobs SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ?").run(now(), now(), job.id);
        q("UPDATE project_milestones SET status = 'complete', completed_at = ? WHERE job_id = ? AND code IN ('work','punch','closeout')").run(now(), job.id);
        if (notifyEmail) await mail({ to: notifyEmail, ...templates.officeAlert({ subject: `Customer accepted job #${job.id}`, body: `${name} signed off the final walkthrough for "${job.title}". The job is now ready for closeout, final payment review and a review request.` }) });
        operations?.activity('project_customer_closeout', { jobId: job.id, customer: name });
      }
    } else return false;
    return json(res, 200, { ok: true, project: summary(job.id) }), true;
  }

  function jobsForCustomer(user) {
    const customer = q('SELECT * FROM customers WHERE (user_id = ? OR email = ? COLLATE NOCASE)').get(user.id, user.email);
    if (!customer) return [];
    return q('SELECT id FROM jobs WHERE customer_id = ? ORDER BY id DESC LIMIT 100').all(customer.id).map(row => summary(row.id)).filter(Boolean);
  }

  return { handle, summary, jobsForCustomer, seed, seedPurchasing };
}

module.exports = { createProjectLifecycle, STAGES };
