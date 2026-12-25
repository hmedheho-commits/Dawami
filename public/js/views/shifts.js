import { api, canManage, closeDialog, DAY_NAMES, esc, openDialog, todayISO, toast } from '../api.js';

export const meta = {
  title: 'الشفتات الثابتة والمتغيرة وجداول الدوام',
  subtitle: 'إعداد أوقات الدوام، دقائق السماح، المناوبات الليلية، والجدول المتغير',
};

let activeTab = 'shifts';

export async function render(root) {
  const [shifts, emps] = await Promise.all([api('/api/shifts'), api('/api/employees')]);
  root.innerHTML = `
    <div class="toolbar">
      <div class="subtabs">
        <button type="button" class="subtab ${activeTab === 'shifts' ? 'active' : ''}" data-tab="shifts">قوالب الشفتات (${shifts.length})</button>
        <button type="button" class="subtab ${activeTab === 'schedules' ? 'active' : ''}" data-tab="schedules">جدول المناوبات المتغير</button>
      </div>
      <div class="toolbar-group">
        ${activeTab === 'shifts' && canManage() ? '<button type="button" class="btn btn-primary" id="btn-add-shift">+ إضافة شفت جديد</button>' : ''}
        ${activeTab === 'schedules' ? '<button type="button" class="btn btn-primary" id="btn-add-sched">+ تعيين مناوبة / راحة</button>' : ''}
      </div>
    </div>
    <div id="shifts-content"></div>
  `;

  root.querySelectorAll('[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => { activeTab = btn.dataset.tab; render(root); });
  });

  if (activeTab === 'shifts') {
    root.querySelector('#shifts-content').innerHTML = `
      <div class="grid-auto">
        ${shifts.map(s => `
          <article class="entity-card">
            <div class="entity-top">
              <div>
                <h3 class="entity-title">${esc(s.name)}</h3>
                <p class="entity-sub mono">${esc(s.start_time)} → ${esc(s.end_time)} ${s.crosses_midnight ? '(عبر منتصف الليل)' : ''}</p>
              </div>
              <span class="badge ${s.type === 'fixed' ? 'badge-primary' : 'badge-warn'}">${s.type === 'fixed' ? 'شفت ثابت' : 'شفت متغير'}</span>
            </div>
            <div class="entity-kv">
              <div><span>سماح التأخير</span><strong>${s.grace_late_min} دقيقة</strong></div>
              <div><span>سماح الخروج المبكر</span><strong>${s.grace_early_min} دقيقة</strong></div>
              <div><span>معامل الإضافي</span><strong>${s.overtime_multiplier}× (بعد ${s.overtime_after_min} د)</strong></div>
              <div><span>الموظفون المعيّنون</span><strong>${s.employee_count} موظف</strong></div>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:0.3rem;">
              ${DAY_NAMES.map((name, idx) => `<span class="badge ${(s.work_days || []).includes(idx) ? 'badge-success' : 'badge-neutral'}">${name}</span>`).join('')}
            </div>
            ${canManage() ? `
              <div class="entity-actions">
                <button type="button" class="btn btn-outline btn-sm" data-edit-shift='${esc(JSON.stringify(s))}'>تعديل</button>
                ${s.is_default ? '<span class="badge badge-info" style="margin-inline-start:auto;">افتراضي</span>' : `<button type="button" class="btn btn-danger-soft btn-sm" data-del-shift="${s.id}">حذف</button>`}
              </div>
            ` : ''}
          </article>
        `).join('')}
      </div>
    `;
    root.querySelector('#btn-add-shift')?.addEventListener('click', () => openShiftModal(null, () => render(root)));
    root.querySelectorAll('[data-edit-shift]').forEach(btn => {
      btn.addEventListener('click', () => openShiftModal(JSON.parse(btn.dataset.editShift), () => render(root)));
    });
    root.querySelectorAll('[data-del-shift]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('حذف هذا الشفت؟')) return;
        await api(`/api/shifts/${btn.dataset.delShift}`, { method: 'DELETE' });
        toast('تم حذف الشفت', 'success');
        render(root);
      });
    });
  } else {
    const scheds = await api(`/api/schedules?from=${todayISO()}`);
    root.querySelector('#shifts-content').innerHTML = `
      <section class="card card-flush">
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>التاريخ</th><th>الموظف</th><th>الشفت / الحالة</th><th>الملاحظات</th><th>إجراء</th></tr>
            </thead>
            <tbody>
              ${scheds.length ? scheds.map(sc => `
                <tr>
                  <td class="mono">${esc(sc.work_date)}</td>
                  <td><strong>${esc(sc.full_name)}</strong> <span class="mono" style="color:var(--text-muted);font-size:0.78rem;">${esc(sc.emp_code)}</span></td>
                  <td>${sc.is_day_off ? '<span class="badge badge-neutral">يوم راحة</span>' : `<span class="badge badge-primary">${esc(sc.shift_name || '')} (${esc(sc.start_time || '')}-${esc(sc.end_time || '')})</span>`}</td>
                  <td>${esc(sc.notes || '—')}</td>
                  <td><button type="button" class="btn btn-danger-soft btn-sm" data-del-sc="${sc.id}">إزالة</button></td>
                </tr>
              `).join('') : '<tr><td colspan="5" class="empty-cell">لا توجد مناوبات متغيرة مجدولة حالياً — يتم تطبيق الشفت الافتراضي لكل موظف.</td></tr>'}
            </tbody>
          </table>
        </div>
      </section>
    `;
    root.querySelector('#btn-add-sched')?.addEventListener('click', () => openSchedModal(emps, shifts, () => render(root)));
    root.querySelectorAll('[data-del-sc]').forEach(btn => {
      btn.addEventListener('click', async () => {
        await api(`/api/schedules/${btn.dataset.delSc}`, { method: 'DELETE' });
        toast('تمت إزالة التعيين المتغير', 'success');
        render(root);
      });
    });
  }
}

