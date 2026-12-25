import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import multer from 'multer';
import XLSX from 'xlsx';
import { db, initSchema, generateApiKey, transaction } from './db.js';
import {
  hashPassword, verifyPassword, signToken, requireAuth, requireRole,
  setAuthCookie, clearAuthCookie
} from './auth.js';
import { addSseClient, emitEvent } from './events.js';
import {
  addDays, computeDailyForEmployee, daysInMonth, generatePayrollForMonth,
  monthKeyOf, pad2, recomputeRangeForCompany, todayISO
} from './attendanceEngine.js';
import { seedIfEmpty } from './seed.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
initSchema();
seedIfEmpty();

const app = express();
const PORT = Number(process.env.PORT || 3000);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

app.use(express.json({ limit: '5mb' }));
app.use(express.text({ type: 'text/plain', limit: '2mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// Helper to push notification & broadcast SSE
function pushNotification(companyId, title, message, level = 'info') {
  const info = db.prepare(`
    INSERT INTO notifications (company_id, title, message, level) VALUES (?,?,?,?)
  `).run(companyId, title, message, level);
  const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(info.lastInsertRowid);
  emitEvent(companyId, 'notification', row);
  return row;
}

function nowTimestamp() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function recordPunch({ companyId, deviceId, employee, punchTime, punchType = 'auto', verifyMode = 'face', source = 'device', rawPayload = '' }) {
  // Duplicate punch debounce within 2 minutes
  const recent = db.prepare(`
    SELECT id FROM attendance_logs
    WHERE company_id = ? AND employee_id = ?
      AND abs((julianday(?) - julianday(punch_time)) * 86400) < 120
    LIMIT 1
  `).get(companyId, employee.id, punchTime);
  if (recent) return { duplicate: true };

  // Infer punch_type if auto
  let resolvedType = punchType;
  const dateStr = punchTime.slice(0, 10);
  if (resolvedType === 'auto') {
    const countToday = db.prepare(`
      SELECT COUNT(*) AS c FROM attendance_logs
      WHERE company_id = ? AND employee_id = ? AND substr(punch_time, 1, 10) = ?
    `).get(companyId, employee.id, dateStr).c;
    resolvedType = countToday % 2 === 0 ? 'check_in' : 'check_out';
  }

  const info = db.prepare(`
    INSERT INTO attendance_logs (company_id, device_id, employee_id, device_user_id, punch_time, punch_type, verify_mode, source, raw_payload)
    VALUES (?,?,?,?,?,?,?,?,?)
  `).run(companyId, deviceId || null, employee.id, employee.device_user_id, punchTime, resolvedType, verifyMode, source, rawPayload);

  if (deviceId) {
    db.prepare(`UPDATE devices SET status = 'online', last_sync_at = datetime('now') WHERE id = ?`).run(deviceId);
  }

  const daily = computeDailyForEmployee(companyId, employee, dateStr, { preserveManual: true });
  const enriched = db.prepare(`
    SELECT l.*, e.full_name, e.code AS emp_code, b.name AS branch_name, d.name AS device_name, dp.name AS dept_name
    FROM attendance_logs l
    JOIN employees e ON e.id = l.employee_id
    LEFT JOIN branches b ON b.id = e.branch_id
    LEFT JOIN departments dp ON dp.id = e.department_id
    LEFT JOIN devices d ON d.id = l.device_id
    WHERE l.id = ?
  `).get(info.lastInsertRowid);

  emitEvent(companyId, 'punch', { log: enriched, daily });
  return { duplicate: false, log: enriched, daily };
}

// ════════════════════════════════════════════════════════════════
// 1. PUBLIC BIOMETRIC HARDWARE WEBHOOKS (TIMY / ZKTeco ADMS Ready)
// ════════════════════════════════════════════════════════════════
// ZKTeco ADMS / iClock push endpoint: POST /iclock/cdata?SN=XXX&table=ATTLOG
app.get('/iclock/cdata', (req, res) => {
  const sn = String(req.query.SN || '');
  const device = db.prepare('SELECT id, company_id FROM devices WHERE serial_number = ?').get(sn);
  if (!device) return res.status(404).send('ERROR: Unknown SN');
  db.prepare(`UPDATE devices SET status = 'online', last_sync_at = datetime('now') WHERE id = ?`).run(device.id);
  res.type('text/plain').send(`GET OPTION FROM: ${sn}\nStamp=9999\nOpStamp=9999\nErrorDelay=60\nDelay=30\nTransTimes=00:00;14:05\nTransInterval=1\nRealtime=1\nEncrypt=0\n`);
});

app.post('/iclock/cdata', (req, res) => {
  const sn = String(req.query.SN || '');
  const device = db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(sn);
  if (!device) return res.status(404).send('ERROR: Unknown SN');

  const body = typeof req.body === 'string' ? req.body : '';
  const lines = body.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let accepted = 0;

  for (const line of lines) {
    // Format: PIN \t YYYY-MM-DD HH:MM:SS \t Status \t VerifyMode
    const cols = line.split(/\t|,/);
    if (cols.length < 2) continue;
    const pin = String(cols[0]).trim();
    const ts = String(cols[1]).trim();
    const statusCode = Number(cols[2] || 0);
    const verifyCode = Number(cols[3] || 1);
    const emp = db.prepare(`SELECT * FROM employees WHERE company_id = ? AND device_user_id = ?`).get(device.company_id, pin);
    if (!emp) continue;
    const modeMap = { 1: 'fingerprint', 2: 'card', 4: 'card', 15: 'face' };
    const result = recordPunch({
      companyId: device.company_id,
      deviceId: device.id,
      employee: emp,
      punchTime: ts,
      punchType: statusCode === 1 ? 'check_out' : (statusCode === 0 ? 'check_in' : 'auto'),
      verifyMode: modeMap[verifyCode] || 'face',
      source: 'adms',
      rawPayload: line
    });
    if (!result.duplicate) accepted++;
  }
  res.type('text/plain').send(`OK: ${accepted}\n`);
});

// Generic JSON Push Webhook for TIMY / Mobile / 3rd-party integrations
app.post('/api/devices/push', (req, res) => {
  const apiKey = req.headers['x-device-key'] || req.body?.api_key;
  const sn = req.body?.serial_number;
  const device = apiKey
    ? db.prepare('SELECT * FROM devices WHERE api_key = ?').get(apiKey)
    : (sn ? db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(sn) : null);

  if (!device) {
    return res.status(401).json({ error: 'مفتاح الجهاز أو الرقم التسلسلي غير صالح' });
  }

  const events = Array.isArray(req.body?.punches) ? req.body.punches : [req.body];
  let accepted = 0;
  let duplicates = 0;

  for (const ev of events) {
    const uid = String(ev.device_user_id || ev.user_id || ev.pin || '').trim();
    if (!uid) continue;
    const emp = db.prepare('SELECT * FROM employees WHERE company_id = ? AND device_user_id = ?').get(device.company_id, uid);
    if (!emp) continue;
    const ts = ev.punch_time || nowTimestamp();
    const result = recordPunch({
      companyId: device.company_id,
      deviceId: device.id,
      employee: emp,
      punchTime: ts,
      punchType: ['check_in', 'check_out'].includes(ev.punch_type) ? ev.punch_type : 'auto',
      verifyMode: ['face', 'fingerprint', 'card', 'qr', 'mobile'].includes(ev.verify_mode) ? ev.verify_mode : 'face',
      source: 'device',
      rawPayload: JSON.stringify(ev)
    });
    if (result.duplicate) duplicates++;
    else accepted++;
  }

  res.json({ ok: true, device: device.name, accepted, duplicates });
});

// ════════════════════════════════════════════════════════════════
// 2. AUTHENTICATION & SAAS ONBOARDING
// ════════════════════════════════════════════════════════════════
app.post('/api/auth/login', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  if (!username || !password) {
    return res.status(400).json({ error: 'يرجى إدخال اسم المستخدم وكلمة المرور' });
  }
  const user = db.prepare(`SELECT * FROM users WHERE username = ?`).get(username);
  if (!user || !user.is_active || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
  }
  db.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(user.id);
  const token = signToken({ uid: user.id, cid: user.company_id, role: user.role });
  setAuthCookie(res, token);

  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(user.company_id);
  const branch = user.branch_id ? db.prepare('SELECT id, name, city FROM branches WHERE id = ?').get(user.branch_id) : null;

  res.json({
    token,
    user: {
      id: user.id, username: user.username, full_name: user.full_name,
      email: user.email, role: user.role, company_id: user.company_id, branch_id: user.branch_id,
      branch_name: branch?.name || null
    },
    company,
    companies: user.role === 'super_admin' ? db.prepare('SELECT * FROM companies ORDER BY id ASC').all() : [company]
  });
});

app.post('/api/auth/logout', (_req, res) => {
  clearAuthCookie(res);
  res.json({ ok: true });
});

app.post('/api/auth/register-company', (req, res) => {
  const { company_name, city, phone, full_name, username, password, email } = req.body || {};
  if (!company_name || !full_name || !username || !password || String(password).length < 6) {
    return res.status(400).json({ error: 'يرجى تعبئة جميع الحقول المطلوبة (كلمة المرور 6 أحرف على الأقل)' });
  }
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(String(username).trim());
  if (existing) {
    return res.status(409).json({ error: 'اسم المستخدم مستخدم بالفعل' });
  }

  const result = transaction(() => {
    const code = `CO-${Math.floor(1000 + Math.random() * 9000)}`;
    const cid = db.prepare(`
      INSERT INTO companies (name, code, city, phone, email, currency, plan, max_employees)
      VALUES (?,?,?,?,?,'IQD','starter',100)
    `).run(company_name.trim(), code, city || 'بغداد', phone || '', email || '').lastInsertRowid;

    const bid = db.prepare(`INSERT INTO branches (company_id, name, city, capacity, manager_name) VALUES (?,?,?,50,?)`)
      .run(cid, 'الفرع الرئيسي', city || 'بغداد', full_name.trim()).lastInsertRowid;
    db.prepare(`INSERT INTO departments (company_id, branch_id, name, capacity) VALUES (?,?,?,30)`)
      .run(cid, bid, 'الإدارة العامة');
    db.prepare(`INSERT INTO shifts (company_id, name, type, start_time, end_time, grace_late_min, grace_early_min, is_default) VALUES (?,?,?,?,?,?,?,1)`)
      .run(cid, 'الشفت الصباحي', 'fixed', '08:00', '16:00', 15, 10);

    const uid = db.prepare(`
      INSERT INTO users (company_id, branch_id, username, full_name, email, password_hash, role)
      VALUES (?,?,?,?,?,?, 'company_admin')
    `).run(cid, null, username.trim(), full_name.trim(), email || '', hashPassword(password)).lastInsertRowid;

    return { cid, uid };
  });

  const token = signToken({ uid: result.uid, cid: result.cid, role: 'company_admin' });
  setAuthCookie(res, token);
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(result.cid);
  res.status(201).json({
    token,
    user: { id: result.uid, username: username.trim(), full_name: full_name.trim(), email: email || '', role: 'company_admin', company_id: result.cid },
    company,
    companies: [company]
  });
});

// ── Authenticated Routes Below ──
app.use('/api', (req, res, next) => {
  if (req.path === '/auth/login' || req.path === '/auth/logout' || req.path === '/auth/register-company' || req.path === '/devices/push') {
    return next();
  }
  return requireAuth(req, res, next);
});

app.get('/api/auth/me', (req, res) => {
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(req.companyId);
  const branch = req.user.branch_id ? db.prepare('SELECT id, name, city FROM branches WHERE id = ?').get(req.user.branch_id) : null;
  const companies = req.user.role === 'super_admin'
    ? db.prepare('SELECT * FROM companies ORDER BY id ASC').all()
    : [company];
  res.json({
    user: { ...req.user, branch_name: branch?.name || null },
    company,
    companies
  });
});

// Server-Sent Events stream for Live Attendance Monitor
app.get('/api/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write(`event: connected\ndata: ${JSON.stringify({ companyId: req.companyId, time: nowTimestamp() })}\n\n`);
  addSseClient(req.companyId, res);
  const hb = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { clearInterval(hb); }
  }, 25000);
  req.on('close', () => clearInterval(hb));
});

