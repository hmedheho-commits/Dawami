import { api, canManage, closeDialog, esc, fmtMin, fmtTime, openDialog, statusBadge, todayISO, toast, VERIFY_LABELS } from '../api.js';

export const meta = {
  title: 'سجل الحضور التفصيلي',
  subtitle: 'متابعة التأخيرات والغيابات وساعات العمل وتصحيح الحركات',
};

let activeTab = 'daily';
let filterDate = todayISO();
let filterBranch = '';
let filterStatus = '';
let filterQ = '';

export async function render(root) {
  const branches = await api('/api/branches');
  root.innerHTML = `
    <div class="toolbar">
      <div class="subtabs" role="tablist">
        <button type="button" class="subtab ${activeTab === 'daily' ? 'active' : ''}" data-tab="daily">السجل اليومي المحسوب</button>
        <button type="button" class="subtab ${activeTab === 'logs' ? 'active' : ''}" data-tab="logs">حركات البصمة الخام</button>
      </div>
      <div class="toolbar-group">
        ${canManage() ? '<button type="button" class="btn btn-outline" id="btn-recompute">إعادة احتساب</button>' : ''}
        <button type="button" class="btn btn-primary" id="btn-manual-punch">تسجيل بصمة / حركة</button>
      </div>
    </div>

    <search class="card" style="padding:0.85rem 1rem;">
      <div class="toolbar-group">
        <input type="date" id="att-date" class="inline-filter" value="${esc(filterDate)}" aria-label="التاريخ">
        <select id="att-branch" class="inline-filter" aria-label="الفرع">
          <option value="">كل الفروع</option>
          ${branches.map(b => `<option value="${b.id}" ${String(b.id) === String(filterBranch) ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
        </select>
        ${activeTab === 'daily' ? `
          <select id="att-status" class="inline-filter" aria-label="الحالة">
            <option value="">كل الحالات</option>
            <option value="present" ${filterStatus === 'present' ? 'selected' : ''}>حاضر</option>
            <option value="late" ${filterStatus === 'late' ? 'selected' : ''}>متأخر</option>
            <option value="absent" ${filterStatus === 'absent' ? 'selected' : ''}>غائب</option>
            <option value="leave" ${filterStatus === 'leave' ? 'selected' : ''}>إجازة</option>
            <option value="missing_punch" ${filterStatus === 'missing_punch' ? 'selected' : ''}>بصمة ناقصة</option>
            <option value="holiday" ${filterStatus === 'holiday' ? 'selected' : ''}>عطلة</option>
          </select>
          <input type="search" id="att-q" class="search-input" value="${esc(filterQ)}" placeholder="ابحث بالاسم أو الرمز الوظيفي...">
        ` : ''}
        <button type="button" class="btn btn-outline btn-sm" id="att-apply">تحديث</button>
      </div>
    </search>

    <section class="card card-flush" id="att-table-container"></section>
  `;

  root.querySelectorAll('[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => { activeTab = btn.dataset.tab; render(root); });
  });
  root.querySelector('#att-date').addEventListener('change', (e) => { filterDate = e.target.value; loadTable(root); });
  root.querySelector('#att-branch').addEventListener('change', (e) => { filterBranch = e.target.value; loadTable(root); });
  root.querySelector('#att-status')?.addEventListener('change', (e) => { filterStatus = e.target.value; loadTable(root); });
  root.querySelector('#att-apply').addEventListener('click', () => {
    filterQ = root.querySelector('#att-q')?.value || '';
    loadTable(root);
  });
  root.querySelector('#btn-recompute')?.addEventListener('click', async () => {
    await api('/api/attendance/recompute', { method: 'POST', body: { start_date: filterDate, end_date: filterDate } });
    toast('تم إعادة احتساب سجلات اليوم', 'success');
    loadTable(root);
  });
  root.querySelector('#btn-manual-punch').addEventListener('click', () => openManualPunchModal(root));

  await loadTable(root);
}

async function loadTable(root) {
  const box = root.querySelector('#att-table-container');
  if (activeTab === 'daily') {
    const qs = new URLSearchParams({ date: filterDate });
    if (filterBranch) qs.set('branch_id', filterBranch);
    if (filterStatus) qs.set('status', filterStatus);
    if (filterQ) qs.set('q', filterQ);
    const rows = await api(`/api/attendance/daily?${qs}`);

    box.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>الموظف</th>
              <th>الفرع / القسم</th>
              <th>الشفت</th>
              <th>الدخول</th>
              <th>الخروج</th>
              <th>ساعات العمل</th>
              <th>التأخير</th>
              <th>الإضافي</th>
              <th>الحالة</th>
              <th>ملاحظة</th>
              ${canManage() ? '<th>إجراء</th>' : ''}
            </tr>
          </thead>
          <tbody>
            ${rows.length ? rows.map(r => `
              <tr>
                <td><strong>${esc(r.full_name)}</strong><div style="font-size:0.75rem;color:var(--text-muted);" class="mono">${esc(r.emp_code)}</div></td>
                <td>${esc(r.branch_name || '—')}<div style="font-size:0.75rem;color:var(--text-muted);">${esc(r.dept_name || '')}</div></td>
                <td>${esc(r.shift_name || '—')}<div style="font-size:0.74rem;color:var(--text-muted);" class="mono">${esc(r.expected_in || '')} - ${esc(r.expected_out || '')}</div></td>
                <td class="num-cell mono">${fmtTime(r.first_in)}</td>
                <td class="num-cell mono">${fmtTime(r.last_out)}</td>
                <td class="num-cell">${fmtMin(r.worked_minutes)}</td>
                <td class="num-cell" style="color:${r.late_minutes ? 'var(--warn)' : 'inherit'};font-weight:${r.late_minutes ? '600' : '400'}">${fmtMin(r.late_minutes)}</td>
                <td class="num-cell" style="color:${r.overtime_minutes ? 'var(--success)' : 'inherit'};font-weight:${r.overtime_minutes ? '600' : '400'}">${fmtMin(r.overtime_minutes)}</td>
                <td>${statusBadge(r.status)} ${r.is_manual_override ? '<span class="badge badge-neutral">معدّل</span>' : ''}</td>
                <td style="font-size:0.8rem;color:var(--text-muted);max-inline-size:170px;">${esc(r.note || '')}</td>
                ${canManage() ? `<td><button type="button" class="btn btn-outline btn-sm" data-edit='${esc(JSON.stringify({ id: r.id, full_name: r.full_name, status: r.status, first_in: r.first_in || '', last_out: r.last_out || '', late_minutes: r.late_minutes, overtime_minutes: r.overtime_minutes, note: r.note || '' }))}'>تعديل</button></td>` : ''}
              </tr>
            `).join('') : '<tr><td colspan="11" class="empty-cell">لا توجد سجلات مطابقة لهذا اليوم</td></tr>'}
          </tbody>
        </table>
      </div>
    `;

    box.querySelectorAll('[data-edit]').forEach(btn => {
      btn.addEventListener('click', () => openEditDailyModal(JSON.parse(btn.dataset.edit), root));
    });
  } else {
    const logs = await api(`/api/attendance/logs?date=${filterDate}&limit=120`);
    box.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>وقت البصمة</th>
              <th>الموظف</th>
              <th>رقم البصمة</th>
              <th>النوع</th>
              <th>الطريقة</th>
              <th>الجهاز</th>
              <th>المصدر</th>
            </tr>
          </thead>
          <tbody>
            ${logs.length ? logs.map(l => `
              <tr>
                <td class="mono num-cell">${esc(l.punch_time)}</td>
                <td><strong>${esc(l.full_name)}</strong><div style="font-size:0.75rem;color:var(--text-muted);">${esc(l.branch_name || '')}</div></td>
                <td class="mono">${esc(l.device_user_id)}</td>
                <td><span class="badge ${l.punch_type === 'check_in' ? 'badge-success' : 'badge-info'}">${l.punch_type === 'check_in' ? 'دخول' : 'انصراف'}</span></td>
                <td>${esc(VERIFY_LABELS[l.verify_mode] || l.verify_mode)}</td>
                <td>${esc(l.device_name || 'إدخال يدوي')}</td>
                <td><span class="badge badge-neutral">${esc(l.source === 'adms' ? 'ADMS جهاز' : (l.source === 'simulation' ? 'محاكاة' : (l.source === 'manual' ? 'يدوي' : 'جهاز')))}</span></td>
              </tr>
            `).join('') : '<tr><td colspan="7" class="empty-cell">لا توجد حركات بصمة مسجلة في هذا التاريخ</td></tr>'}
          </tbody>
        </table>
      </div>
    `;
  }
}

async function openManualPunchModal(root) {
  const [emps, devs] = await Promise.all([api('/api/employees'), api('/api/devices')]);
  const nowLocal = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const defDt = `${filterDate}T${p(nowLocal.getHours())}:${p(nowLocal.getMinutes())}`;

  openDialog('تسجيل حركة بصمة جديدة', `
    <form id="punch-form" class="form-stack">
      <div class="field">
        <label for="pf-emp">الموظف <span class="req">*</span></label>
        <select id="pf-emp" name="employee_id" required>
          ${emps.map(e => `<option value="${e.id}">${esc(e.full_name)} (${esc(e.code)})</option>`).join('')}
        </select>
      </div>
      <div class="form-grid-2">
        <div class="field">
          <label for="pf-time">التاريخ والوقت <span class="req">*</span></label>
          <input type="datetime-local" id="pf-time" name="punch_time" value="${defDt}" required>
        </div>
        <div class="field">
          <label for="pf-type">نوع الحركة</label>
          <select id="pf-type" name="punch_type">
            <option value="auto">تحديد تلقائي</option>
            <option value="check_in">تسجيل دخول</option>
            <option value="check_out">تسجيل انصراف</option>
          </select>
        </div>
      </div>
      <div class="form-grid-2">
        <div class="field">
          <label for="pf-device">الجهاز</label>
          <select id="pf-device" name="device_id">
            <option value="">إدخال إداري يدوي</option>
            ${devs.map(d => `<option value="${d.id}">${esc(d.name)} (${esc(d.brand)})</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="pf-mode">طريقة التحقق</label>
          <select id="pf-mode" name="verify_mode">
            <option value="manual">إدخال يدوي</option>
            <option value="face">بصمة وجه</option>
            <option value="fingerprint">بصمة إصبع</option>
            <option value="card">بطاقة RFID</option>
            <option value="mobile">موبايل GPS/QR</option>
          </select>
        </div>
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إلغاء</button>
        <button type="submit" class="btn btn-primary">حفظ الحركة</button>
      </div>
    </form>
  `, {
    onMount(body) {
      body.querySelector('#punch-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = Object.fromEntries(new FormData(e.target));
        try {
          await api('/api/attendance/punch', { method: 'POST', body: fd });
          toast('تم تسجيل حركة البصمة بنجاح', 'success');
          closeDialog();
          loadTable(root);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }
  });
}

function openEditDailyModal(row, root) {
  openDialog(`تعديل حضور: ${row.full_name}`, `
    <form id="edit-daily-form" class="form-stack">
      <div class="field">
        <label for="ed-status">الحالة</label>
        <select id="ed-status" name="status">
          <option value="present" ${row.status === 'present' ? 'selected' : ''}>حاضر</option>
          <option value="late" ${row.status === 'late' ? 'selected' : ''}>متأخر</option>
          <option value="absent" ${row.status === 'absent' ? 'selected' : ''}>غائب</option>
          <option value="leave" ${row.status === 'leave' ? 'selected' : ''}>إجازة</option>
          <option value="holiday" ${row.status === 'holiday' ? 'selected' : ''}>عطلة</option>
          <option value="missing_punch" ${row.status === 'missing_punch' ? 'selected' : ''}>بصمة ناقصة</option>
        </select>
      </div>
      <div class="form-grid-2">
        <div class="field">
          <label for="ed-in">وقت الدخول</label>
          <input type="text" id="ed-in" name="first_in" value="${esc(row.first_in)}" placeholder="YYYY-MM-DD HH:MM:SS" class="mono">
        </div>
        <div class="field">
          <label for="ed-out">وقت الانصراف</label>
          <input type="text" id="ed-out" name="last_out" value="${esc(row.last_out)}" placeholder="YYYY-MM-DD HH:MM:SS" class="mono">
        </div>
      </div>
      <div class="form-grid-2">
        <div class="field">
          <label for="ed-late">دقائق التأخير</label>
          <input type="number" id="ed-late" name="late_minutes" min="0" value="${row.late_minutes}">
        </div>
        <div class="field">
          <label for="ed-ot">دقائق الإضافي</label>
          <input type="number" id="ed-ot" name="overtime_minutes" min="0" value="${row.overtime_minutes}">
        </div>
      </div>
      <div class="field">
        <label for="ed-note">سبب التعديل / ملاحظة</label>
        <input type="text" id="ed-note" name="note" value="${esc(row.note)}" placeholder="مهمة خارجية / نسيان بصمة...">
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إلغاء</button>
        <button type="submit" class="btn btn-primary">اعتماد التعديل</button>
      </div>
    </form>
  `, {
    onMount(body) {
      body.querySelector('#edit-daily-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = Object.fromEntries(new FormData(e.target));
        await api(`/api/attendance/daily/${row.id}`, { method: 'PUT', body: fd });
        toast('تم تحديث سجل الحضور', 'success');
        closeDialog();
        loadTable(root);
      });
    }
  });
}