function openShiftModal(shift, onDone) {
  const isEdit = !!shift;
  const days = shift?.work_days || [0, 1, 2, 3, 4, 6];
  openDialog(isEdit ? `تعديل الشفت: ${shift.name}` : 'إضافة شفت جديد', `
    <form id="shift-form" class="form-stack">
      <div class="form-grid-2">
        <div class="field"><label for="sh-name">اسم الشفت <span class="req">*</span></label><input id="sh-name" name="name" required value="${esc(shift?.name || '')}"></div>
        <div class="field">
          <label for="sh-type">نوع الشفت</label>
          <select id="sh-type" name="type">
            <option value="fixed" ${shift?.type === 'fixed' ? 'selected' : ''}>دوام ثابت</option>
            <option value="variable" ${shift?.type === 'variable' ? 'selected' : ''}>مناوبة متغيرة</option>
          </select>
        </div>
      </div>
      <div class="form-grid-2">
        <div class="field"><label for="sh-start">بداية الدوام <span class="req">*</span></label><input type="time" id="sh-start" name="start_time" required value="${esc(shift?.start_time || '08:00')}"></div>
        <div class="field"><label for="sh-end">نهاية الدوام <span class="req">*</span></label><input type="time" id="sh-end" name="end_time" required value="${esc(shift?.end_time || '16:00')}"></div>
      </div>
      <div class="form-grid-3">
        <div class="field"><label for="sh-late">سماح التأخير (د)</label><input type="number" id="sh-late" name="grace_late_min" min="0" value="${shift?.grace_late_min ?? 15}"></div>
        <div class="field"><label for="sh-early">سماح المبكر (د)</label><input type="number" id="sh-early" name="grace_early_min" min="0" value="${shift?.grace_early_min ?? 10}"></div>
        <div class="field"><label for="sh-otm">معامل الإضافي</label><input type="number" id="sh-otm" name="overtime_multiplier" step="0.25" min="1" value="${shift?.overtime_multiplier ?? 1.5}"></div>
      </div>
      <div class="field">
        <label>أيام الدوام الأسبوعية</label>
        <div class="day-checks">
          ${DAY_NAMES.map((name, idx) => `<label class="day-check"><input type="checkbox" name="work_days" value="${idx}" ${days.includes(idx) ? 'checked' : ''}> ${name}</label>`).join('')}
        </div>
      </div>
      <div class="toolbar-group">
        <label class="day-check"><input type="checkbox" name="crosses_midnight" ${shift?.crosses_midnight ? 'checked' : ''}> شفت ليلي يعبر منتصف الليل</label>
        <label class="day-check"><input type="checkbox" name="is_default" ${shift?.is_default ? 'checked' : ''}> تعيين كشفت افتراضي</label>
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إلغاء</button>
        <button type="submit" class="btn btn-primary">حفظ الشفت</button>
      </div>
    </form>
  `, {
    onMount(body) {
      body.querySelector('#shift-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const payload = {
          name: fd.get('name'),
          type: fd.get('type'),
          start_time: fd.get('start_time'),
          end_time: fd.get('end_time'),
          grace_late_min: Number(fd.get('grace_late_min')),
          grace_early_min: Number(fd.get('grace_early_min')),
          overtime_multiplier: Number(fd.get('overtime_multiplier')),
          overtime_after_min: 30,
          crosses_midnight: fd.get('crosses_midnight') === 'on',
          is_default: fd.get('is_default') === 'on',
          work_days: fd.getAll('work_days').map(Number),
        };
        if (isEdit) await api(`/api/shifts/${shift.id}`, { method: 'PUT', body: payload });
        else await api('/api/shifts', { method: 'POST', body: payload });
        toast('تم حفظ إعدادات الشفت', 'success');
        closeDialog();
        onDone();
      });
    }
  });
}