// ════════════════════════════════════════════════════════════════
// 3. SAAS COMPANIES (TENANTS)
// ════════════════════════════════════════════════════════════════
app.get('/api/companies', (req, res) => {
  if (req.user.role === 'super_admin') {
    const rows = db.prepare(`
      SELECT c.*,
        (SELECT COUNT(*) FROM employees e WHERE e.company_id = c.id AND e.status = 'active') AS employee_count,
        (SELECT COUNT(*) FROM branches b WHERE b.company_id = c.id) AS branch_count,
        (SELECT COUNT(*) FROM devices d WHERE d.company_id = c.id) AS device_count
      FROM companies c ORDER BY c.id ASC
    `).all();
    return res.json(rows);
  }
  const row = db.prepare(`
    SELECT c.*,
      (SELECT COUNT(*) FROM employees e WHERE e.company_id = c.id AND e.status = 'active') AS employee_count,
      (SELECT COUNT(*) FROM branches b WHERE b.company_id = c.id) AS branch_count,
      (SELECT COUNT(*) FROM devices d WHERE d.company_id = c.id) AS device_count
    FROM companies c WHERE c.id = ?
  `).get(req.companyId);
  res.json(row ? [row] : []);
});

app.post('/api/companies', requireRole('super_admin'), (req, res) => {
  const { name, code, city, phone, email, plan, max_employees, admin_username, admin_password, admin_name } = req.body || {};
  if (!name) return res.status(400).json({ error: 'اسم الشركة مطلوب' });
  const finalCode = (code || `CO-${Math.floor(1000 + Math.random() * 9000)}`).trim().toUpperCase();
  const created = transaction(() => {
    const cid = db.prepare(`
      INSERT INTO companies (name, code, city, phone, email, currency, plan, max_employees)
      VALUES (?,?,?,?,?,'IQD',?,?)
    `).run(name.trim(), finalCode, city || 'بغداد', phone || '', email || '', plan || 'pro', Number(max_employees || 200)).lastInsertRowid;

    const bid = db.prepare(`INSERT INTO branches (company_id, name, city, capacity) VALUES (?, 'الفرع الرئيسي', ?, 50)`)
      .run(cid, city || 'بغداد').lastInsertRowid;
    db.prepare(`INSERT INTO departments (company_id, branch_id, name, capacity) VALUES (?, ?, 'الإدارة العامة', 20)`).run(cid, bid);
    db.prepare(`INSERT INTO shifts (company_id, name, type, start_time, end_time, is_default) VALUES (?, 'الشفت الصباحي', 'fixed', '08:00', '16:00', 1)`).run(cid);

    if (admin_username && admin_password) {
      db.prepare(`
        INSERT INTO users (company_id, username, full_name, email, password_hash, role)
        VALUES (?,?,?,?,?, 'company_admin')
      `).run(cid, admin_username.trim(), admin_name || name.trim(), email || '', hashPassword(admin_password));
    }
    return cid;
  });
  res.status(201).json(db.prepare('SELECT * FROM companies WHERE id = ?').get(created));
});

