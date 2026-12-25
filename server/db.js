import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = process.env.DB_PATH || path.join(dataDir, 'dawami.db');
export const db = new DatabaseSync(dbPath);

// Enable WAL and foreign keys
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

export function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
}

export function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS companies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      city TEXT DEFAULT 'بغداد',
      phone TEXT DEFAULT '',
      email TEXT DEFAULT '',
      currency TEXT DEFAULT 'IQD',
      plan TEXT DEFAULT 'enterprise',
      max_employees INTEGER DEFAULT 500,
      is_active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS branches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      city TEXT DEFAULT 'بغداد',
      address TEXT DEFAULT '',
      capacity INTEGER DEFAULT 50,
      manager_name TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS departments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      capacity INTEGER DEFAULT 25,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS shifts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'fixed' CHECK(type IN ('fixed', 'variable')),
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      crosses_midnight INTEGER DEFAULT 0,
      grace_late_min INTEGER DEFAULT 15,
      grace_early_min INTEGER DEFAULT 10,
      overtime_after_min INTEGER DEFAULT 30,
      overtime_multiplier REAL DEFAULT 1.5,
      work_days_json TEXT DEFAULT '[0,1,2,3,4,6]',
      color TEXT DEFAULT '#0f766e',
      is_default INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
      department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
      shift_id INTEGER REFERENCES shifts(id) ON DELETE SET NULL,
      code TEXT NOT NULL,
      device_user_id TEXT NOT NULL,
      full_name TEXT NOT NULL,
      job_title TEXT DEFAULT '',
      gender TEXT DEFAULT 'male',
      phone TEXT DEFAULT '',
      email TEXT DEFAULT '',
      national_id TEXT DEFAULT '',
      hire_date TEXT DEFAULT '',
      base_salary_iqd INTEGER DEFAULT 0,
      daily_hours REAL DEFAULT 8,
      status TEXT DEFAULT 'active' CHECK(status IN ('active', 'inactive', 'terminated')),
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(company_id, code),
      UNIQUE(company_id, device_user_id)
    );

    CREATE TABLE IF NOT EXISTS shift_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      shift_id INTEGER REFERENCES shifts(id) ON DELETE SET NULL,
      work_date TEXT NOT NULL,
      is_day_off INTEGER DEFAULT 0,
      notes TEXT DEFAULT '',
      UNIQUE(company_id, employee_id, work_date)
    );

    CREATE TABLE IF NOT EXISTS devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      brand TEXT NOT NULL DEFAULT 'TIMY' CHECK(brand IN ('TIMY', 'ZKTeco', 'Mobile')),
      model TEXT DEFAULT 'TM-AI24',
      serial_number TEXT NOT NULL UNIQUE,
      ip_address TEXT DEFAULT '192.168.1.201',
      port INTEGER DEFAULT 4370,
      protocol TEXT DEFAULT 'ADMS' CHECK(protocol IN ('ADMS', 'TCP', 'API', 'GPS')),
      api_key TEXT NOT NULL,
      status TEXT DEFAULT 'online' CHECK(status IN ('online', 'offline')),
      last_sync_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS attendance_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      device_user_id TEXT NOT NULL,
      punch_time TEXT NOT NULL,
      punch_type TEXT DEFAULT 'auto' CHECK(punch_type IN ('check_in', 'check_out', 'auto')),
      verify_mode TEXT DEFAULT 'face' CHECK(verify_mode IN ('face', 'fingerprint', 'card', 'qr', 'manual', 'mobile')),
      source TEXT DEFAULT 'device' CHECK(source IN ('device', 'adms', 'simulation', 'manual')),
      raw_payload TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_logs_company_time ON attendance_logs(company_id, punch_time);
    CREATE INDEX IF NOT EXISTS idx_logs_emp_time ON attendance_logs(employee_id, punch_time);

    CREATE TABLE IF NOT EXISTS attendance_daily (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      work_date TEXT NOT NULL,
      shift_id INTEGER REFERENCES shifts(id) ON DELETE SET NULL,
      expected_in TEXT,
      expected_out TEXT,
      first_in TEXT,
      last_out TEXT,
      worked_minutes INTEGER DEFAULT 0,
      late_minutes INTEGER DEFAULT 0,
      early_leave_minutes INTEGER DEFAULT 0,
      overtime_minutes INTEGER DEFAULT 0,
      status TEXT DEFAULT 'absent' CHECK(status IN ('present', 'late', 'absent', 'leave', 'holiday', 'missing_punch')),
      is_manual_override INTEGER DEFAULT 0,
      note TEXT DEFAULT '',
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE(company_id, employee_id, work_date)
    );

    CREATE INDEX IF NOT EXISTS idx_daily_company_date ON attendance_daily(company_id, work_date);

    CREATE TABLE IF NOT EXISTS leaves (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      leave_type TEXT NOT NULL CHECK(leave_type IN ('annual', 'sick', 'emergency', 'unpaid', 'hourly')),
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      hours REAL DEFAULT 0,
      reason TEXT DEFAULT '',
      status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
      approved_by INTEGER,
      decision_note TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS advances (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      amount_iqd INTEGER NOT NULL,
      monthly_installment_iqd INTEGER NOT NULL,
      paid_iqd INTEGER DEFAULT 0,
      remaining_iqd INTEGER NOT NULL,
      request_date TEXT NOT NULL,
      reason TEXT DEFAULT '',
      status TEXT DEFAULT 'active' CHECK(status IN ('active', 'paid', 'paused')),
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS procedures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      proc_type TEXT NOT NULL CHECK(proc_type IN ('bonus', 'deduction', 'penalty', 'warning', 'commendation')),
      amount_iqd INTEGER DEFAULT 0,
      effective_date TEXT NOT NULL,
      title TEXT NOT NULL,
      notes TEXT DEFAULT '',
      created_by INTEGER,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payroll_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      month_key TEXT NOT NULL,
      status TEXT DEFAULT 'draft' CHECK(status IN ('draft', 'approved', 'paid')),
      total_gross_iqd INTEGER DEFAULT 0,
      total_deductions_iqd INTEGER DEFAULT 0,
      total_net_iqd INTEGER DEFAULT 0,
      employee_count INTEGER DEFAULT 0,
      approved_by INTEGER,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE(company_id, month_key)
    );

    CREATE TABLE IF NOT EXISTS payroll_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      payroll_run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      base_salary_iqd INTEGER DEFAULT 0,
      work_days INTEGER DEFAULT 0,
      present_days INTEGER DEFAULT 0,
      absent_days INTEGER DEFAULT 0,
      leave_days INTEGER DEFAULT 0,
      late_minutes INTEGER DEFAULT 0,
      early_minutes INTEGER DEFAULT 0,
      overtime_minutes INTEGER DEFAULT 0,
      overtime_pay_iqd INTEGER DEFAULT 0,
      bonus_iqd INTEGER DEFAULT 0,
      late_deduction_iqd INTEGER DEFAULT 0,
      absence_deduction_iqd INTEGER DEFAULT 0,
      penalty_iqd INTEGER DEFAULT 0,
      advance_deduction_iqd INTEGER DEFAULT 0,
      net_salary_iqd INTEGER DEFAULT 0,
      notes TEXT DEFAULT '',
      UNIQUE(payroll_run_id, employee_id)
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
      username TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      email TEXT DEFAULT '',
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'hr_manager' CHECK(role IN ('super_admin', 'company_admin', 'hr_manager', 'branch_manager')),
      is_active INTEGER DEFAULT 1,
      last_login_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS holidays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      holiday_date TEXT NOT NULL,
      UNIQUE(company_id, holiday_date)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      level TEXT DEFAULT 'info' CHECK(level IN ('info', 'warn', 'error', 'success')),
      is_read INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);
}

export function generateApiKey(prefix = 'dwm') {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = `${prefix}_`;
  for (let i = 0; i < 24; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}
