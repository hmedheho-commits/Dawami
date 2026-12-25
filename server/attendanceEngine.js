import { db, transaction } from './db.js';

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function monthKeyOf(dateStr) {
  return String(dateStr).slice(0, 7);
}

export function parseTimeToMinutes(timeStr) {
  if (!timeStr) return null;
  const [h, m] = String(timeStr).split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

export function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function dayOfWeekUTC(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
}

export function daysInMonth(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function extractTimeHM(dateTimeStr) {
  if (!dateTimeStr) return null;
  const s = String(dateTimeStr).replace('T', ' ');
  const timePart = s.split(' ')[1];
  if (!timePart) return null;
  return timePart.slice(0, 5);
}

export function getEffectiveShiftForEmployee(companyId, employee, dateStr) {
  const sched = db.prepare(`
    SELECT * FROM shift_schedules
    WHERE company_id = ? AND employee_id = ? AND work_date = ?
  `).get(companyId, employee.id, dateStr);

  if (sched) {
    if (sched.is_day_off) return { isDayOff: true, shift: null };
    if (sched.shift_id) {
      const shift = db.prepare('SELECT * FROM shifts WHERE id = ? AND company_id = ?').get(sched.shift_id, companyId);
      if (shift) return { isDayOff: false, shift };
    }
  }

  let shift = employee.shift_id
    ? db.prepare('SELECT * FROM shifts WHERE id = ? AND company_id = ?').get(employee.shift_id, companyId)
    : null;
  if (!shift) {
    shift = db.prepare('SELECT * FROM shifts WHERE company_id = ? AND is_default = 1 LIMIT 1').get(companyId)
      || db.prepare('SELECT * FROM shifts WHERE company_id = ? LIMIT 1').get(companyId);
  }
  if (!shift) return { isDayOff: false, shift: null };

  let workDays = [0, 1, 2, 3, 4, 6]; // Sun-Thu + Sat (Friday off in Iraq)
  try {
    const parsed = JSON.parse(shift.work_days_json || '[]');
    if (Array.isArray(parsed) && parsed.length) workDays = parsed;
  } catch { /* default */ }

  const dow = dayOfWeekUTC(dateStr);
  if (!workDays.includes(dow)) {
    return { isDayOff: true, shift };
  }
  return { isDayOff: false, shift };
}

export function computeDailyForEmployee(companyId, employee, dateStr, { preserveManual = true } = {}) {
  const existing = db.prepare(`
    SELECT * FROM attendance_daily
    WHERE company_id = ? AND employee_id = ? AND work_date = ?
  `).get(companyId, employee.id, dateStr);

  if (preserveManual && existing && existing.is_manual_override) {
    return existing;
  }

  // Check company holiday
  const holiday = db.prepare(`
    SELECT * FROM holidays WHERE company_id = ? AND holiday_date = ?
  `).get(companyId, dateStr);

  // Check approved full-day leave
  const leave = db.prepare(`
    SELECT * FROM leaves
    WHERE company_id = ? AND employee_id = ? AND status = 'approved'
      AND leave_type != 'hourly'
      AND start_date <= ? AND end_date >= ?
    LIMIT 1
  `).get(companyId, employee.id, dateStr, dateStr);

  // Check approved hourly permission leave
  const hourlyLeave = db.prepare(`
    SELECT * FROM leaves
    WHERE company_id = ? AND employee_id = ? AND status = 'approved'
      AND leave_type = 'hourly'
      AND start_date <= ? AND end_date >= ?
    LIMIT 1
  `).get(companyId, employee.id, dateStr, dateStr);

  const { isDayOff, shift } = getEffectiveShiftForEmployee(companyId, employee, dateStr);

  // Fetch punches for the day (or overnight window if crosses_midnight)
  let logs;
  if (shift && shift.crosses_midnight) {
    const nextDate = addDays(dateStr, 1);
    logs = db.prepare(`
      SELECT * FROM attendance_logs
      WHERE company_id = ? AND employee_id = ?
        AND punch_time >= ? AND punch_time <= ?
      ORDER BY punch_time ASC
    `).all(companyId, employee.id, `${dateStr} 12:00:00`, `${nextDate} 11:59:59`);
  } else {
    logs = db.prepare(`
      SELECT * FROM attendance_logs
      WHERE company_id = ? AND employee_id = ?
        AND substr(punch_time, 1, 10) = ?
      ORDER BY punch_time ASC
    `).all(companyId, employee.id, dateStr);
  }

  let expectedIn = shift ? shift.start_time : '08:00';
  let expectedOut = shift ? shift.end_time : '16:00';
  let firstIn = null;
  let lastOut = null;
  let workedMinutes = 0;
  let lateMinutes = 0;
  let earlyLeaveMinutes = 0;
  let overtimeMinutes = 0;
  let status = 'absent';
  let note = '';

  const today = todayISO();

  if (logs.length === 0) {
    if (holiday) {
      status = 'holiday';
      note = `عطلة رسمية: ${holiday.name}`;
    } else if (leave) {
      status = 'leave';
      const names = { annual: 'إجازة سنوية', sick: 'إجازة مرضية', emergency: 'إجازة طارئة', unpaid: 'إجازة بدون راتب' };
      note = names[leave.leave_type] || 'إجازة معتمدة';
    } else if (isDayOff) {
      status = 'holiday';
      note = 'عطلة أسبوعية';
    } else if (dateStr > today) {
      status = 'holiday';
      note = 'يوم قادم';
    } else {
      status = 'absent';
    }
  } else {
    firstIn = logs[0].punch_time;
    const firstDt = new Date(firstIn.replace(' ', 'T'));

    if (logs.length >= 2) {
      lastOut = logs[logs.length - 1].punch_time;
      const lastDt = new Date(lastOut.replace(' ', 'T'));
      workedMinutes = Math.max(0, Math.round((lastDt - firstDt) / 60000));
    }

    const expInMin = parseTimeToMinutes(expectedIn) ?? 480;
    const expOutMin = parseTimeToMinutes(expectedOut) ?? 960;
    const graceLate = shift ? Number(shift.grace_late_min || 0) : 15;
    const graceEarly = shift ? Number(shift.grace_early_min || 0) : 10;
    const otAfter = shift ? Number(shift.overtime_after_min || 30) : 30;
    const hourlyExcuseMin = hourlyLeave ? Math.round(Number(hourlyLeave.hours || 0) * 60) : 0;

    // Reference expected in/out datetimes
    const expInDt = new Date(`${dateStr}T${expectedIn}:00`);
    const expOutDate = shift && shift.crosses_midnight ? addDays(dateStr, 1) : dateStr;
    const expOutDt = new Date(`${expOutDate}T${expectedOut}:00`);

    if (holiday || isDayOff) {
      // Worked on holiday/weekend counts as overtime!
      status = 'present';
      overtimeMinutes = workedMinutes;
      note = holiday ? `عمل في عطلة رسمية (${holiday.name})` : 'عمل في عطلة أسبوعية';
    } else {
      const diffInMin = Math.round((firstDt - expInDt) / 60000);
      if (diffInMin > graceLate + hourlyExcuseMin) {
        lateMinutes = Math.max(0, diffInMin - hourlyExcuseMin);
      }

      if (lastOut) {
        const lastDt = new Date(lastOut.replace(' ', 'T'));
        const diffOutMin = Math.round((expOutDt - lastDt) / 60000);
        if (diffOutMin > graceEarly + hourlyExcuseMin) {
          earlyLeaveMinutes = Math.max(0, diffOutMin - hourlyExcuseMin);
        }
        const extraMin = Math.round((lastDt - expOutDt) / 60000);
        if (extraMin >= otAfter) {
          overtimeMinutes = extraMin;
        }
        status = lateMinutes > 0 ? 'late' : 'present';
      } else {
        // Only one punch
        if (dateStr < today) {
          status = 'missing_punch';
          note = 'بصمة انصراف مفقودة';
        } else {
          status = lateMinutes > 0 ? 'late' : 'present';
        }
      }
      if (hourlyLeave) {
        note = `${note ? note + ' • ' : ''}إجازة زمنية (${hourlyLeave.hours} س)`;
      }
    }
    void expInMin;
    void expOutMin;
  }

  db.prepare(`
    INSERT INTO attendance_daily (
      company_id, employee_id, work_date, shift_id, expected_in, expected_out,
      first_in, last_out, worked_minutes, late_minutes, early_leave_minutes,
      overtime_minutes, status, is_manual_override, note, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, datetime('now'))
    ON CONFLICT(company_id, employee_id, work_date) DO UPDATE SET
      shift_id = excluded.shift_id,
      expected_in = excluded.expected_in,
      expected_out = excluded.expected_out,
      first_in = excluded.first_in,
      last_out = excluded.last_out,
      worked_minutes = excluded.worked_minutes,
      late_minutes = excluded.late_minutes,
      early_leave_minutes = excluded.early_leave_minutes,
      overtime_minutes = excluded.overtime_minutes,
      status = excluded.status,
      is_manual_override = 0,
      note = excluded.note,
      updated_at = datetime('now')
  `).run(
    companyId, employee.id, dateStr, shift ? shift.id : null,
    expectedIn, expectedOut, firstIn, lastOut,
    workedMinutes, lateMinutes, earlyLeaveMinutes, overtimeMinutes,
    status, note
  );

  return db.prepare(`
    SELECT * FROM attendance_daily
    WHERE company_id = ? AND employee_id = ? AND work_date = ?
  `).get(companyId, employee.id, dateStr);
}

export function recomputeRangeForCompany(companyId, startDate, endDate) {
  const employees = db.prepare(`
    SELECT * FROM employees WHERE company_id = ? AND status = 'active'
  `).all(companyId);

  return transaction(() => {
    let cur = startDate;
    let count = 0;
    while (cur <= endDate) {
      for (const emp of employees) {
        computeDailyForEmployee(companyId, emp, cur);
        count++;
      }
      cur = addDays(cur, 1);
    }
    return count;
  });
}

export function generatePayrollForMonth(companyId, monthKey, userId) {
  const totalDays = daysInMonth(monthKey);
  const startDate = `${monthKey}-01`;
  const endDate = `${monthKey}-${pad2(totalDays)}`;

  const employees = db.prepare(`
    SELECT e.*, s.overtime_multiplier
    FROM employees e
    LEFT JOIN shifts s ON s.id = e.shift_id
    WHERE e.company_id = ? AND e.status = 'active'
    ORDER BY e.id ASC
  `).all(companyId);

  return transaction(() => {
    // Upsert payroll run
    db.prepare(`
      INSERT INTO payroll_runs (company_id, month_key, status, approved_by, updated_at)
      VALUES (?, ?, 'draft', ?, datetime('now'))
      ON CONFLICT(company_id, month_key) DO UPDATE SET updated_at = datetime('now')
    `).run(companyId, monthKey, userId || null);

    const run = db.prepare(`
      SELECT * FROM payroll_runs WHERE company_id = ? AND month_key = ?
    `).get(companyId, monthKey);

    if (run.status === 'paid') {
      throw new Error('هذا الكشف تم صرفه بالفعل ولا يمكن إعادة احتسابه');
    }

    db.prepare('DELETE FROM payroll_items WHERE payroll_run_id = ?').run(run.id);

    let totalGross = 0;
    let totalDeductions = 0;
    let totalNet = 0;

    for (const emp of employees) {
      const dailyRows = db.prepare(`
        SELECT * FROM attendance_daily
        WHERE company_id = ? AND employee_id = ? AND work_date >= ? AND work_date <= ?
      `).all(companyId, emp.id, startDate, endDate);

      let presentDays = 0;
      let absentDays = 0;
      let leaveDays = 0;
      let lateMinutes = 0;
      let earlyMinutes = 0;
      let overtimeMinutes = 0;

      for (const row of dailyRows) {
        if (row.status === 'present' || row.status === 'late' || row.status === 'missing_punch') presentDays++;
        else if (row.status === 'absent') absentDays++;
        else if (row.status === 'leave') leaveDays++;
        lateMinutes += Number(row.late_minutes || 0);
        earlyMinutes += Number(row.early_leave_minutes || 0);
        overtimeMinutes += Number(row.overtime_minutes || 0);
      }

      const baseSalary = Number(emp.base_salary_iqd || 0);
      const dailyHours = Number(emp.daily_hours || 8);
      const dayRate = baseSalary / 30;
      const minuteRate = dayRate / (dailyHours * 60);
      const otMult = Number(emp.overtime_multiplier || 1.5);

      const overtimePay = Math.round((overtimeMinutes * minuteRate * otMult) / 250) * 250;
      const lateDeduction = Math.round(((lateMinutes + earlyMinutes) * minuteRate) / 250) * 250;
      const absenceDeduction = Math.round((absentDays * dayRate) / 250) * 250;

      // Procedures for this month
      const procs = db.prepare(`
        SELECT proc_type, COALESCE(SUM(amount_iqd), 0) AS total
        FROM procedures
        WHERE company_id = ? AND employee_id = ?
          AND substr(effective_date, 1, 7) = ?
        GROUP BY proc_type
      `).all(companyId, emp.id, monthKey);

      let bonusIqd = 0;
      let penaltyIqd = 0;
      for (const p of procs) {
        if (p.proc_type === 'bonus') bonusIqd += Number(p.total);
        if (p.proc_type === 'deduction' || p.proc_type === 'penalty') penaltyIqd += Number(p.total);
      }

      // Active advances scheduled installment
      const advRow = db.prepare(`
        SELECT COALESCE(SUM(MIN(monthly_installment_iqd, remaining_iqd)), 0) AS total
        FROM advances
        WHERE company_id = ? AND employee_id = ? AND status = 'active' AND remaining_iqd > 0
      `).get(companyId, emp.id);
      const advanceDeduction = Number(advRow?.total || 0);

      const gross = baseSalary + overtimePay + bonusIqd;
      const ded = lateDeduction + absenceDeduction + penaltyIqd + advanceDeduction;
      const net = Math.max(0, gross - ded);

      totalGross += gross;
      totalDeductions += ded;
      totalNet += net;

      db.prepare(`
        INSERT INTO payroll_items (
          company_id, payroll_run_id, employee_id, base_salary_iqd, work_days,
          present_days, absent_days, leave_days, late_minutes, early_minutes,
          overtime_minutes, overtime_pay_iqd, bonus_iqd, late_deduction_iqd,
          absence_deduction_iqd, penalty_iqd, advance_deduction_iqd, net_salary_iqd
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        companyId, run.id, emp.id, baseSalary, totalDays,
        presentDays, absentDays, leaveDays, lateMinutes, earlyMinutes,
        overtimeMinutes, overtimePay, bonusIqd, lateDeduction,
        absenceDeduction, penaltyIqd, advanceDeduction, net
      );
    }

    db.prepare(`
      UPDATE payroll_runs
      SET total_gross_iqd = ?, total_deductions_iqd = ?, total_net_iqd = ?,
          employee_count = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(totalGross, totalDeductions, totalNet, employees.length, run.id);

    return db.prepare('SELECT * FROM payroll_runs WHERE id = ?').get(run.id);
  });
}