// ════════════════════════════════════════════════════════════════
// 4. DASHBOARD & LIVE MONITOR
// ════════════════════════════════════════════════════════════════
app.get('/api/dashboard', (req, res) => {
  const dateStr = String(req.query.date || todayISO());
  const cid = req.companyId;
  const branchClause = req.branchScope ? 'AND e.branch_id = ?' : '';
  const bArgs = req.branchScope ? [cid, req.branchScope] : [cid];

  const totalEmployees = db.prepare(`SELECT COUNT(*) AS c FROM employees e WHERE e.company_id = ? AND e.status = 'active' ${branchClause}`).get(...bArgs).c;

  const dailyStats = db.prepare(`
    SELECT
      SUM(CASE WHEN a.status IN ('present','late','missing_punch') THEN 1 ELSE 0 END) AS present_count,
      SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS late_count,
      SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent_count,
      SUM(CASE WHEN a.status = 'leave' THEN 1 ELSE 0 END) AS leave_count,
      SUM(CASE WHEN a.status = 'holiday' THEN 1 ELSE 0 END) AS holiday_count,
      COALESCE(SUM(a.late_minutes), 0) AS total_late_min,
      COALESCE(SUM(a.overtime_minutes), 0) AS total_overtime_min
    FROM attendance_daily a
    JOIN employees e ON e.id = a.employee_id
    WHERE a.company_id = ? AND a.work_date = ? AND e.status = 'active' ${branchClause}
  `).get(cid, dateStr, ...(req.branchScope ? [req.branchScope] : []));

  // If no daily records computed yet for today, compute on the fly
  if (totalEmployees > 0 && (dailyStats.present_count + dailyStats.absent_count + dailyStats.leave_count + dailyStats.holiday_count) === 0) {
    recomputeRangeForCompany(cid, dateStr, dateStr);
  }

  // Last 7 days trend
  const trend = [];
  for (let i = -6; i <= 0; i++) {
    const d = addDays(dateStr, i);
    const st = db.prepare(`
      SELECT
        SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present,
        SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS late,
        SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent,
        SUM(CASE WHEN a.status = 'leave' THEN 1 ELSE 0 END) AS leave_cnt
      FROM attendance_daily a
      JOIN employees e ON e.id = a.employee_id
      WHERE a.company_id = ? AND a.work_date = ? AND e.status = 'active' ${branchClause}
    `).get(cid, d, ...(req.branchScope ? [req.branchScope] : []));
    trend.push({ date: d, present: st.present || 0, late: st.late || 0, absent: st.absent || 0, leave: st.leave_cnt || 0 });
  }

  // Branch occupancy
  const branches = db.prepare(`
    SELECT b.id, b.name, b.city, b.capacity,
      (SELECT COUNT(*) FROM employees e WHERE e.branch_id = b.id AND e.status = 'active') AS emp_count,
      (SELECT COUNT(*) FROM attendance_daily a JOIN employees e ON e.id = a.employee_id
       WHERE e.branch_id = b.id AND a.work_date = ? AND a.status IN ('present','late','missing_punch')) AS present_count,
      (SELECT COUNT(*) FROM attendance_daily a JOIN employees e ON e.id = a.employee_id
       WHERE e.branch_id = b.id AND a.work_date = ? AND a.status = 'late') AS late_count
    FROM branches b
    WHERE b.company_id = ? ${req.branchScope ? 'AND b.id = ?' : ''}
    ORDER BY b.id ASC
  `).all(dateStr, dateStr, cid, ...(req.branchScope ? [req.branchScope] : []));

  // Recent live logs
  const recentLogs = db.prepare(`
    SELECT l.*, e.full_name, e.code AS emp_code, e.job_title, b.name AS branch_name, dp.name AS dept_name, d.name AS device_name
    FROM attendance_logs l
    JOIN employees e ON e.id = l.employee_id
    LEFT JOIN branches b ON b.id = e.branch_id
    LEFT JOIN departments dp ON dp.id = e.department_id
    LEFT JOIN devices d ON d.id = l.device_id
    WHERE l.company_id = ? ${branchClause}
    ORDER BY l.punch_time DESC, l.id DESC
    LIMIT 18
  `).all(...bArgs);

  const pendingLeaves = db.prepare(`
    SELECT COUNT(*) AS c FROM leaves lv
    JOIN employees e ON e.id = lv.employee_id
    WHERE lv.company_id = ? AND lv.status = 'pending' ${branchClause}
  `).get(...bArgs).c;

  const onlineDevices = db.prepare(`
    SELECT COUNT(*) AS c FROM devices WHERE company_id = ? AND status = 'online' ${req.branchScope ? 'AND branch_id = ?' : ''}
  `).get(cid, ...(req.branchScope ? [req.branchScope] : [])).c;

  const totalDevices = db.prepare(`
    SELECT COUNT(*) AS c FROM devices WHERE company_id = ? ${req.branchScope ? 'AND branch_id = ?' : ''}
  `).get(cid, ...(req.branchScope ? [req.branchScope] : [])).c;

  res.json({
    date: dateStr,
    kpis: {
      total_employees: totalEmployees,
      present: dailyStats.present_count || 0,
      late: dailyStats.late_count || 0,
      absent: dailyStats.absent_count || 0,
      on_leave: dailyStats.leave_count || 0,
      total_late_min: dailyStats.total_late_min || 0,
      total_overtime_min: dailyStats.total_overtime_min || 0,
      pending_leaves: pendingLeaves,
      online_devices: onlineDevices,
      total_devices: totalDevices
    },
    trend,
    branches,
    recent_logs: recentLogs
  });
});

// ════════════════════════════════════════════════════════════════
// 5. BRANCHES & DEPARTMENTS
// ════════════════════════════════════════════════════════════════
app.get('/api/branches', (req, res) => {
  const rows = db.prepare(`
    SELECT b.*,
      (SELECT COUNT(*) FROM employees e WHERE e.branch_id = b.id AND e.status = 'active') AS employee_count,
      (SELECT COUNT(*) FROM devices d WHERE d.branch_id = b.id) AS device_count,
      (SELECT COUNT(*) FROM departments dp WHERE dp.branch_id = b.id) AS dept_count
    FROM branches b
    WHERE b.company_id = ? ${req.branchScope ? 'AND b.id = ?' : ''}
    ORDER BY b.id ASC
  `).all(req.companyId, ...(req.branchScope ? [req.branchScope] : []));
  res.json(rows);
});

app.post('/api/branches', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const { name, city, address, capacity, manager_name, phone } = req.body || {};
  if (!name) return res.status(400).json({ error: 'اسم الفرع مطلوب' });
  const info = db.prepare(`
    INSERT INTO branches (company_id, name, city, address, capacity, manager_name, phone)
    VALUES (?,?,?,?,?,?,?)
  `).run(req.companyId, name.trim(), city || 'بغداد', address || '', Number(capacity || 50), manager_name || '', phone || '');
  res.status(201).json(db.prepare('SELECT * FROM branches WHERE id = ?').get(info.lastInsertRowid));
});

app.put('/api/branches/:id', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const { name, city, address, capacity, manager_name, phone } = req.body || {};
  db.prepare(`
    UPDATE branches SET name = ?, city = ?, address = ?, capacity = ?, manager_name = ?, phone = ?
    WHERE id = ? AND company_id = ?
  `).run(name, city || 'بغداد', address || '', Number(capacity || 50), manager_name || '', phone || '', req.params.id, req.companyId);
  res.json(db.prepare('SELECT * FROM branches WHERE id = ? AND company_id = ?').get(req.params.id, req.companyId));
});

app.delete('/api/branches/:id', requireRole('company_admin'), (req, res) => {
  db.prepare('DELETE FROM branches WHERE id = ? AND company_id = ?').run(req.params.id, req.companyId);
  res.json({ ok: true });
});

app.get('/api/departments', (req, res) => {
  const rows = db.prepare(`
    SELECT dp.*, b.name AS branch_name,
      (SELECT COUNT(*) FROM employees e WHERE e.department_id = dp.id AND e.status = 'active') AS employee_count
    FROM departments dp
    LEFT JOIN branches b ON b.id = dp.branch_id
    WHERE dp.company_id = ? ${req.branchScope ? 'AND (dp.branch_id = ? OR dp.branch_id IS NULL)' : ''}
    ORDER BY dp.id ASC
  `).all(req.companyId, ...(req.branchScope ? [req.branchScope] : []));
  res.json(rows);
});

app.post('/api/departments', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const { name, branch_id, capacity } = req.body || {};
  if (!name) return res.status(400).json({ error: 'اسم القسم مطلوب' });
  const info = db.prepare(`
    INSERT INTO departments (company_id, branch_id, name, capacity) VALUES (?,?,?,?)
  `).run(req.companyId, branch_id || null, name.trim(), Number(capacity || 25));
  res.status(201).json(db.prepare('SELECT * FROM departments WHERE id = ?').get(info.lastInsertRowid));
});

app.delete('/api/departments/:id', requireRole('company_admin', 'hr_manager'), (req, res) => {
  db.prepare('DELETE FROM departments WHERE id = ? AND company_id = ?').run(req.params.id, req.companyId);
  res.json({ ok: true });
});

// ════════════════════════════════════════════════════════════════
// 6. EMPLOYEES + EXCEL IMPORT / EXPORT
// ════════════════════════════════════════════════════════════════
app.get('/api/employees/export', (req, res) => {
  const rows = db.prepare(`
    SELECT e.code AS "الرمز الوظيفي", e.device_user_id AS "رقم البصمة", e.full_name AS "الاسم الكامل",
           e.job_title AS "المسمى الوظيفي", b.name AS "الفرع", dp.name AS "القسم",
           s.name AS "الشفت", e.phone AS "الهاتف", e.email AS "البريد الإلكتروني",
           e.base_salary_iqd AS "الراتب الأساسي (IQD)", e.daily_hours AS "ساعات العمل",
           e.hire_date AS "تاريخ التعيين", e.status AS "الحالة"
    FROM employees e
    LEFT JOIN branches b ON b.id = e.branch_id
    LEFT JOIN departments dp ON dp.id = e.department_id
    LEFT JOIN shifts s ON s.id = e.shift_id
    WHERE e.company_id = ? ${req.branchScope ? 'AND e.branch_id = ?' : ''}
    ORDER BY e.id ASC
  `).all(req.companyId, ...(req.branchScope ? [req.branchScope] : []));

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'الموظفين');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Disposition', 'attachment; filename="employees.xlsx"');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(buf);
});

