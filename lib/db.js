const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function openDb(dataDir) {
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dataDir, 'app.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions(user_id);
    CREATE TABLE IF NOT EXISTS tokens (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS requests (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      project_type TEXT NOT NULL,
      location TEXT NOT NULL,
      timeline TEXT NOT NULL DEFAULT '',
      budget TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      created_at TEXT NOT NULL,
      submitted_at TEXT
    );
    CREATE TABLE IF NOT EXISTS photos (
      id TEXT PRIMARY KEY,
      request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL,
      file TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      original_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY,
      request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
      author_id INTEGER,
      author_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'message',
      internal INTEGER NOT NULL DEFAULT 0,
      body TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'web',
      email_id TEXT UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS messages_request ON messages (request_id, id);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      interest TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'new',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notification_jobs (
      id INTEGER PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      payload TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      sent_messages TEXT NOT NULL DEFAULT '[]',
      last_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      sent_at TEXT
    );
    CREATE INDEX IF NOT EXISTS notification_jobs_status ON notification_jobs(status, updated_at);
    CREATE TABLE IF NOT EXISTS visits (
      id INTEGER PRIMARY KEY,
      ts INTEGER NOT NULL,
      day TEXT NOT NULL,
      path TEXT NOT NULL,
      visitor TEXT NOT NULL,
      referrer TEXT NOT NULL DEFAULT '',
      device TEXT NOT NULL DEFAULT 'desktop'
    );
    CREATE INDEX IF NOT EXISTS visits_day ON visits (day);
    CREATE TABLE IF NOT EXISTS web_vitals (
      id INTEGER PRIMARY KEY,
      created_at TEXT NOT NULL,
      route TEXT NOT NULL,
      metric TEXT NOT NULL,
      value REAL NOT NULL,
      rating TEXT NOT NULL,
      device TEXT NOT NULL DEFAULT 'desktop'
    );
    CREATE INDEX IF NOT EXISTS web_vitals_created ON web_vitals(created_at);
    CREATE INDEX IF NOT EXISTS web_vitals_metric ON web_vitals(metric, created_at);
    CREATE TABLE IF NOT EXISTS media (
      slot TEXT PRIMARY KEY,
      file TEXT NOT NULL,
      mime TEXT NOT NULL,
      alt TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '',
      county TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      alt TEXT NOT NULL DEFAULT '',
      published INTEGER NOT NULL DEFAULT 1,
      sample INTEGER NOT NULL DEFAULT 0,
      sort INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      town TEXT NOT NULL DEFAULT '',
      rating INTEGER NOT NULL DEFAULT 5,
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'published',
      sample INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS forum_categories (
      id INTEGER PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      sort INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS forum_threads (
      id INTEGER PRIMARY KEY,
      category_id INTEGER NOT NULL REFERENCES forum_categories(id) ON DELETE CASCADE,
      user_id INTEGER,
      author TEXT NOT NULL,
      staff INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      locked INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'published',
      views INTEGER NOT NULL DEFAULT 0,
      seed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      last_post_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS forum_posts (
      id INTEGER PRIMARY KEY,
      thread_id INTEGER NOT NULL REFERENCES forum_threads(id) ON DELETE CASCADE,
      user_id INTEGER,
      author TEXT NOT NULL,
      staff INTEGER NOT NULL DEFAULT 0,
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'published',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS forum_posts_thread ON forum_posts (thread_id, id);
    CREATE TABLE IF NOT EXISTS appointments (
      id INTEGER PRIMARY KEY,
      uid TEXT NOT NULL UNIQUE,
      request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      starts_at TEXT NOT NULL,
      duration_min INTEGER NOT NULL,
      kind TEXT NOT NULL,
      location TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'scheduled',
      sequence INTEGER NOT NULL DEFAULT 0,
      google_event_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS appointments_request ON appointments (request_id);
    CREATE INDEX IF NOT EXISTS appointments_start ON appointments (starts_at);
    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY,
      uid TEXT NOT NULL UNIQUE,
      token_hash TEXT NOT NULL,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      email TEXT NOT NULL COLLATE NOCASE,
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      county TEXT NOT NULL DEFAULT '',
      interest TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      duration_min INTEGER NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      staff_notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'scheduled',
      sequence INTEGER NOT NULL DEFAULT 0,
      lang TEXT NOT NULL DEFAULT 'en',
      reminded_at TEXT,
      google_event_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS bookings_start ON bookings (starts_at);
    CREATE INDEX IF NOT EXISTS bookings_token ON bookings (token_hash);
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'lead',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS customers_email ON customers (email);
    CREATE TABLE IF NOT EXISTS customer_files (
      id TEXT PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      file TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      original_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS customer_files_customer ON customer_files (customer_id);
    CREATE TABLE IF NOT EXISTS customer_entries (
      id INTEGER PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS customer_entries_customer ON customer_entries (customer_id, id);
    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      role_title TEXT NOT NULL DEFAULT '',
      rate_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      hired_on TEXT NOT NULL DEFAULT '',
      emergency_name TEXT NOT NULL DEFAULT '',
      emergency_phone TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      area TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      scheduled_at TEXT NOT NULL DEFAULT '',
      completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS job_assignments (
      job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      PRIMARY KEY (job_id, employee_id)
    );
    CREATE TABLE IF NOT EXISTS job_updates (
      id INTEGER PRIMARY KEY,
      job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS project_milestones (
      id INTEGER PRIMARY KEY,
      job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      owner_type TEXT NOT NULL DEFAULT 'office',
      owner_id INTEGER,
      due_on TEXT NOT NULL DEFAULT '',
      completed_at TEXT,
      note TEXT NOT NULL DEFAULT '',
      sort INTEGER NOT NULL DEFAULT 0,
      UNIQUE(job_id, code)
    );
    CREATE INDEX IF NOT EXISTS project_milestones_job ON project_milestones(job_id, sort);
    CREATE TABLE IF NOT EXISTS material_orders (
      id INTEGER PRIMARY KEY,
      job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      vendor TEXT NOT NULL DEFAULT '',
      item TEXT NOT NULL,
      qty REAL NOT NULL DEFAULT 1,
      unit TEXT NOT NULL DEFAULT 'ea',
      estimated_cents INTEGER NOT NULL DEFAULT 0,
      actual_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'needed',
      order_by TEXT NOT NULL DEFAULT '',
      ordered_at TEXT,
      delivered_at TEXT,
      received_by TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS material_orders_job ON material_orders(job_id, status);
    CREATE TABLE IF NOT EXISTS punch_items (
      id INTEGER PRIMARY KEY,
      job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      area TEXT NOT NULL DEFAULT '',
      assigned_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_by TEXT NOT NULL DEFAULT '',
      resolved_by TEXT NOT NULL DEFAULT '',
      due_on TEXT NOT NULL DEFAULT '',
      resolved_at TEXT,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS punch_items_job ON punch_items(job_id, status);
    CREATE TABLE IF NOT EXISTS closeouts (
      job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      customer_name TEXT NOT NULL DEFAULT '',
      signed_at TEXT,
      signed_ip TEXT NOT NULL DEFAULT '',
      signed_ua TEXT NOT NULL DEFAULT '',
      review_requested_at TEXT,
      review_rating INTEGER,
      review_note TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS time_entries (
      id INTEGER PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
      work_date TEXT NOT NULL,
      minutes INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      rate_cents INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS time_entries_employee ON time_entries (employee_id, work_date);
    CREATE TABLE IF NOT EXISTS employee_devices (
      id TEXT NOT NULL,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      label TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      user_agent TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '{}',
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      PRIMARY KEY (employee_id, id)
    );
    CREATE TABLE IF NOT EXISTS shifts (
      id INTEGER PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
      device_id TEXT NOT NULL DEFAULT '',
      clock_in_at TEXT NOT NULL,
      clock_out_at TEXT,
      closed_by TEXT NOT NULL DEFAULT '',
      in_lat REAL, in_lng REAL, in_accuracy REAL,
      out_lat REAL, out_lng REAL, out_accuracy REAL,
      consent_version TEXT NOT NULL DEFAULT '',
      consent_at TEXT NOT NULL,
      consent_ip TEXT NOT NULL DEFAULT '',
      consent_ua TEXT NOT NULL DEFAULT '',
      last_ping_at TEXT,
      time_entry_id INTEGER REFERENCES time_entries(id) ON DELETE SET NULL,
      note TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS shifts_employee ON shifts (employee_id, clock_in_at);
    CREATE INDEX IF NOT EXISTS shifts_job ON shifts (job_id);
    CREATE TABLE IF NOT EXISTS location_points (
      id INTEGER PRIMARY KEY,
      shift_id INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      accuracy REAL,
      altitude REAL,
      altitude_accuracy REAL,
      speed REAL,
      heading REAL,
      battery REAL,
      source TEXT NOT NULL DEFAULT 'watch',
      recorded_at TEXT NOT NULL,
      received_at TEXT NOT NULL,
      UNIQUE (shift_id, recorded_at)
    );
    CREATE TABLE IF NOT EXISTS location_events (
      id INTEGER PRIMARY KEY,
      shift_id INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tracking_alerts (
      id INTEGER PRIMARY KEY,
      shift_id INTEGER REFERENCES shifts(id) ON DELETE CASCADE,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL,
      acknowledged_at TEXT
    );
    CREATE INDEX IF NOT EXISTS location_events_shift ON location_events (shift_id, id);
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      amount_cents INTEGER NOT NULL,
      paid_on TEXT NOT NULL,
      method TEXT NOT NULL DEFAULT '',
      memo TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS contracts (
      id INTEGER PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      signed_name TEXT NOT NULL DEFAULT '',
      signed_at TEXT,
      body_hash TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS employee_requests (
      id INTEGER PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
      type TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      response TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );
    CREATE TABLE IF NOT EXISTS employee_files (
      id TEXT PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT '',
      file TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      original_name TEXT NOT NULL,
      uploaded_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS estimate_catalog (
      id INTEGER PRIMARY KEY,
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'material',
      unit TEXT NOT NULL DEFAULT 'ea',
      cost_cents INTEGER NOT NULL DEFAULT 0,
      waste_bp INTEGER NOT NULL DEFAULT 0,
      tier TEXT NOT NULL DEFAULT '',
      code TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS estimate_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS estimates (
      id INTEGER PRIMARY KEY,
      number TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL DEFAULT 'estimate',
      parent_id INTEGER REFERENCES estimates(id) ON DELETE SET NULL,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT '',
      exclusions TEXT NOT NULL DEFAULT '',
      terms TEXT NOT NULL DEFAULT '',
      internal_notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft',
      display TEXT NOT NULL DEFAULT 'itemized',
      markup_bp INTEGER NOT NULL DEFAULT 0,
      tax_bp INTEGER NOT NULL DEFAULT 0,
      contingency_bp INTEGER NOT NULL DEFAULT 0,
      deposit_bp INTEGER NOT NULL DEFAULT 0,
      discount_cents INTEGER NOT NULL DEFAULT 0,
      valid_until TEXT NOT NULL DEFAULT '',
      signed_name TEXT NOT NULL DEFAULT '',
      signed_at TEXT,
      signed_total_cents INTEGER,
      signed_hash TEXT NOT NULL DEFAULT '',
      declined_reason TEXT NOT NULL DEFAULT '',
      sent_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS estimate_items (
      id INTEGER PRIMARY KEY,
      estimate_id INTEGER NOT NULL REFERENCES estimates(id) ON DELETE CASCADE,
      section TEXT NOT NULL DEFAULT 'General',
      kind TEXT NOT NULL DEFAULT 'material',
      name TEXT NOT NULL,
      qty REAL NOT NULL DEFAULT 1,
      unit TEXT NOT NULL DEFAULT 'ea',
      cost_cents INTEGER NOT NULL DEFAULT 0,
      waste_bp INTEGER NOT NULL DEFAULT 0,
      optional INTEGER NOT NULL DEFAULT 0,
      accepted INTEGER NOT NULL DEFAULT 1,
      sort INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS estimate_attachments (
      id TEXT PRIMARY KEY,
      estimate_id INTEGER NOT NULL REFERENCES estimates(id) ON DELETE CASCADE,
      uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      kind TEXT NOT NULL DEFAULT 'photo',
      file TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      original_name TEXT NOT NULL DEFAULT '',
      caption TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS estimate_attachments_estimate ON estimate_attachments(estimate_id, created_at);
    CREATE TABLE IF NOT EXISTS handyman_tasks (
      id INTEGER PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT 'ea',
      hrs REAL NOT NULL DEFAULT 1,
      mat_cents INTEGER NOT NULL DEFAULT 0,
      trade TEXT NOT NULL DEFAULT 'h',
      tags TEXT NOT NULL DEFAULT '[]',
      crew INTEGER NOT NULL DEFAULT 1,
      min_hrs REAL NOT NULL DEFAULT 0,
      permit_type TEXT NOT NULL DEFAULT '',
      permit_note TEXT NOT NULL DEFAULT '',
      lead_days INTEGER NOT NULL DEFAULT 0,
      sort INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS jurisdictions (
      id INTEGER PRIMARY KEY,
      city TEXT NOT NULL UNIQUE COLLATE NOCASE,
      dept TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '[]',
      verified INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS job_tools (
      id INTEGER PRIMARY KEY,
      job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      grp TEXT NOT NULL DEFAULT '',
      qty INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT 'own',
      note TEXT NOT NULL DEFAULT '',
      checked INTEGER NOT NULL DEFAULT 0,
      checked_by TEXT NOT NULL DEFAULT '',
      checked_at TEXT NOT NULL DEFAULT '',
      sort INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS job_tools_job ON job_tools(job_id);
    CREATE TABLE IF NOT EXISTS job_briefs (
      job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      body TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY,
      spent_on TEXT NOT NULL,
      vendor TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      deductible_pct INTEGER NOT NULL DEFAULT 100,
      job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
      payment_method TEXT NOT NULL DEFAULT 'card',
      memo TEXT NOT NULL DEFAULT '',
      miles REAL NOT NULL DEFAULT 0,
      receipt_file TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS expenses_date ON expenses(spent_on);
    CREATE TABLE IF NOT EXISTS business_docs (
      id INTEGER PRIMARY KEY,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      number TEXT NOT NULL DEFAULT '',
      authority TEXT NOT NULL DEFAULT '',
      issued_on TEXT NOT NULL DEFAULT '',
      expires_on TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      file TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS employee_notes (
      id INTEGER PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS employee_notes_emp ON employee_notes(employee_id);
    CREATE TABLE IF NOT EXISTS job_reports (
      id INTEGER PRIMARY KEY,
      job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      employee_id INTEGER NOT NULL,
      report_date TEXT NOT NULL,
      status TEXT NOT NULL,
      percent INTEGER NOT NULL DEFAULT 0,
      summary TEXT NOT NULL DEFAULT '',
      remaining TEXT NOT NULL DEFAULT '',
      problems TEXT NOT NULL DEFAULT '',
      materials TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (job_id, employee_id, report_date)
    );
    CREATE TABLE IF NOT EXISTS job_media (
      id TEXT PRIMARY KEY,
      job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      employee_id INTEGER NOT NULL,
      file TEXT NOT NULL,
      mime TEXT NOT NULL,
      type TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'progress',
      phase TEXT NOT NULL DEFAULT 'other',
      caption TEXT NOT NULL DEFAULT '',
      original_name TEXT NOT NULL DEFAULT '',
      size INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS job_media_job ON job_media(job_id);
    CREATE TABLE IF NOT EXISTS job_liabilities (
      id INTEGER PRIMARY KEY,
      job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      employee_id INTEGER NOT NULL,
      type TEXT NOT NULL,
      description TEXT NOT NULL,
      homeowner_name TEXT NOT NULL,
      consented INTEGER NOT NULL DEFAULT 0,
      consent_text TEXT NOT NULL DEFAULT '',
      signature_id TEXT NOT NULL DEFAULT '',
      video_id TEXT NOT NULL DEFAULT '',
      photo_ids TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      reviewed_by TEXT NOT NULL DEFAULT '',
      reviewed_at TEXT NOT NULL DEFAULT '',
      review_note TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS job_liabilities_job ON job_liabilities(job_id);
    CREATE TABLE IF NOT EXISTS estimate_outcomes (
      id INTEGER PRIMARY KEY,
      estimate_id INTEGER NOT NULL UNIQUE REFERENCES estimates(id) ON DELETE CASCADE,
      base_cost_cents INTEGER NOT NULL,
      predicted_cost_cents INTEGER NOT NULL DEFAULT 0,
      actual_cost_cents INTEGER NOT NULL,
      actual_hours REAL NOT NULL DEFAULT 0,
      base_by_section TEXT NOT NULL DEFAULT '{}',
      actual_by_section TEXT NOT NULL DEFAULT '{}',
      features TEXT NOT NULL DEFAULT '{}',
      notes TEXT NOT NULL DEFAULT '',
      recorded_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS zoho_links (
      kind TEXT NOT NULL,
      local_id TEXT NOT NULL,
      zoho_id TEXT NOT NULL,
      hash TEXT NOT NULL DEFAULT '',
      synced_at TEXT NOT NULL,
      PRIMARY KEY (kind, local_id)
    );
    CREATE TABLE IF NOT EXISTS zoho_log (
      id INTEGER PRIMARY KEY,
      at TEXT NOT NULL,
      kind TEXT NOT NULL,
      local_id TEXT NOT NULL DEFAULT '',
      ok INTEGER NOT NULL DEFAULT 1,
      message TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS estimate_payments (
      id INTEGER PRIMARY KEY,
      estimate_id INTEGER NOT NULL REFERENCES estimates(id) ON DELETE CASCADE,
      amount_cents INTEGER NOT NULL,
      method TEXT NOT NULL DEFAULT '',
      memo TEXT NOT NULL DEFAULT '',
      paid_on TEXT NOT NULL,
      provider_ref TEXT UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS estimate_documents (
      id INTEGER PRIMARY KEY,
      estimate_id INTEGER NOT NULL REFERENCES estimates(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      body_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      signed_name TEXT NOT NULL DEFAULT '',
      signed_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kb_articles (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'General',
      summary TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      published INTEGER NOT NULL DEFAULT 1,
      sort INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS applications (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL COLLATE NOCASE,
      phone TEXT NOT NULL,
      city TEXT NOT NULL DEFAULT '',
      data TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'new',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS skill_tests (
      id INTEGER PRIMARY KEY,
      application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
      trade TEXT NOT NULL,
      lang TEXT NOT NULL DEFAULT 'en',
      seed INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      submitted_at TEXT,
      answers TEXT NOT NULL DEFAULT '{}',
      score INTEGER,
      total INTEGER NOT NULL DEFAULT 15,
      passed INTEGER NOT NULL DEFAULT 0,
      late INTEGER NOT NULL DEFAULT 0,
      UNIQUE (application_id, trade)
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS supply_stores (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      city TEXT NOT NULL DEFAULT '',
      lat REAL NOT NULL,
      lon REAL NOT NULL
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS permit_records (
      id INTEGER PRIMARY KEY,
      estimate_id INTEGER NOT NULL REFERENCES estimates(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'needed',
      number TEXT NOT NULL DEFAULT '',
      fee_cents INTEGER NOT NULL DEFAULT 0,
      applied_on TEXT NOT NULL DEFAULT '',
      issued_on TEXT NOT NULL DEFAULT '',
      expires_on TEXT NOT NULL DEFAULT '',
      customer_note TEXT NOT NULL DEFAULT '',
      internal_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS permit_records_estimate ON permit_records (estimate_id);
    CREATE TABLE IF NOT EXISTS permit_inspections (
      id INTEGER PRIMARY KEY,
      permit_id INTEGER NOT NULL REFERENCES permit_records(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      scheduled_on TEXT NOT NULL DEFAULT '',
      result TEXT NOT NULL DEFAULT 'pending',
      note TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS permit_inspections_permit ON permit_inspections (permit_id);
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS tool_photos (
      key TEXT PRIMARY KEY,
      file TEXT NOT NULL,
      mime TEXT NOT NULL,
      credit TEXT NOT NULL DEFAULT '',
      source_url TEXT NOT NULL DEFAULT '',
      uploaded_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS onboarding (
      employee_id INTEGER PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
      address TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT '', zip TEXT NOT NULL DEFAULT '',
      emergency_relation TEXT NOT NULL DEFAULT '',
      filing_status TEXT NOT NULL DEFAULT '', multiple_jobs INTEGER NOT NULL DEFAULT 0, credits_cents INTEGER NOT NULL DEFAULT 0,
      other_income_cents INTEGER NOT NULL DEFAULT 0, deductions_cents INTEGER NOT NULL DEFAULT 0, extra_withholding_cents INTEGER NOT NULL DEFAULT 0,
      i9_status TEXT NOT NULL DEFAULT '', i9_docs TEXT NOT NULL DEFAULT '', i9_verified_at TEXT NOT NULL DEFAULT '', i9_verified_by TEXT NOT NULL DEFAULT '',
      deposit_bank TEXT NOT NULL DEFAULT '', deposit_type TEXT NOT NULL DEFAULT '', deposit_last4 TEXT NOT NULL DEFAULT '',
      personal_at TEXT NOT NULL DEFAULT '', tax_at TEXT NOT NULL DEFAULT '', contract_at TEXT NOT NULL DEFAULT '', experience_at TEXT NOT NULL DEFAULT '',
      training_days INTEGER NOT NULL DEFAULT 3, training_started_at TEXT NOT NULL DEFAULT '', training_done_at TEXT NOT NULL DEFAULT '',
      signoff_by TEXT NOT NULL DEFAULT '', signoff_at TEXT NOT NULL DEFAULT '', signoff_note TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS onboarding_signatures (
      id INTEGER PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, name TEXT NOT NULL, doc_hash TEXT NOT NULL, doc_text TEXT NOT NULL,
      ip TEXT NOT NULL DEFAULT '', user_agent TEXT NOT NULL DEFAULT '', signed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS onboarding_signatures_employee ON onboarding_signatures(employee_id);
    CREATE TABLE IF NOT EXISTS employee_experience (
      employee_id INTEGER PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
      body TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS training_progress (
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      module TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, last_percent INTEGER NOT NULL DEFAULT 0, best_percent INTEGER NOT NULL DEFAULT 0,
      passed_at TEXT NOT NULL DEFAULT '', last_at TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (employee_id, module)
    );
  `);
  const addColumn = (table, column, definition) => {
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  addColumn('jurisdictions', 'county', "TEXT NOT NULL DEFAULT ''");
  addColumn('jurisdictions', 'review_min', 'INTEGER');
  addColumn('jurisdictions', 'review_max', 'INTEGER');
  addColumn('visits', 'browser', "TEXT NOT NULL DEFAULT ''");
  addColumn('visits', 'os', "TEXT NOT NULL DEFAULT ''");
  addColumn('customers', 'marketing_optout', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('customers', 'source', "TEXT NOT NULL DEFAULT ''");
  addColumn('customers', 'marketing_optin_at', "TEXT NOT NULL DEFAULT ''");
  addColumn('contacts', 'idempotency_key', 'TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS contacts_idempotency_key ON contacts(idempotency_key) WHERE idempotency_key IS NOT NULL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS holiday_campaigns (
      id INTEGER PRIMARY KEY,
      key TEXT NOT NULL,
      year INTEGER NOT NULL,
      name TEXT NOT NULL,
      holiday_on TEXT NOT NULL,
      send_on TEXT NOT NULL,
      valid_through TEXT NOT NULL DEFAULT '',
      code TEXT NOT NULL DEFAULT '',
      pct INTEGER NOT NULL DEFAULT 0,
      subject TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'sending',
      trigger TEXT NOT NULL DEFAULT 'auto',
      recipients INTEGER NOT NULL DEFAULT 0,
      sent INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      finished_at TEXT,
      UNIQUE (key, year)
    );
    CREATE TABLE IF NOT EXISTS holiday_sends (
      campaign_id INTEGER NOT NULL REFERENCES holiday_campaigns(id) ON DELETE CASCADE,
      email TEXT NOT NULL COLLATE NOCASE,
      status TEXT NOT NULL,
      sent_at TEXT NOT NULL,
      PRIMARY KEY (campaign_id, email)
    );
  `);
  addColumn('estimates', 'wizard', "TEXT NOT NULL DEFAULT ''");
  addColumn('estimates', 'prediction', "TEXT NOT NULL DEFAULT ''");
  addColumn('users', 'notify_email', 'INTEGER NOT NULL DEFAULT 1');
  addColumn('users', 'must_change_password', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('users', 'lang', "TEXT NOT NULL DEFAULT 'en'");
  addColumn('requests', 'last_message_at', 'TEXT');
  addColumn('requests', 'last_author_role', "TEXT NOT NULL DEFAULT ''");
  addColumn('requests', 'customer_read_at', 'TEXT');
  addColumn('requests', 'staff_read_at', 'TEXT');
  addColumn('photos', 'message_id', 'INTEGER');
  addColumn('photos', 'caption', "TEXT NOT NULL DEFAULT ''");
  addColumn('photos', 'kind', "TEXT NOT NULL DEFAULT 'image'");
  addColumn('requests', 'priority', "TEXT NOT NULL DEFAULT 'normal'");
  for (const [table, cols] of [['estimates', ['signed_ip', 'signed_ua', 'signed_consent', 'sent_by']], ['estimate_documents', ['signed_ip', 'signed_ua', 'signed_consent', 'issued_by']]]) for (const c of cols) addColumn(table, c, "TEXT NOT NULL DEFAULT ''");
  addColumn('applications', 'rating', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('applications', 'interview_at', "TEXT NOT NULL DEFAULT ''");
  addColumn('applications', 'employee_id', 'INTEGER');
  addColumn('employees', 'can_estimate', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('employees', 'worker_type', "TEXT NOT NULL DEFAULT 'employee'");
  addColumn('employees', 'tax_id_last4', "TEXT NOT NULL DEFAULT ''");
  for (const c of ['w4_on', 'w9_on', 'i9_on']) addColumn('employees', c, "TEXT NOT NULL DEFAULT ''");
  // '' = fully onboarded (also every employee hired before onboarding existed); otherwise the current onboarding stage.
  addColumn('employees', 'onboarding', "TEXT NOT NULL DEFAULT ''");
  addColumn('customer_files', 'shared', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('customer_entries', 'shared', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('jobs', 'site_lat', 'REAL');
  addColumn('jobs', 'site_lng', 'REAL');
  addColumn('jobs', 'site_radius_m', 'INTEGER NOT NULL DEFAULT 150');
  addColumn('shifts', 'last_fix_at', 'TEXT');
  addColumn('shifts', 'offsite_since', 'TEXT');
  addColumn('shifts', 'offsite_minutes', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('shifts', 'paid_minutes', 'INTEGER');
  addColumn('shifts', 'lunch_minutes', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('applications', 'test_token_hash', "TEXT NOT NULL DEFAULT ''");
  db.exec(`CREATE TABLE IF NOT EXISTS shift_breaks (
    id INTEGER PRIMARY KEY, shift_id INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT 'lunch',
    start_at TEXT NOT NULL, end_at TEXT, ended_by TEXT NOT NULL DEFAULT ''
  ); CREATE INDEX IF NOT EXISTS shift_breaks_shift ON shift_breaks (shift_id);`);
  addColumn('requests', 'category', "TEXT NOT NULL DEFAULT ''");
  // due_at: ISO time the crew must finish the job by. employee_alerts: in-app and email warnings, one per (employee, dedupe_key).
  addColumn('kb_articles', 'views', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('jobs', 'due_at', "TEXT NOT NULL DEFAULT ''");
  addColumn('jobs', 'required_trades', "TEXT NOT NULL DEFAULT '[]'");
  addColumn('jobs', 'queue_mode', "TEXT NOT NULL DEFAULT 'queue'");
  addColumn('jobs', 'queue_deadline_at', "TEXT NOT NULL DEFAULT ''");
  addColumn('jobs', 'assigned_via', "TEXT NOT NULL DEFAULT ''");
  addColumn('employees', 'last_dispatched_at', "TEXT NOT NULL DEFAULT ''");
  addColumn('employees', 'dispatched_count', 'INTEGER NOT NULL DEFAULT 0');
  db.exec('BEGIN IMMEDIATE');
  try {
    const duplicates = db.prepare("SELECT LOWER(TRIM(email)) AS email, MIN(id) AS keep_id, COUNT(*) AS n FROM customers WHERE TRIM(email) != '' GROUP BY LOWER(TRIM(email)) HAVING COUNT(*) > 1").all();
    for (const group of duplicates) {
      const rows = db.prepare('SELECT * FROM customers WHERE LOWER(TRIM(email)) = ? ORDER BY id').all(group.email);
      const keep = rows[0], others = rows.slice(1);
      const merge = {
        user_id: rows.find(row => row.user_id)?.user_id || keep.user_id,
        phone: rows.find(row => row.phone)?.phone || '',
        address: rows.find(row => row.address)?.address || '',
        status: rows.some(row => ['active', 'completed'].includes(row.status)) ? (rows.some(row => row.status === 'active') ? 'active' : 'completed') : keep.status,
        notes: rows.map(row => row.notes).filter(Boolean).filter((value, index, values) => values.indexOf(value) === index).join('\n\n')
      };
      db.prepare('UPDATE customers SET user_id = ?, phone = ?, address = ?, status = ?, notes = ?, updated_at = ? WHERE id = ?').run(merge.user_id, merge.phone, merge.address, merge.status, merge.notes, new Date().toISOString(), keep.id);
      for (const duplicate of others) {
        for (const table of ['bookings', 'customer_files', 'customer_entries', 'jobs', 'estimates']) db.prepare(`UPDATE ${table} SET customer_id = ? WHERE customer_id = ?`).run(keep.id, duplicate.id);
        db.prepare('DELETE FROM customers WHERE id = ?').run(duplicate.id);
      }
    }
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS customers_email_unique ON customers(LOWER(TRIM(email))) WHERE TRIM(email) != ''");
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction did not start */ }
    throw error;
  }
  db.exec(`CREATE TABLE IF NOT EXISTS employee_alerts (
    id INTEGER PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    job_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE, kind TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'info',
    message TEXT NOT NULL, dedupe_key TEXT NOT NULL, created_at TEXT NOT NULL, read_at TEXT,
    UNIQUE (employee_id, dedupe_key)
  ); CREATE INDEX IF NOT EXISTS employee_alerts_employee ON employee_alerts (employee_id, id);

  CREATE TABLE IF NOT EXISTS referrals (
    id INTEGER PRIMARY KEY,
    referrer_customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
    referrer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    code TEXT NOT NULL UNIQUE,
    clicks INTEGER NOT NULL DEFAULT 0,
    leads_count INTEGER NOT NULL DEFAULT 0,
    converted_count INTEGER NOT NULL DEFAULT 0,
    reward_cents INTEGER NOT NULL DEFAULT 0,
    paid_cents INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS referrals_customer ON referrals(referrer_customer_id);
  CREATE INDEX IF NOT EXISTS referrals_user ON referrals(referrer_user_id);

  CREATE TABLE IF NOT EXISTS referral_attributions (
    id INTEGER PRIMARY KEY,
    referral_id INTEGER NOT NULL REFERENCES referrals(id) ON DELETE CASCADE,
    referred_name TEXT NOT NULL DEFAULT '',
    referred_email TEXT NOT NULL DEFAULT '',
    referred_phone TEXT NOT NULL DEFAULT '',
    referred_customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
    contact_id INTEGER,
    estimate_id INTEGER,
    status TEXT NOT NULL DEFAULT 'referred',
    reward_cents INTEGER NOT NULL DEFAULT 15000,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    converted_at TEXT,
    rewarded_at TEXT
  );
  CREATE INDEX IF NOT EXISTS referral_attr_ref ON referral_attributions(referral_id, id);
  CREATE INDEX IF NOT EXISTS referral_attr_cust ON referral_attributions(referred_customer_id);

  CREATE TABLE IF NOT EXISTS retention_campaigns (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    segment TEXT NOT NULL DEFAULT 'all',
    subject TEXT NOT NULL,
    headline TEXT NOT NULL,
    body TEXT NOT NULL,
    cta_label TEXT NOT NULL DEFAULT 'Book Free Estimate',
    cta_url TEXT NOT NULL DEFAULT '/book/',
    promo_code TEXT NOT NULL DEFAULT '',
    promo_pct INTEGER NOT NULL DEFAULT 0,
    include_referral INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'draft',
    recipients INTEGER NOT NULL DEFAULT 0,
    sent INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0,
    clicks INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    finished_at TEXT
  );

  CREATE TABLE IF NOT EXISTS retention_sends (
    id INTEGER PRIMARY KEY,
    campaign_id INTEGER NOT NULL REFERENCES retention_campaigns(id) ON DELETE CASCADE,
    customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
    email TEXT NOT NULL COLLATE NOCASE,
    track_token TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'sent',
    opened_at TEXT,
    clicked_at TEXT,
    clicks INTEGER NOT NULL DEFAULT 0,
    sent_at TEXT NOT NULL,
    UNIQUE (campaign_id, email)
  );
  CREATE INDEX IF NOT EXISTS retention_sends_camp ON retention_sends(campaign_id);

  CREATE TABLE IF NOT EXISTS retention_automations (
    id INTEGER PRIMARY KEY,
    customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    trigger_key TEXT NOT NULL,
    reference_id INTEGER NOT NULL DEFAULT 0,
    sent_at TEXT NOT NULL,
    UNIQUE (customer_id, trigger_key, reference_id)
  );

  CREATE TABLE IF NOT EXISTS social_shares (
    id INTEGER PRIMARY KEY,
    referral_id INTEGER REFERENCES referrals(id) ON DELETE CASCADE,
    customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
    job_id INTEGER,
    platform TEXT NOT NULL DEFAULT 'copy',
    headline TEXT NOT NULL DEFAULT '',
    caption TEXT NOT NULL DEFAULT '',
    photo_id TEXT NOT NULL DEFAULT '',
    before_photo_id TEXT NOT NULL DEFAULT '',
    public_optin INTEGER NOT NULL DEFAULT 1,
    views INTEGER NOT NULL DEFAULT 0,
    clicks INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS social_shares_ref ON social_shares(referral_id, id);`);
  return db;
}

module.exports = { openDb };