function openSchedModal(emps, shifts, onDone) {
  openDialog('تعيين مناوبة متغيرة أو يوم راحة', `
    <form id="sched-form" class="form-stack">
      <div class="field">
        <label for="sc-emp">الموظف</label>
        <select id="sc-emp" name="employee_id" required>
          ${emps.map(e => `<option value="${e.id}">${esc(e.full_name)} (${esc(e.code)})</option>`).join('')}
        </select>
      </div>
      <div class="form-grid-2">
        <div class="field"><label for="sc-date">التاريخ</label><input type="date" id="sc-date" name="work_date" value="${todayISO()}" required></div>
        <div class="field">
          <label for="sc-shift">الشفت</label>
          <select id="sc-shift" name="shift_id">
            ${shifts.map(s => `<option value="${s.id}">${esc(s.name)} (${s.start_time}-${s.end_time})</option>`).join('')}
          </select>
        </div>
      </div>
      <label class="day-check"><input type="checkbox" name="is_day_off"> تحديد كيوم راحة (بديل/تعويضي)</label>
      <div class="field"><label for="sc-note">ملاحظة</label><input id="sc-note" name="notes" placeholder="مثال: تغطية شفت ليلي"></div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إلغاء</button>
        <button type="submit" class="btn btn-primary">حفظ التعيين</button>
      </div>
    </form>
  `, {
    onMount(body) {
      body.querySelector('#sched-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        await api('/api/schedules', {
          method: 'POST',
          body: {
            employee_id: fd.get('employee_id'),
            shift_id: fd.get('shift_id'),
            work_date: fd.get('work_date'),
            is_day_off: fd.get('is_day_off') === 'on',
            notes: fd.get('notes'),
          }
        });
        toast('تم تحديث جدول المناوبة وإعادة احتساب اليوم', 'success');
        closeDialog();
        onDone();
      });
    }
  });
}