app.post('/api/employees/import', requireRole('company_admin', 'hr_manager'), upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'يرجى اختيار ملف Excel (.xlsx أو .csv)' });
  const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });

  const defBranch = db.prepare('SELECT id FROM branches WHERE company_id = ? LIMIT 1').get(req.companyId)?.id || null;
  const defDept = db.prepare('SELECT id FROM departments WHERE company_id = ? LIMIT 1').get(req.companyId)?.id || null;
  const defShift = db.prepare('SELECT id FROM shifts WHERE company_id = ? AND is_default = 1 LIMIT 1').get(req.companyId)?.id || null;

  let imported = 0;
  let skipped = 0;

  transaction(() => {
    for (const r of rows) {
      const fullName = String(r['الاسم الكامل'] || r.full_name || r.name || '').trim();
      if (!fullName) { skipped++; continue; }
      const code = String(r['الرمز الوظيفي'] || r.code || `EMP-${Math.floor(1000 + Math.random() * 8999)}`).trim();
      const devUid = String(r['رقم البصمة'] || r.device_user_id || Math.floor(400 + Math.random() * 5999)).trim();
      const jobTitle = String(r['المسمى الوظيفي'] || r.job_title || '').trim();
      const phone = String(r['الهاتف'] || r.phone || '').trim();
      const salary = Number(r['الراتب الأساسي (IQD)'] || r.base_salary_iqd || r.salary || 750000);

      const exists = db.prepare('SELECT id FROM employees WHERE company_id = ? AND (code = ? OR device_user_id = ?)').get(req.companyId, code, devUid);
      if (exists) { skipped++; continue; }

      db.prepare(`
        INSERT INTO employees (company_id, branch_id, department_id, shift_id, code, device_user_id, full_name, job_title, phone, base_salary_iqd, hire_date, status)
        VALUES (?,?,?,?,?,?,?,?,?,?,?, 'active')
      `).run(req.companyId, defBranch, defDept, defShift, code, devUid, fullName, jobTitle, phone, salary, todayISO());
      imported++;
    }
  });

  recomputeRangeForCompany(req.companyId, todayISO(), todayISO());
  res.json({ ok: true, imported, skipped, total: rows.length });
});

app.get('/api/employees', (req, res) => {
  const q = String(req.query.q || '').trim();
  const branchId = req.branchScope || (req.query.branch_id ? Number(req.query.branch_id) : null);
  const deptId = req.query.department_id ? Number(req.query.department_id) : null;
  const status = req.query.status || '';

  let sql = `
    SELECT e.*, b.name AS branch_name, dp.name AS dept_name, s.name AS shift_name, s.start_time AS shift_start, s.end_time AS shift_end
    FROM employees e
    LEFT JOIN branches b ON b.id = e.branch_id
    LEFT JOIN departments dp ON dp.id = e.department_id
    LEFT JOIN shifts s ON s.id = e.shift_id
    WHERE e.company_id = ?
  `;
  const params = [req.companyId];
  if (branchId) { sql += ' AND e.branch_id = ?'; params.push(branchId); }
  if (deptId) { sql += ' AND e.department_id = ?'; params.push(deptId); }
  if (status) { sql += ' AND e.status = ?'; params.push(status); }
  if (q) {
    sql += ' AND (e.full_name LIKE ? OR e.code LIKE ? OR e.device_user_id LIKE ? OR e.phone LIKE ?)';
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  sql += ' ORDER BY e.id ASC';
  res.json(db.prepare(sql).all(...params));
});

app.post('/api/employees', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const {
    code, device_user_id, full_name, job_title, gender, branch_id, department_id,
    shift_id, phone, email, national_id, hire_date, base_salary_iqd, daily_hours, status
  } = req.body || {};
  if (!full_name || !code || !device_user_id) {
    return res.status(400).json({ error: 'الاسم الكامل والرمز الوظيفي ورقم البصمة حقول مطلوبة' });
  }
  try {
    const info = db.prepare(`
      INSERT INTO employees (
        company_id, branch_id, department_id, shift_id, code, device_user_id,
        full_name, job_title, gender, phone, email, national_id, hire_date,
        base_salary_iqd, daily_hours, status
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      req.companyId, branch_id || null, department_id || null, shift_id || null,
      String(code).trim(), String(device_user_id).trim(), String(full_name).trim(),
      job_title || '', gender || 'male', phone || '', email || '', national_id || '',
      hire_date || todayISO(), Number(base_salary_iqd || 0), Number(daily_hours || 8), status || 'active'
    );
    const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(info.lastInsertRowid);
    computeDailyForEmployee(req.companyId, emp, todayISO());
    res.status(201).json(emp);
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) {
      return res.status(409).json({ error: 'الرمز الوظيفي أو رقم البصمة مستخدم لموظف آخر' });
    }
    throw err;
  }
});

app.put('/api/employees/:id', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const {
    code, device_user_id, full_name, job_title, gender, branch_id, department_id,
    shift_id, phone, email, national_id, hire_date, base_salary_iqd, daily_hours, status
  } = req.body || {};
  try {
    db.prepare(`
      UPDATE employees SET
        code = ?, device_user_id = ?, full_name = ?, job_title = ?, gender = ?,
        branch_id = ?, department_id = ?, shift_id = ?, phone = ?, email = ?,
        national_id = ?, hire_date = ?, base_salary_iqd = ?, daily_hours = ?, status = ?
      WHERE id = ? AND company_id = ?
    `).run(
      code, device_user_id, full_name, job_title || '', gender || 'male',
      branch_id || null, department_id || null, shift_id || null, phone || '', email || '',
      national_id || '', hire_date || '', Number(base_salary_iqd || 0), Number(daily_hours || 8),
      status || 'active', req.params.id, req.companyId
    );
    const emp = db.prepare('SELECT * FROM employees WHERE id = ? AND company_id = ?').get(req.params.id, req.companyId);
    if (emp) computeDailyForEmployee(req.companyId, emp, todayISO());
    res.json(emp);
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) {
      return res.status(409).json({ error: 'الرمز الوظيفي أو رقم البصمة مكرر' });
    }
    throw err;
  }
});

app.delete('/api/employees/:id', requireRole('company_admin', 'hr_manager'), (req, res) => {
  db.prepare('DELETE FROM employees WHERE id = ? AND company_id = ?').run(req.params.id, req.companyId);
  res.json({ ok: true });
});

// ════════════════════════════════════════════════════════════════
// 7. SHIFTS & VARIABLE SCHEDULES
// ════════════════════════════════════════════════════════════════
app.get('/api/shifts', (req, res) => {
  const rows = db.prepare(`
    SELECT s.*,
      (SELECT COUNT(*) FROM employees e WHERE e.shift_id = s.id AND e.status = 'active') AS employee_count
    FROM shifts s WHERE s.company_id = ? ORDER BY s.id ASC
  `).all(req.companyId);
  res.json(rows.map(r => ({ ...r, work_days: JSON.parse(r.work_days_json || '[]') })));
});

app.post('/api/shifts', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const {
    name, type, start_time, end_time, crosses_midnight, grace_late_min,
    grace_early_min, overtime_after_min, overtime_multiplier, work_days, color, is_default
  } = req.body || {};
  if (!name || !start_time || !end_time) return res.status(400).json({ error: 'اسم الشفت ووقت البداية والنهاية مطلوبة' });
  const wd = JSON.stringify(Array.isArray(work_days) ? work_days : [0, 1, 2, 3, 4, 6]);
  if (is_default) db.prepare('UPDATE shifts SET is_default = 0 WHERE company_id = ?').run(req.companyId);
  const info = db.prepare(`
    INSERT INTO shifts (
      company_id, name, type, start_time, end_time, crosses_midnight,
      grace_late_min, grace_early_min, overtime_after_min, overtime_multiplier,
      work_days_json, color, is_default
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    req.companyId, name.trim(), type === 'variable' ? 'variable' : 'fixed',
    start_time, end_time, crosses_midnight ? 1 : 0,
    Number(grace_late_min ?? 15), Number(grace_early_min ?? 10),
    Number(overtime_after_min ?? 30), Number(overtime_multiplier ?? 1.5),
    wd, color || '#0f766e', is_default ? 1 : 0
  );
  res.status(201).json(db.prepare('SELECT * FROM shifts WHERE id = ?').get(info.lastInsertRowid));
});

app.put('/api/shifts/:id', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const {
    name, type, start_time, end_time, crosses_midnight, grace_late_min,
    grace_early_min, overtime_after_min, overtime_multiplier, work_days, color, is_default
  } = req.body || {};
  const wd = JSON.stringify(Array.isArray(work_days) ? work_days : [0, 1, 2, 3, 4, 6]);
  if (is_default) db.prepare('UPDATE shifts SET is_default = 0 WHERE company_id = ?').run(req.companyId);
  db.prepare(`
    UPDATE shifts SET name = ?, type = ?, start_time = ?, end_time = ?, crosses_midnight = ?,
      grace_late_min = ?, grace_early_min = ?, overtime_after_min = ?, overtime_multiplier = ?,
      work_days_json = ?, color = ?, is_default = ?
    WHERE id = ? AND company_id = ?
  `).run(
    name, type === 'variable' ? 'variable' : 'fixed', start_time, end_time, crosses_midnight ? 1 : 0,
    Number(grace_late_min ?? 15), Number(grace_early_min ?? 10), Number(overtime_after_min ?? 30),
    Number(overtime_multiplier ?? 1.5), wd, color || '#0f766e', is_default ? 1 : 0,
    req.params.id, req.companyId
  );
  res.json(db.prepare('SELECT * FROM shifts WHERE id = ? AND company_id = ?').get(req.params.id, req.companyId));
});

app.delete('/api/shifts/:id', requireRole('company_admin', 'hr_manager'), (req, res) => {
  db.prepare('DELETE FROM shifts WHERE id = ? AND company_id = ?').run(req.params.id, req.companyId);
  res.json({ ok: true });
});

app.get('/api/schedules', (req, res) => {
  const from = String(req.query.from || todayISO());
  const to = String(req.query.to || addDays(from, 14));
  const rows = db.prepare(`
    SELECT sc.*, e.full_name, e.code AS emp_code, s.name AS shift_name, s.start_time, s.end_time, s.color
    FROM shift_schedules sc
    JOIN employees e ON e.id = sc.employee_id
    LEFT JOIN shifts s ON s.id = sc.shift_id
    WHERE sc.company_id = ? AND sc.work_date >= ? AND sc.work_date <= ?
    ORDER BY sc.work_date ASC, e.full_name ASC
  `).all(req.companyId, from, to);
  res.json(rows);
});

app.post('/api/schedules', requireRole('company_admin', 'hr_manager', 'branch_manager'), (req, res) => {
  const { employee_id, shift_id, work_date, is_day_off, notes } = req.body || {};
  if (!employee_id || !work_date) return res.status(400).json({ error: 'الموظف والتاريخ مطلوبان' });
  db.prepare(`
    INSERT INTO shift_schedules (company_id, employee_id, shift_id, work_date, is_day_off, notes)
    VALUES (?,?,?,?,?,?)
    ON CONFLICT(company_id, employee_id, work_date) DO UPDATE SET
      shift_id = excluded.shift_id, is_day_off = excluded.is_day_off, notes = excluded.notes
  `).run(req.companyId, Number(employee_id), is_day_off ? null : (Number(shift_id) || null), work_date, is_day_off ? 1 : 0, notes || '');
  const emp = db.prepare('SELECT * FROM employees WHERE id = ? AND company_id = ?').get(employee_id, req.companyId);
  if (emp) computeDailyForEmployee(req.companyId, emp, work_date);
  res.status(201).json({ ok: true });
});

app.delete('/api/schedules/:id', requireRole('company_admin', 'hr_manager', 'branch_manager'), (req, res) => {
  db.prepare('DELETE FROM shift_schedules WHERE id = ? AND company_id = ?').run(req.params.id, req.companyId);
  res.json({ ok: true });
});

// ════════════════════════════════════════════════════════════════
// 8. BIOMETRIC DEVICES & SYNC SIMULATION
// ════════════════════════════════════════════════════════════════
app.get('/api/devices', (req, res) => {
  const rows = db.prepare(`
    SELECT d.*, b.name AS branch_name,
      (SELECT COUNT(*) FROM attendance_logs l WHERE l.device_id = d.id) AS total_punches,
      (SELECT COUNT(*) FROM attendance_logs l WHERE l.device_id = d.id AND substr(l.punch_time, 1, 10) = ?) AS today_punches
    FROM devices d
    LEFT JOIN branches b ON b.id = d.branch_id
    WHERE d.company_id = ? ${req.branchScope ? 'AND d.branch_id = ?' : ''}
    ORDER BY d.id ASC
  `).all(todayISO(), req.companyId, ...(req.branchScope ? [req.branchScope] : []));
  res.json(rows);
});

app.post('/api/devices', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const { name, brand, model, serial_number, ip_address, port, protocol, branch_id } = req.body || {};
  if (!name || !serial_number) return res.status(400).json({ error: 'اسم الجهاز والرقم التسلسلي مطلوبان' });
  try {
    const key = generateApiKey(brand === 'ZKTeco' ? 'zkt' : (brand === 'Mobile' ? 'mob' : 'tmy'));
    const info = db.prepare(`
      INSERT INTO devices (company_id, branch_id, name, brand, model, serial_number, ip_address, port, protocol, api_key, status)
      VALUES (?,?,?,?,?,?,?,?,?,?, 'online')
    `).run(
      req.companyId, branch_id || null, name.trim(),
      ['TIMY', 'ZKTeco', 'Mobile'].includes(brand) ? brand : 'TIMY',
      model || 'TM-AI24', serial_number.trim(), ip_address || '192.168.1.201',
      Number(port || 4370), ['ADMS', 'TCP', 'API', 'GPS'].includes(protocol) ? protocol : 'ADMS', key
    );
    res.status(201).json(db.prepare('SELECT * FROM devices WHERE id = ?').get(info.lastInsertRowid));
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) {
      return res.status(409).json({ error: 'الرقم التسلسلي للجهاز مسجل مسبقاً' });
    }
    throw err;
  }
});

