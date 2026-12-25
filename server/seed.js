import { db, initSchema, generateApiKey, transaction } from './db.js';
import { hashPassword } from './auth.js';
import { addDays, dayOfWeekUTC, monthKeyOf, pad2, todayISO, recomputeRangeForCompany, generatePayrollForMonth } from './attendanceEngine.js';

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

export function seedIfEmpty({ force = false } = {}) {
  initSchema();
  const count = db.prepare('SELECT COUNT(*) AS c FROM companies').get().c;
  if (count > 0 && !force) return false;

  if (force) {
    db.exec(`
      DELETE FROM payroll_items;
      DELETE FROM payroll_runs;
      DELETE FROM notifications;
      DELETE FROM holidays;
      DELETE FROM procedures;
      DELETE FROM advances;
      DELETE FROM leaves;
      DELETE FROM attendance_daily;
      DELETE FROM attendance_logs;
      DELETE FROM shift_schedules;
      DELETE FROM devices;
      DELETE FROM employees;
      DELETE FROM shifts;
      DELETE FROM departments;
      DELETE FROM branches;
      DELETE FROM users;
      DELETE FROM companies;
    `);
  }

  const today = todayISO();
  const currentMonth = monthKeyOf(today);

  transaction(() => {
    // ── Company 1: شركة دجلة للتجارة العامة ──
    const c1 = db.prepare(`
      INSERT INTO companies (name, code, city, phone, email, currency, plan, max_employees)
      VALUES (?, ?, ?, ?, ?, 'IQD', 'enterprise', 500)
    `).run('شركة دجلة للتجارة العامة', 'DIJLA-01', 'بغداد', '07701234567', 'hr@dijla-trade.iq').lastInsertRowid;

    // Branches
    const bKarrada = db.prepare(`INSERT INTO branches (company_id, name, city, address, capacity, manager_name, phone) VALUES (?,?,?,?,?,?,?)`)
      .run(c1, 'الفرع الرئيسي - الكرادة', 'بغداد', 'شارع 62 - الكرادة داخل', 60, 'علي حسين الكناني', '07701112233').lastInsertRowid;
    const bBasra = db.prepare(`INSERT INTO branches (company_id, name, city, address, capacity, manager_name, phone) VALUES (?,?,?,?,?,?,?)`)
      .run(c1, 'فرع البصرة', 'البصرة', 'العشار - شارع الكويت', 35, 'حسن جاسم العبادي', '07802223344').lastInsertRowid;
    const bErbil = db.prepare(`INSERT INTO branches (company_id, name, city, address, capacity, manager_name, phone) VALUES (?,?,?,?,?,?,?)`)
      .run(c1, 'فرع أربيل', 'أربيل', 'شارع 60 متري - حي الإمباير', 30, 'آزاد محمد بارزاني', '07503334455').lastInsertRowid;

    // Departments
    const dAdmin = db.prepare(`INSERT INTO departments (company_id, branch_id, name, capacity) VALUES (?,?,?,?)`)
      .run(c1, bKarrada, 'الإدارة العامة', 15).lastInsertRowid;
    const dIT = db.prepare(`INSERT INTO departments (company_id, branch_id, name, capacity) VALUES (?,?,?,?)`)
      .run(c1, bKarrada, 'تقنية المعلومات', 12).lastInsertRowid;
    const dSales = db.prepare(`INSERT INTO departments (company_id, branch_id, name, capacity) VALUES (?,?,?,?)`)
      .run(c1, bKarrada, 'المبيعات والتسويق', 25).lastInsertRowid;
    const dAcc = db.prepare(`INSERT INTO departments (company_id, branch_id, name, capacity) VALUES (?,?,?,?)`)
      .run(c1, bBasra, 'الحسابات والمالية', 12).lastInsertRowid;
    const dLogistics = db.prepare(`INSERT INTO departments (company_id, branch_id, name, capacity) VALUES (?,?,?,?)`)
      .run(c1, bErbil, 'المخازن واللوجستيات', 20).lastInsertRowid;

    // Shifts (Iraqi workweek: Sun–Thu + Sat = [0,1,2,3,4,6], Friday=5 off)
    const sMorning = db.prepare(`
      INSERT INTO shifts (company_id, name, type, start_time, end_time, crosses_midnight, grace_late_min, grace_early_min, overtime_after_min, overtime_multiplier, work_days_json, color, is_default)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(c1, 'الشفت الصباحي الثابت', 'fixed', '08:00', '16:00', 0, 15, 10, 30, 1.5, '[0,1,2,3,4,6]', '#0f766e', 1).lastInsertRowid;
    const sEvening = db.prepare(`
      INSERT INTO shifts (company_id, name, type, start_time, end_time, crosses_midnight, grace_late_min, grace_early_min, overtime_after_min, overtime_multiplier, work_days_json, color, is_default)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(c1, 'الشفت المسائي الثابت', 'fixed', '14:00', '22:00', 0, 15, 10, 30, 1.5, '[0,1,2,3,4,6]', '#0369a1', 0).lastInsertRowid;
    const sNight = db.prepare(`
      INSERT INTO shifts (company_id, name, type, start_time, end_time, crosses_midnight, grace_late_min, grace_early_min, overtime_after_min, overtime_multiplier, work_days_json, color, is_default)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(c1, 'مناوبة ليلية متغيرة', 'variable', '22:00', '06:00', 1, 20, 15, 30, 1.75, '[0,1,2,3,4,5,6]', '#475569', 0).lastInsertRowid;
    const sAdmin = db.prepare(`
      INSERT INTO shifts (company_id, name, type, start_time, end_time, crosses_midnight, grace_late_min, grace_early_min, overtime_after_min, overtime_multiplier, work_days_json, color, is_default)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(c1, 'دوام الإدارة (أحد-خميس)', 'fixed', '09:00', '17:00', 0, 20, 15, 30, 1.5, '[0,1,2,3,4]', '#047857', 0).lastInsertRowid;

    // Devices
    const devKarrada = db.prepare(`
      INSERT INTO devices (company_id, branch_id, name, brand, model, serial_number, ip_address, port, protocol, api_key, status, last_sync_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,datetime('now'))
    `).run(c1, bKarrada, 'بوابة الكرادة الرئيسية', 'TIMY', 'TM-AI24', 'TMY-BGW-2026-001', '192.168.10.101', 4370, 'ADMS', generateApiKey('tmy'), 'online').lastInsertRowid;
    const devBasra = db.prepare(`
      INSERT INTO devices (company_id, branch_id, name, brand, model, serial_number, ip_address, port, protocol, api_key, status, last_sync_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,datetime('now'))
    `).run(c1, bBasra, 'جهاز بصمة فرع البصرة', 'ZKTeco', 'SpeedFace-V5L', 'ZK-BSR-2026-002', '192.168.20.102', 4370, 'ADMS', generateApiKey('zkt'), 'online').lastInsertRowid;
    const devErbil = db.prepare(`
      INSERT INTO devices (company_id, branch_id, name, brand, model, serial_number, ip_address, port, protocol, api_key, status, last_sync_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,datetime('now', '-2 hours'))
    `).run(c1, bErbil, 'جهاز وجه فرع أربيل', 'TIMY', 'TM-AI08', 'TMY-EBL-2026-003', '192.168.30.103', 4370, 'ADMS', generateApiKey('tmy'), 'online').lastInsertRowid;

    // Employees
    const empDefs = [
      ['EMP-001', '101', 'علي حسين الكناني', 'مدير عام', 'male', bKarrada, dAdmin, sAdmin, 2400000, '07701112233'],
      ['EMP-002', '102', 'نور الهدى محمد', 'مديرة موارد بشرية', 'female', bKarrada, dAdmin, sAdmin, 1650000, '07701112244'],
      ['EMP-003', '103', 'أحمد كريم الدليمي', 'مهندس برمجيات أول', 'male', bKarrada, dIT, sMorning, 1950000, '07712345601'],
      ['EMP-004', '104', 'زهراء عادل الشمري', 'محللة نظم', 'female', bKarrada, dIT, sMorning, 1500000, '07712345602'],
      ['EMP-005', '105', 'مصطفى قاسم الجبوري', 'مدير مبيعات', 'male', bKarrada, dSales, sMorning, 1750000, '07801234503'],
      ['EMP-006', '106', 'فاطمة عبد الله الربيعي', 'منسقة تسويق رقمي', 'female', bKarrada, dSales, sMorning, 1100000, '07709876504'],
      ['EMP-007', '107', 'عمر طارق العاني', 'مندوب مبيعات أول', 'male', bKarrada, dSales, sEvening, 950000, '07501122305'],
      ['EMP-008', '108', 'سجاد مهدي الخفاجي', 'مسؤول دعم فني', 'male', bKarrada, dIT, sEvening, 1050000, '07713344506'],
      ['EMP-009', '109', 'مريم صالح التميمي', 'محاسبة رواتب', 'female', bKarrada, dAcc, sAdmin, 1250000, '07804455607'],
      ['EMP-010', '110', 'حيدر فاضل الموسوي', 'حارس أمن ليلي', 'male', bKarrada, dAdmin, sNight, 750000, '07715566708'],
      ['EMP-011', '201', 'حسن جاسم العبادي', 'مدير فرع البصرة', 'male', bBasra, dAdmin, sAdmin, 1850000, '07802223344'],
      ['EMP-012', '202', 'رقية سامي البصري', 'محاسبة أولى', 'female', bBasra, dAcc, sMorning, 1300000, '07806677809'],
      ['EMP-013', '203', 'ياسر عبدالرضا المياحي', 'مندوب مبيعات', 'male', bBasra, dSales, sMorning, 900000, '07727788910'],
      ['EMP-014', '204', 'كرار نهاد السعدون', 'أمين مخزن', 'male', bBasra, dLogistics, sEvening, 850000, '07818899011'],
      ['EMP-015', '301', 'آزاد محمد بارزاني', 'مدير فرع أربيل', 'male', bErbil, dAdmin, sAdmin, 1850000, '07503334455'],
      ['EMP-016', '302', 'شيلان حسن كاكائي', 'منسقة مبيعات', 'female', bErbil, dSales, sMorning, 1050000, '07504455612'],
      ['EMP-017', '303', 'كاروان عمر طالباني', 'مشرف لوجستيات', 'male', bErbil, dLogistics, sMorning, 1200000, '07505566713'],
      ['EMP-018', '304', 'هيثم نوري الزبيدي', 'سائق توزيع', 'male', bErbil, dLogistics, sMorning, 700000, '07706677814'],
    ];

    const empRows = [];
    for (const [code, devUid, name, title, gender, branchId, deptId, shiftId, salary, phone] of empDefs) {
      const id = db.prepare(`
        INSERT INTO employees (company_id, branch_id, department_id, shift_id, code, device_user_id, full_name, job_title, gender, phone, email, hire_date, base_salary_iqd, daily_hours, status)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'active')
      `).run(c1, branchId, deptId, shiftId, code, devUid, name, title, gender, phone, `${code.toLowerCase()}@dijla-trade.iq`, '2024-03-15', salary, 8).lastInsertRowid;
      empRows.push({ id, code, devUid, name, branchId, shiftId });
    }

    // Users
    const pw = hashPassword('Admin@123');
    db.prepare(`INSERT INTO users (company_id, branch_id, username, full_name, email, password_hash, role) VALUES (?,?,?,?,?,?,?)`)
      .run(c1, null, 'admin', 'مدير المنصة السحابية', 'admin@dawami.iq', pw, 'super_admin');
    db.prepare(`INSERT INTO users (company_id, branch_id, username, full_name, email, password_hash, role) VALUES (?,?,?,?,?,?,?)`)
      .run(c1, null, 'dijla_admin', 'علي حسين الكناني', 'ali@dijla-trade.iq', pw, 'company_admin');
    db.prepare(`INSERT INTO users (company_id, branch_id, username, full_name, email, password_hash, role) VALUES (?,?,?,?,?,?,?)`)
      .run(c1, null, 'hr', 'نور الهدى محمد', 'hr@dijla-trade.iq', pw, 'hr_manager');
    db.prepare(`INSERT INTO users (company_id, branch_id, username, full_name, email, password_hash, role) VALUES (?,?,?,?,?,?,?)`)
      .run(c1, bBasra, 'basra_mgr', 'حسن جاسم العبادي', 'basra@dijla-trade.iq', pw, 'branch_manager');

    // Holidays
    db.prepare(`INSERT INTO holidays (company_id, name, holiday_date) VALUES (?,?,?)`)
      .run(c1, 'يوم النصر العراقي', `${today.slice(0, 4)}-12-10`);
    db.prepare(`INSERT INTO holidays (company_id, name, holiday_date) VALUES (?,?,?)`)
      .run(c1, 'رأس السنة الميلادية', `${today.slice(0, 4)}-01-01`);

    // Leaves
    db.prepare(`INSERT INTO leaves (company_id, employee_id, leave_type, start_date, end_date, hours, reason, status, decision_note) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(c1, empRows[3].id, 'annual', addDays(today, -2), today, 0, 'إجازة عائلية سنوية', 'approved', 'موافق عليه من إدارة الموارد البشرية');
    db.prepare(`INSERT INTO leaves (company_id, employee_id, leave_type, start_date, end_date, hours, reason, status, decision_note) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(c1, empRows[12].id, 'sick', addDays(today, -1), today, 0, 'مراجعة طبية في مستشفى البصرة', 'approved', 'إرفاق تقرير طبي');
    db.prepare(`INSERT INTO leaves (company_id, employee_id, leave_type, start_date, end_date, hours, reason, status) VALUES (?,?,?,?,?,?,?,?)`)
      .run(c1, empRows[5].id, 'emergency', addDays(today, 2), addDays(today, 3), 0, 'ظرف عائلي طارئ', 'pending');
    db.prepare(`INSERT INTO leaves (company_id, employee_id, leave_type, start_date, end_date, hours, reason, status) VALUES (?,?,?,?,?,?,?,?)`)
      .run(c1, empRows[15].id, 'hourly', addDays(today, 1), addDays(today, 1), 2, 'مراجعة دائرة الجوازات', 'pending');

    // Advances (سلف)
    db.prepare(`INSERT INTO advances (company_id, employee_id, amount_iqd, monthly_installment_iqd, paid_iqd, remaining_iqd, request_date, reason, status) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(c1, empRows[2].id, 1500000, 250000, 500000, 1000000, addDays(today, -65), 'سلفة صيانة منزل', 'active');
    db.prepare(`INSERT INTO advances (company_id, employee_id, amount_iqd, monthly_installment_iqd, paid_iqd, remaining_iqd, request_date, reason, status) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(c1, empRows[6].id, 800000, 200000, 200000, 600000, addDays(today, -35), 'سلفة شخصية', 'active');
    db.prepare(`INSERT INTO advances (company_id, employee_id, amount_iqd, monthly_installment_iqd, paid_iqd, remaining_iqd, request_date, reason, status) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(c1, empRows[13].id, 500000, 125000, 500000, 0, addDays(today, -120), 'سلفة علاج', 'paid');

    // General Procedures (الإجراءات العامة)
    db.prepare(`INSERT INTO procedures (company_id, employee_id, proc_type, amount_iqd, effective_date, title, notes) VALUES (?,?,?,?,?,?,?)`)
      .run(c1, empRows[4].id, 'bonus', 150000, addDays(today, -5), 'مكافأة تحقيق هدف المبيعات', 'تجاوز المستهدف بنسبة 118%');
    db.prepare(`INSERT INTO procedures (company_id, employee_id, proc_type, amount_iqd, effective_date, title, notes) VALUES (?,?,?,?,?,?,?)`)
      .run(c1, empRows[2].id, 'commendation', 0, addDays(today, -10), 'كتاب شكر وتقدير', 'لتطوير منظومة الربط الداخلي');
    db.prepare(`INSERT INTO procedures (company_id, employee_id, proc_type, amount_iqd, effective_date, title, notes) VALUES (?,?,?,?,?,?,?)`)
      .run(c1, empRows[6].id, 'penalty', 25000, addDays(today, -4), 'استقطاع تأخير متكرر', 'تنبيه إداري رقم 14');
    db.prepare(`INSERT INTO procedures (company_id, employee_id, proc_type, amount_iqd, effective_date, title, notes) VALUES (?,?,?,?,?,?,?)`)
      .run(c1, empRows[17].id, 'warning', 0, addDays(today, -3), 'إنذار خطي أول', 'عدم تسجيل بصمة الانصراف مرتين');

    // Variable Shift Schedule overrides (demonstrating variable scheduling)
    db.prepare(`INSERT INTO shift_schedules (company_id, employee_id, shift_id, work_date, is_day_off, notes) VALUES (?,?,?,?,?,?)`)
      .run(c1, empRows[9].id, sNight, today, 0, 'مناوبة ليلية مجدولة');
    db.prepare(`INSERT INTO shift_schedules (company_id, employee_id, shift_id, work_date, is_day_off, notes) VALUES (?,?,?,?,?,?)`)
      .run(c1, empRows[9].id, null, addDays(today, 1), 1, 'راحة بعد المناوبة');

    // Generate 21 days of realistic biometric punches
    const insertLog = db.prepare(`
      INSERT INTO attendance_logs (company_id, device_id, employee_id, device_user_id, punch_time, punch_type, verify_mode, source)
      VALUES (?,?,?,?,?,?,?, 'device')
    `);

    const modes = ['face', 'fingerprint', 'face', 'card'];
    const devByBranch = { [bKarrada]: devKarrada, [bBasra]: devBasra, [bErbil]: devErbil };

    for (let offset = -20; offset <= 0; offset++) {
      const dateStr = addDays(today, offset);
      const dow = dayOfWeekUTC(dateStr);
      if (dateStr === `${today.slice(0, 4)}-12-10`) continue; // holiday

      for (const emp of empRows) {
        const isNight = emp.shiftId === sNight;
        const isAdminShift = emp.shiftId === sAdmin;
        const isEvening = emp.shiftId === sEvening;

        // Skip Friday (unless night) and Saturday for admin shift
        if (!isNight && dow === 5) continue;
        if (isAdminShift && dow === 6) continue;

        // Leave employees skip
        if (emp.id === empRows[3].id && dateStr >= addDays(today, -2) && dateStr <= today) continue;
        if (emp.id === empRows[12].id && dateStr >= addDays(today, -1) && dateStr <= today) continue;

        // Occasional absence (~6%)
        if (offset < 0 && Math.random() < 0.06) continue;
        if (offset === 0 && (emp.id === empRows[17].id || emp.id === empRows[7].id)) continue; // keep 2 absent today for realistic dashboard

        const devId = devByBranch[emp.branchId] || devKarrada;
        const mode = modes[randInt(0, modes.length - 1)];

        if (isNight) {
          if (offset === 0) continue; // night shift hasn't started yet in daytime demo
          const inTime = `${dateStr} 21:${pad2(randInt(50, 59))}:00`;
          const outTime = `${addDays(dateStr, 1)} 06:${pad2(randInt(0, 25))}:00`;
          insertLog.run(c1, devId, emp.id, emp.devUid, inTime, 'check_in', mode);
          insertLog.run(c1, devId, emp.id, emp.devUid, outTime, 'check_out', mode);
          continue;
        }

        const baseH = isEvening ? 14 : (isAdminShift ? 9 : 8);
        const endH = isEvening ? 22 : (isAdminShift ? 17 : 16);

        // 22% chance of being late (18–52 minutes)
        const isLate = Math.random() < 0.22;
        const inMinOffset = isLate ? randInt(19, 52) : randInt(-12, 11);
        const inTotal = baseH * 60 + inMinOffset;
        const inTime = `${dateStr} ${pad2(Math.floor(inTotal / 60))}:${pad2(inTotal % 60)}:${pad2(randInt(0, 59))}`;
        insertLog.run(c1, devId, emp.id, emp.devUid, inTime, 'check_in', mode);

        // Checkout for past days (and ~55% of today for realism)
        const hasOut = offset < 0 ? Math.random() > 0.04 : (Math.random() < 0.45 && !isEvening);
        if (hasOut) {
          const isOvertime = Math.random() < 0.18;
          const outMinOffset = isOvertime ? randInt(35, 95) : randInt(-6, 18);
          const outTotal = endH * 60 + outMinOffset;
          const outTime = `${dateStr} ${pad2(Math.floor(outTotal / 60))}:${pad2(outTotal % 60)}:${pad2(randInt(0, 59))}`;
          insertLog.run(c1, devId, emp.id, emp.devUid, outTime, 'check_out', mode);
        }
      }
    }

    // Notifications
    db.prepare(`INSERT INTO notifications (company_id, title, message, level) VALUES (?,?,?,?)`)
      .run(c1, 'طلب إجازة جديد', 'قدّمت الموظفة فاطمة عبد الله الربيعي طلب إجازة طارئة ليومين.', 'warn');
    db.prepare(`INSERT INTO notifications (company_id, title, message, level) VALUES (?,?,?,?)`)
      .run(c1, 'مزامنة جهاز البصمة', 'تمت مزامنة بوابة الكرادة الرئيسية (TIMY TM-AI24) بنجاح.', 'success');
    db.prepare(`INSERT INTO notifications (company_id, title, message, level) VALUES (?,?,?,?)`)
      .run(c1, 'إجازة زمنية معلّقة', 'طلب إجازة زمنية لمدة ساعتين من شيلان حسن كاكائي (فرع أربيل).', 'info');

    // ── Company 2: مجموعة النور الطبية ──
    const c2 = db.prepare(`
      INSERT INTO companies (name, code, city, phone, email, currency, plan, max_employees)
      VALUES (?, ?, ?, ?, ?, 'IQD', 'pro', 150)
    `).run('مجموعة النور الطبية', 'NOOR-02', 'بغداد', '07809998877', 'hr@noor-medical.iq').lastInsertRowid;

    const bMansour = db.prepare(`INSERT INTO branches (company_id, name, city, address, capacity, manager_name, phone) VALUES (?,?,?,?,?,?,?)`)
      .run(c2, 'مستشفى النور - المنصور', 'بغداد', 'شارع 14 رمضان - المنصور', 80, 'د. سيف الدين العلي', '07705556677').lastInsertRowid;
    const bNajaf = db.prepare(`INSERT INTO branches (company_id, name, city, address, capacity, manager_name, phone) VALUES (?,?,?,?,?,?,?)`)
      .run(c2, 'مركز النور - النجف', 'النجف', 'حي السعد - شارع المثنى', 40, 'د. زينب عبد الكريم', '07807778899').lastInsertRowid;

    const dMed = db.prepare(`INSERT INTO departments (company_id, branch_id, name, capacity) VALUES (?,?,?,?)`)
      .run(c2, bMansour, 'الكادر الطبي', 30).lastInsertRowid;
    const dRec = db.prepare(`INSERT INTO departments (company_id, branch_id, name, capacity) VALUES (?,?,?,?)`)
      .run(c2, bMansour, 'الاستقبال والصيدلية', 20).lastInsertRowid;

    const sMedDay = db.prepare(`
      INSERT INTO shifts (company_id, name, type, start_time, end_time, crosses_midnight, grace_late_min, grace_early_min, overtime_after_min, overtime_multiplier, work_days_json, color, is_default)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(c2, 'خفارة الصباح الطبية', 'fixed', '08:00', '15:00', 0, 15, 10, 30, 1.5, '[0,1,2,3,4,5,6]', '#0f766e', 1).lastInsertRowid;

    const devNoor = db.prepare(`
      INSERT INTO devices (company_id, branch_id, name, brand, model, serial_number, ip_address, port, protocol, api_key, status, last_sync_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,datetime('now'))
    `).run(c2, bMansour, 'بوابة الكادر الطبي - المنصور', 'TIMY', 'TM-AI27F', 'TMY-NOR-2026-001', '10.0.1.55', 4370, 'ADMS', generateApiKey('tmy'), 'online').lastInsertRowid;

    const noorEmps = [
      ['NR-001', '501', 'د. سيف الدين العلي', 'مدير طبي', 'male', bMansour, dMed, 3200000],
      ['NR-002', '502', 'د. زينب عبد الكريم', 'طبيبة أخصائية', 'female', bNajaf, dMed, 2800000],
      ['NR-003', '503', 'مروة حسين الصافي', 'صيدلانية أولى', 'female', bMansour, dRec, 1450000],
      ['NR-004', '504', 'منتظر علي الخالدي', 'ممرض جامعي', 'male', bMansour, dMed, 950000],
      ['NR-005', '505', 'تبارك جبار الدراجي', 'موظفة استقبال', 'female', bMansour, dRec, 750000],
      ['NR-006', '506', 'وسام حيدر الحكيم', 'فني مختبر', 'male', bNajaf, dMed, 1100000],
    ];
    for (const [code, devUid, name, title, gender, branchId, deptId, salary] of noorEmps) {
      const empId = db.prepare(`
        INSERT INTO employees (company_id, branch_id, department_id, shift_id, code, device_user_id, full_name, job_title, gender, phone, hire_date, base_salary_iqd, daily_hours, status)
        VALUES (?,?,?,?,?,?,?,?,?, '07700001122', '2025-01-10', ?, 7, 'active')
      `).run(c2, branchId, deptId, sMedDay, code, devUid, name, title, gender, salary).lastInsertRowid;

      for (let offset = -7; offset <= 0; offset++) {
        const dStr = addDays(today, offset);
        if (offset < 0 && Math.random() < 0.08) continue;
        insertLog.run(c2, devNoor, empId, devUid, `${dStr} 08:${pad2(randInt(0, 22))}:00`, 'check_in', 'face');
        if (offset < 0) insertLog.run(c2, devNoor, empId, devUid, `${dStr} 15:${pad2(randInt(0, 20))}:00`, 'check_out', 'face');
      }
    }

    // Store IDs for post-commit recompute
    return { c1, c2, today, currentMonth };
  });

  // Compute daily attendance & initial payroll outside outer tx
  const companies = db.prepare('SELECT id FROM companies').all();
  for (const co of companies) {
    recomputeRangeForCompany(co.id, addDays(today, -20), today);
    generatePayrollForMonth(co.id, currentMonth, null);
  }
  return true;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  seedIfEmpty({ force: true });
  console.log('✅ تم زرع البيانات التجريبية لمنصة دَوامي بنجاح!');
}