app.put('/api/devices/:id', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const { name, brand, model, ip_address, port, protocol, branch_id, status } = req.body || {};
  db.prepare(`
    UPDATE devices SET name = ?, brand = ?, model = ?, ip_address = ?, port = ?, protocol = ?, branch_id = ?, status = ?
    WHERE id = ? AND company_id = ?
  `).run(name, brand, model, ip_address, Number(port || 4370), protocol, branch_id || null, status || 'online', req.params.id, req.companyId);
  res.json(db.prepare('SELECT * FROM devices WHERE id = ? AND company_id = ?').get(req.params.id, req.companyId));
});

app.delete('/api/devices/:id', requireRole('company_admin'), (req, res) => {
  db.prepare('DELETE FROM devices WHERE id = ? AND company_id = ?').run(req.params.id, req.companyId);
  res.json({ ok: true });
});

app.post('/api/devices/:id/simulate-sync', (req, res) => {
  const device = db.prepare('SELECT * FROM devices WHERE id = ? AND company_id = ?').get(req.params.id, req.companyId);
  if (!device) return res.status(404).json({ error: 'الجهاز غير موجود' });

  let emps = db.prepare(`
    SELECT * FROM employees WHERE company_id = ? AND status = 'active' ${device.branch_id ? 'AND branch_id = ?' : ''}
  `).all(req.companyId, ...(device.branch_id ? [device.branch_id] : []));
  if (emps.length === 0) {
    emps = db.prepare(`SELECT * FROM employees WHERE company_id = ? AND status = 'active' LIMIT 5`).all(req.companyId);
  }
  const picked = emps.sort(() => Math.random() - 0.5).slice(0, Math.min(3, emps.length));
  const modes = ['face', 'fingerprint', 'card'];
  const logs = [];
  for (const emp of picked) {
    const resP = recordPunch({
      companyId: req.companyId,
      deviceId: device.id,
      employee: emp,
      punchTime: nowTimestamp(),
      punchType: 'auto',
      verifyMode: modes[Math.floor(Math.random() * modes.length)],
      source: 'simulation'
    });
    if (!resP.duplicate && resP.log) logs.push(resP.log);
  }
  pushNotification(req.companyId, 'مزامنة جهاز البصمة', `تم سحب ${logs.length} حركة بصمة جديدة من الجهاز: ${device.name}`, 'success');
  res.json({ ok: true, pulled: logs.length, logs });
});

// ════════════════════════════════════════════════════════════════
// 9. ATTENDANCE LOGS & DAILY ATTENDANCE
// ════════════════════════════════════════════════════════════════
app.get('/api/attendance/logs', (req, res) => {
  const dateStr = req.query.date ? String(req.query.date) : null;
  const empId = req.query.employee_id ? Number(req.query.employee_id) : null;
  const limit = Math.min(200, Number(req.query.limit || 80));

  let sql = `
    SELECT l.*, e.full_name, e.code AS emp_code, b.name AS branch_name, dp.name AS dept_name, d.name AS device_name, d.brand AS device_brand
    FROM attendance_logs l
    JOIN employees e ON e.id = l.employee_id
    LEFT JOIN branches b ON b.id = e.branch_id
    LEFT JOIN departments dp ON dp.id = e.department_id
    LEFT JOIN devices d ON d.id = l.device_id
    WHERE l.company_id = ?
  `;
  const params = [req.companyId];
  if (req.branchScope) { sql += ' AND e.branch_id = ?'; params.push(req.branchScope); }
  if (dateStr) { sql += ' AND substr(l.punch_time, 1, 10) = ?'; params.push(dateStr); }
  if (empId) { sql += ' AND l.employee_id = ?'; params.push(empId); }
  sql += ' ORDER BY l.punch_time DESC, l.id DESC LIMIT ?';
  params.push(limit);

  res.json(db.prepare(sql).all(...params));
});

app.post('/api/attendance/punch', (req, res) => {
  const { employee_id, device_id, punch_time, punch_type, verify_mode, simulate_random } = req.body || {};
  let emp;
  if (simulate_random) {
    emp = db.prepare(`
      SELECT e.* FROM employees e
      WHERE e.company_id = ? AND e.status = 'active' ${req.branchScope ? 'AND e.branch_id = ?' : ''}
        AND NOT EXISTS (
          SELECT 1 FROM attendance_logs l
          WHERE l.company_id = e.company_id AND l.employee_id = e.id
            AND abs((julianday(?) - julianday(l.punch_time)) * 86400) < 120
        )
      ORDER BY RANDOM() LIMIT 1
    `).get(req.companyId, ...(req.branchScope ? [req.branchScope] : []), nowTimestamp());
    if (!emp) {
      emp = db.prepare(`
        SELECT * FROM employees WHERE company_id = ? AND status = 'active' ${req.branchScope ? 'AND branch_id = ?' : ''}
        ORDER BY RANDOM() LIMIT 1
      `).get(req.companyId, ...(req.branchScope ? [req.branchScope] : []));
    }
  } else {
    emp = db.prepare('SELECT * FROM employees WHERE id = ? AND company_id = ?').get(employee_id, req.companyId);
  }
  if (!emp) return res.status(404).json({ error: 'الموظف غير موجود' });

  const device = device_id
    ? db.prepare('SELECT * FROM devices WHERE id = ? AND company_id = ?').get(device_id, req.companyId)
    : db.prepare('SELECT * FROM devices WHERE company_id = ? AND branch_id = ? LIMIT 1').get(req.companyId, emp.branch_id);

  const ts = punch_time ? String(punch_time).replace('T', ' ').slice(0, 19) : nowTimestamp();
  const formattedTs = ts.length === 16 ? `${ts}:00` : ts;

  const result = recordPunch({
    companyId: req.companyId,
    deviceId: device?.id || null,
    employee: emp,
    punchTime: formattedTs,
    punchType: punch_type || 'auto',
    verifyMode: verify_mode || (simulate_random ? 'face' : 'manual'),
    source: simulate_random ? 'simulation' : 'manual'
  });

  if (result.duplicate) {
    return res.status(409).json({ error: 'توجد بصمة مسجلة لنفس الموظف خلال آخر دقيقتين' });
  }
  res.status(201).json(result);
});

app.get('/api/attendance/daily', (req, res) => {
  const dateStr = String(req.query.date || todayISO());
  const status = req.query.status ? String(req.query.status) : '';
  const branchId = req.branchScope || (req.query.branch_id ? Number(req.query.branch_id) : null);
  const q = String(req.query.q || '').trim();

  let sql = `
    SELECT a.*, e.full_name, e.code AS emp_code, e.device_user_id, e.job_title,
           b.name AS branch_name, dp.name AS dept_name, s.name AS shift_name, s.color AS shift_color
    FROM attendance_daily a
    JOIN employees e ON e.id = a.employee_id
    LEFT JOIN branches b ON b.id = e.branch_id
    LEFT JOIN departments dp ON dp.id = e.department_id
    LEFT JOIN shifts s ON s.id = a.shift_id
    WHERE a.company_id = ? AND a.work_date = ? AND e.status = 'active'
  `;
  const params = [req.companyId, dateStr];
  if (branchId) { sql += ' AND e.branch_id = ?'; params.push(branchId); }
  if (status) { sql += ' AND a.status = ?'; params.push(status); }
  if (q) {
    sql += ' AND (e.full_name LIKE ? OR e.code LIKE ?)';
    params.push(`%${q}%`, `%${q}%`);
  }
  sql += ' ORDER BY e.id ASC';

  const rows = db.prepare(sql).all(...params);
  res.json(rows);
});

app.post('/api/attendance/recompute', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const start = String(req.body?.start_date || todayISO());
  const end = String(req.body?.end_date || start);
  const count = recomputeRangeForCompany(req.companyId, start, end);
  res.json({ ok: true, recomputed: count });
});

app.put('/api/attendance/daily/:id', requireRole('company_admin', 'hr_manager', 'branch_manager'), (req, res) => {
  const { status, first_in, last_out, late_minutes, overtime_minutes, note } = req.body || {};
  db.prepare(`
    UPDATE attendance_daily SET
      status = ?, first_in = ?, last_out = ?, late_minutes = ?, overtime_minutes = ?,
      note = ?, is_manual_override = 1, updated_at = datetime('now')
    WHERE id = ? AND company_id = ?
  `).run(
    status, first_in || null, last_out || null, Number(late_minutes || 0),
    Number(overtime_minutes || 0), note || 'تعديل يدوي', req.params.id, req.companyId
  );
  res.json(db.prepare('SELECT * FROM attendance_daily WHERE id = ? AND company_id = ?').get(req.params.id, req.companyId));
});

// ════════════════════════════════════════════════════════════════
// 10. LEAVES & APPROVALS
// ════════════════════════════════════════════════════════════════
app.get('/api/leaves', (req, res) => {
  const status = req.query.status ? String(req.query.status) : '';
  let sql = `
    SELECT lv.*, e.full_name, e.code AS emp_code, b.name AS branch_name, dp.name AS dept_name
    FROM leaves lv
    JOIN employees e ON e.id = lv.employee_id
    LEFT JOIN branches b ON b.id = e.branch_id
    LEFT JOIN departments dp ON dp.id = e.department_id
    WHERE lv.company_id = ?
  `;
  const params = [req.companyId];
  if (req.branchScope) { sql += ' AND e.branch_id = ?'; params.push(req.branchScope); }
  if (status) { sql += ' AND lv.status = ?'; params.push(status); }
  sql += ' ORDER BY lv.created_at DESC, lv.id DESC';
  res.json(db.prepare(sql).all(...params));
});

app.post('/api/leaves', (req, res) => {
  const { employee_id, leave_type, start_date, end_date, hours, reason } = req.body || {};
  if (!employee_id || !leave_type || !start_date || !end_date) {
    return res.status(400).json({ error: 'بيانات الإجازة غير مكتملة' });
  }
  const info = db.prepare(`
    INSERT INTO leaves (company_id, employee_id, leave_type, start_date, end_date, hours, reason, status)
    VALUES (?,?,?,?,?,?,?, 'pending')
  `).run(req.companyId, Number(employee_id), leave_type, start_date, end_date, Number(hours || 0), reason || '');
  const emp = db.prepare('SELECT full_name FROM employees WHERE id = ?').get(employee_id);
  pushNotification(req.companyId, 'طلب إجازة جديد', `طلب إجازة جديد للموظف ${emp?.full_name || ''}`, 'warn');
  res.status(201).json(db.prepare('SELECT * FROM leaves WHERE id = ?').get(info.lastInsertRowid));
});

app.put('/api/leaves/:id/decision', requireRole('company_admin', 'hr_manager', 'branch_manager'), (req, res) => {
  const { status, decision_note } = req.body || {};
  if (!['approved', 'rejected'].includes(status)) {
    return res.status(400).json({ error: 'حالة القرار غير صالحة' });
  }
  const lv = db.prepare('SELECT * FROM leaves WHERE id = ? AND company_id = ?').get(req.params.id, req.companyId);
  if (!lv) return res.status(404).json({ error: 'الطلب غير موجود' });

  db.prepare(`
    UPDATE leaves SET status = ?, decision_note = ?, approved_by = ? WHERE id = ? AND company_id = ?
  `).run(status, decision_note || '', req.user.id, lv.id, req.companyId);

  // Recompute affected dates
  const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(lv.employee_id);
  if (emp) {
    let cur = lv.start_date;
    let safety = 0;
    while (cur <= lv.end_date && safety++ < 60) {
      computeDailyForEmployee(req.companyId, emp, cur, { preserveManual: false });
      cur = addDays(cur, 1);
    }
  }
  res.json(db.prepare('SELECT * FROM leaves WHERE id = ?').get(lv.id));
});

app.delete('/api/leaves/:id', requireRole('company_admin', 'hr_manager'), (req, res) => {
  db.prepare('DELETE FROM leaves WHERE id = ? AND company_id = ?').run(req.params.id, req.companyId);
  res.json({ ok: true });
});

// ════════════════════════════════════════════════════════════════
// 11. ADVANCES (سلف), GENERAL PROCEDURES & PAYROLL (IQD)
// ════════════════════════════════════════════════════════════════
app.get('/api/advances', (req, res) => {
  let sql = `
    SELECT a.*, e.full_name, e.code AS emp_code, b.name AS branch_name
    FROM advances a
    JOIN employees e ON e.id = a.employee_id
    LEFT JOIN branches b ON b.id = e.branch_id
    WHERE a.company_id = ?
  `;
  const params = [req.companyId];
  if (req.branchScope) { sql += ' AND e.branch_id = ?'; params.push(req.branchScope); }
  sql += ' ORDER BY a.id DESC';
  res.json(db.prepare(sql).all(...params));
});

app.post('/api/advances', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const { employee_id, amount_iqd, monthly_installment_iqd, request_date, reason } = req.body || {};
  const amt = Number(amount_iqd || 0);
  const inst = Number(monthly_installment_iqd || 0);
  if (!employee_id || amt <= 0 || inst <= 0) {
    return res.status(400).json({ error: 'يرجى تحديد الموظف ومبلغ السلفة والقسط الشهري بشكل صحيح' });
  }
  const info = db.prepare(`
    INSERT INTO advances (company_id, employee_id, amount_iqd, monthly_installment_iqd, paid_iqd, remaining_iqd, request_date, reason, status)
    VALUES (?,?,?,?,0,?,?,?, 'active')
  `).run(req.companyId, Number(employee_id), amt, inst, amt, request_date || todayISO(), reason || '');
  res.status(201).json(db.prepare('SELECT * FROM advances WHERE id = ?').get(info.lastInsertRowid));
});

app.post('/api/advances/:id/pay', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const adv = db.prepare('SELECT * FROM advances WHERE id = ? AND company_id = ?').get(req.params.id, req.companyId);
  if (!adv) return res.status(404).json({ error: 'السلفة غير موجودة' });
  const payAmt = Math.min(Number(req.body?.amount_iqd || adv.monthly_installment_iqd), adv.remaining_iqd);
  const newPaid = adv.paid_iqd + payAmt;
  const newRem = Math.max(0, adv.remaining_iqd - payAmt);
  const newStatus = newRem === 0 ? 'paid' : 'active';
  db.prepare(`UPDATE advances SET paid_iqd = ?, remaining_iqd = ?, status = ? WHERE id = ?`).run(newPaid, newRem, newStatus, adv.id);
  res.json(db.prepare('SELECT * FROM advances WHERE id = ?').get(adv.id));
});

app.delete('/api/advances/:id', requireRole('company_admin', 'hr_manager'), (req, res) => {
  db.prepare('DELETE FROM advances WHERE id = ? AND company_id = ?').run(req.params.id, req.companyId);
  res.json({ ok: true });
});

app.get('/api/procedures', (req, res) => {
  let sql = `
    SELECT p.*, e.full_name, e.code AS emp_code, b.name AS branch_name
    FROM procedures p
    JOIN employees e ON e.id = p.employee_id
    LEFT JOIN branches b ON b.id = e.branch_id
    WHERE p.company_id = ?
  `;
  const params = [req.companyId];
  if (req.branchScope) { sql += ' AND e.branch_id = ?'; params.push(req.branchScope); }
  sql += ' ORDER BY p.effective_date DESC, p.id DESC';
  res.json(db.prepare(sql).all(...params));
});

app.post('/api/procedures', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const { employee_id, proc_type, amount_iqd, effective_date, title, notes } = req.body || {};
  if (!employee_id || !proc_type || !title) return res.status(400).json({ error: 'بيانات الإجراء غير مكتملة' });
  const info = db.prepare(`
    INSERT INTO procedures (company_id, employee_id, proc_type, amount_iqd, effective_date, title, notes, created_by)
    VALUES (?,?,?,?,?,?,?,?)
  `).run(req.companyId, Number(employee_id), proc_type, Number(amount_iqd || 0), effective_date || todayISO(), title.trim(), notes || '', req.user.id);
  res.status(201).json(db.prepare('SELECT * FROM procedures WHERE id = ?').get(info.lastInsertRowid));
});

app.delete('/api/procedures/:id', requireRole('company_admin', 'hr_manager'), (req, res) => {
  db.prepare('DELETE FROM procedures WHERE id = ? AND company_id = ?').run(req.params.id, req.companyId);
  res.json({ ok: true });
});

app.get('/api/payroll', (req, res) => {
  const monthKey = String(req.query.month || monthKeyOf(todayISO()));
  const run = db.prepare('SELECT * FROM payroll_runs WHERE company_id = ? AND month_key = ?').get(req.companyId, monthKey);
  if (!run) return res.json({ run: null, items: [], month_key: monthKey });
  const items = db.prepare(`
    SELECT pi.*, e.full_name, e.code AS emp_code, e.job_title, b.name AS branch_name, dp.name AS dept_name
    FROM payroll_items pi
    JOIN employees e ON e.id = pi.employee_id
    LEFT JOIN branches b ON b.id = e.branch_id
    LEFT JOIN departments dp ON dp.id = e.department_id
    WHERE pi.payroll_run_id = ? ${req.branchScope ? 'AND e.branch_id = ?' : ''}
    ORDER BY e.id ASC
  `).all(run.id, ...(req.branchScope ? [req.branchScope] : []));
  res.json({ run, items, month_key: monthKey });
});

app.post('/api/payroll/generate', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const monthKey = String(req.body?.month || monthKeyOf(todayISO()));
  try {
    const run = generatePayrollForMonth(req.companyId, monthKey, req.user.id);
    pushNotification(req.companyId, 'احتساب الرواتب', `تم احتساب كشف رواتب شهر ${monthKey} لعدد ${run.employee_count} موظف.`, 'success');
    res.json({ ok: true, run });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/payroll/:id/status', requireRole('company_admin'), (req, res) => {
  const { status } = req.body || {};
  if (!['approved', 'paid', 'draft'].includes(status)) return res.status(400).json({ error: 'حالة غير صالحة' });
  const run = db.prepare('SELECT * FROM payroll_runs WHERE id = ? AND company_id = ?').get(req.params.id, req.companyId);
  if (!run) return res.status(404).json({ error: 'كشف الرواتب غير موجود' });

  db.prepare(`UPDATE payroll_runs SET status = ?, approved_by = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(status, req.user.id, run.id);

  // If marked paid, automatically deduct advance installments!
  if (status === 'paid' && run.status !== 'paid') {
    const items = db.prepare('SELECT * FROM payroll_items WHERE payroll_run_id = ? AND advance_deduction_iqd > 0').all(run.id);
    for (const item of items) {
      let toDeduct = item.advance_deduction_iqd;
      const advs = db.prepare(`SELECT * FROM advances WHERE company_id = ? AND employee_id = ? AND status = 'active' AND remaining_iqd > 0 ORDER BY id ASC`).all(req.companyId, item.employee_id);
      for (const a of advs) {
        if (toDeduct <= 0) break;
        const pay = Math.min(toDeduct, a.monthly_installment_iqd, a.remaining_iqd);
        const rem = a.remaining_iqd - pay;
        db.prepare(`UPDATE advances SET paid_iqd = paid_iqd + ?, remaining_iqd = ?, status = ? WHERE id = ?`).run(pay, rem, rem <= 0 ? 'paid' : 'active', a.id);
        toDeduct -= pay;
      }
    }
  }
  res.json(db.prepare('SELECT * FROM payroll_runs WHERE id = ?').get(run.id));
});

app.get('/api/payroll/export', (req, res) => {
  const monthKey = String(req.query.month || monthKeyOf(todayISO()));
  const run = db.prepare('SELECT * FROM payroll_runs WHERE company_id = ? AND month_key = ?').get(req.companyId, monthKey);
  if (!run) return res.status(404).json({ error: 'لا يوجد كشف رواتب لهذا الشهر' });
  const rows = db.prepare(`
    SELECT e.code AS "الرمز", e.full_name AS "اسم الموظف", b.name AS "الفرع",
           pi.base_salary_iqd AS "الراتب الأساسي", pi.present_days AS "أيام الحضور",
           pi.absent_days AS "أيام الغياب", pi.late_minutes AS "دقائق التأخير",
           pi.overtime_pay_iqd AS "الإضافي", pi.bonus_iqd AS "المكافآت",
           pi.late_deduction_iqd AS "استقطاع التأخير", pi.absence_deduction_iqd AS "استقطاع الغياب",
           pi.penalty_iqd AS "الجزاءات", pi.advance_deduction_iqd AS "قسط السلفة",
           pi.net_salary_iqd AS "صافي الراتب (IQD)"
    FROM payroll_items pi
    JOIN employees e ON e.id = pi.employee_id
    LEFT JOIN branches b ON b.id = e.branch_id
    WHERE pi.payroll_run_id = ?
    ORDER BY e.id ASC
  `).all(run.id);
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, `رواتب ${monthKey}`);
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Disposition', `attachment; filename="payroll-${monthKey}.xlsx"`);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(buf);
});

// ════════════════════════════════════════════════════════════════
// 12. REPORTS (DAILY, MONTHLY, EMPLOYEE SUMMARY, DELAYS + EXCEL)
// ════════════════════════════════════════════════════════════════
app.get('/api/reports/monthly', (req, res) => {
  const monthKey = String(req.query.month || monthKeyOf(todayISO()));
  const start = `${monthKey}-01`;
  const end = `${monthKey}-${pad2(daysInMonth(monthKey))}`;
  const branchId = req.branchScope || (req.query.branch_id ? Number(req.query.branch_id) : null);

  const rows = db.prepare(`
    SELECT e.id, e.code, e.full_name, e.job_title, b.name AS branch_name, dp.name AS dept_name,
      SUM(CASE WHEN a.status IN ('present','late','missing_punch') THEN 1 ELSE 0 END) AS present_days,
      SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS late_days,
      SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent_days,
      SUM(CASE WHEN a.status = 'leave' THEN 1 ELSE 0 END) AS leave_days,
      COALESCE(SUM(a.worked_minutes), 0) AS worked_minutes,
      COALESCE(SUM(a.late_minutes), 0) AS late_minutes,
      COALESCE(SUM(a.early_leave_minutes), 0) AS early_minutes,
      COALESCE(SUM(a.overtime_minutes), 0) AS overtime_minutes
    FROM employees e
    LEFT JOIN branches b ON b.id = e.branch_id
    LEFT JOIN departments dp ON dp.id = e.department_id
    LEFT JOIN attendance_daily a ON a.employee_id = e.id AND a.work_date >= ? AND a.work_date <= ?
    WHERE e.company_id = ? AND e.status = 'active' ${branchId ? 'AND e.branch_id = ?' : ''}
    GROUP BY e.id
    ORDER BY e.id ASC
  `).all(start, end, req.companyId, ...(branchId ? [branchId] : []));

  res.json({ month: monthKey, rows });
});

app.get('/api/reports/employee/:id', (req, res) => {
  const monthKey = String(req.query.month || monthKeyOf(todayISO()));
  const start = `${monthKey}-01`;
  const end = `${monthKey}-${pad2(daysInMonth(monthKey))}`;

  const emp = db.prepare(`
    SELECT e.*, b.name AS branch_name, dp.name AS dept_name, s.name AS shift_name, s.start_time, s.end_time
    FROM employees e
    LEFT JOIN branches b ON b.id = e.branch_id
    LEFT JOIN departments dp ON dp.id = e.department_id
    LEFT JOIN shifts s ON s.id = e.shift_id
    WHERE e.id = ? AND e.company_id = ?
  `).get(req.params.id, req.companyId);
  if (!emp) return res.status(404).json({ error: 'الموظف غير موجود' });

  const daily = db.prepare(`
    SELECT * FROM attendance_daily
    WHERE company_id = ? AND employee_id = ? AND work_date >= ? AND work_date <= ?
    ORDER BY work_date DESC
  `).all(req.companyId, emp.id, start, end);

  const summary = daily.reduce((acc, r) => {
    if (['present', 'late', 'missing_punch'].includes(r.status)) acc.present_days++;
    if (r.status === 'late') acc.late_days++;
    if (r.status === 'absent') acc.absent_days++;
    if (r.status === 'leave') acc.leave_days++;
    acc.worked_minutes += Number(r.worked_minutes || 0);
    acc.late_minutes += Number(r.late_minutes || 0);
    acc.overtime_minutes += Number(r.overtime_minutes || 0);
    return acc;
  }, { present_days: 0, late_days: 0, absent_days: 0, leave_days: 0, worked_minutes: 0, late_minutes: 0, overtime_minutes: 0 });

  res.json({ employee: emp, month: monthKey, summary, daily });
});

app.get('/api/reports/export', (req, res) => {
  const monthKey = String(req.query.month || monthKeyOf(todayISO()));
  const start = `${monthKey}-01`;
  const end = `${monthKey}-${pad2(daysInMonth(monthKey))}`;
  const rows = db.prepare(`
    SELECT e.code AS "الرمز", e.full_name AS "اسم الموظف", b.name AS "الفرع", dp.name AS "القسم",
      SUM(CASE WHEN a.status IN ('present','late','missing_punch') THEN 1 ELSE 0 END) AS "أيام الحضور",
      SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS "أيام التأخير",
      SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS "أيام الغياب",
      SUM(CASE WHEN a.status = 'leave' THEN 1 ELSE 0 END) AS "أيام الإجازة",
      COALESCE(SUM(a.late_minutes), 0) AS "دقائق التأخير",
      COALESCE(SUM(a.overtime_minutes), 0) AS "دقائق الإضافي",
      ROUND(COALESCE(SUM(a.worked_minutes), 0) / 60.0, 1) AS "إجمالي الساعات"
    FROM employees e
    LEFT JOIN branches b ON b.id = e.branch_id
    LEFT JOIN departments dp ON dp.id = e.department_id
    LEFT JOIN attendance_daily a ON a.employee_id = e.id AND a.work_date >= ? AND a.work_date <= ?
    WHERE e.company_id = ? AND e.status = 'active'
    GROUP BY e.id
    ORDER BY e.id ASC
  `).all(start, end, req.companyId);

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, `حضور ${monthKey}`);
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Disposition', `attachment; filename="attendance-report-${monthKey}.xlsx"`);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(buf);
});

// ════════════════════════════════════════════════════════════════
// 13. USERS (RBAC), HOLIDAYS & NOTIFICATIONS
// ════════════════════════════════════════════════════════════════
app.get('/api/users', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const rows = db.prepare(`
    SELECT u.id, u.company_id, u.branch_id, u.username, u.full_name, u.email, u.role, u.is_active, u.last_login_at, b.name AS branch_name
    FROM users u
    LEFT JOIN branches b ON b.id = u.branch_id
    WHERE u.company_id = ?
    ORDER BY u.id ASC
  `).all(req.companyId);
  res.json(rows);
});

app.post('/api/users', requireRole('company_admin'), (req, res) => {
  const { username, full_name, email, password, role, branch_id } = req.body || {};
  if (!username || !full_name || !password || String(password).length < 6) {
    return res.status(400).json({ error: 'اسم المستخدم والاسم الكامل وكلمة المرور (6 أحرف+) مطلوبة' });
  }
  const allowedRoles = req.user.role === 'super_admin'
    ? ['super_admin', 'company_admin', 'hr_manager', 'branch_manager']
    : ['company_admin', 'hr_manager', 'branch_manager'];
  const finalRole = allowedRoles.includes(role) ? role : 'hr_manager';
  try {
    const info = db.prepare(`
      INSERT INTO users (company_id, branch_id, username, full_name, email, password_hash, role)
      VALUES (?,?,?,?,?,?,?)
    `).run(req.companyId, finalRole === 'branch_manager' ? (branch_id || null) : null, username.trim(), full_name.trim(), email || '', hashPassword(password), finalRole);
    res.status(201).json(db.prepare('SELECT id, username, full_name, email, role, branch_id, is_active FROM users WHERE id = ?').get(info.lastInsertRowid));
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) {
      return res.status(409).json({ error: 'اسم المستخدم مسجل مسبقاً' });
    }
    throw err;
  }
});

app.put('/api/users/:id/toggle', requireRole('company_admin'), (req, res) => {
  const target = db.prepare('SELECT * FROM users WHERE id = ? AND company_id = ?').get(req.params.id, req.companyId);
  if (!target) return res.status(404).json({ error: 'المستخدم غير موجود' });
  if (target.id === req.user.id) return res.status(400).json({ error: 'لا يمكنك تعطيل حسابك الحالي' });
  db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(target.is_active ? 0 : 1, target.id);
  res.json({ ok: true, is_active: !target.is_active });
});

app.get('/api/holidays', (req, res) => {
  res.json(db.prepare('SELECT * FROM holidays WHERE company_id = ? ORDER BY holiday_date ASC').all(req.companyId));
});

app.post('/api/holidays', requireRole('company_admin', 'hr_manager'), (req, res) => {
  const { name, holiday_date } = req.body || {};
  if (!name || !holiday_date) return res.status(400).json({ error: 'اسم العطلة والتاريخ مطلوبان' });
  db.prepare('INSERT OR REPLACE INTO holidays (company_id, name, holiday_date) VALUES (?,?,?)').run(req.companyId, name.trim(), holiday_date);
  res.status(201).json({ ok: true });
});

app.delete('/api/holidays/:id', requireRole('company_admin', 'hr_manager'), (req, res) => {
  db.prepare('DELETE FROM holidays WHERE id = ? AND company_id = ?').run(req.params.id, req.companyId);
  res.json({ ok: true });
});

app.get('/api/notifications', (req, res) => {
  res.json(db.prepare('SELECT * FROM notifications WHERE company_id = ? ORDER BY id DESC LIMIT 20').all(req.companyId));
});

app.post('/api/notifications/read-all', (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE company_id = ?').run(req.companyId);
  res.json({ ok: true });
});

// SPA Fallback
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'المسار غير موجود' });
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 منصة دَوامي (Dawami HR) تعمل على: http://localhost:${PORT}`);
});
