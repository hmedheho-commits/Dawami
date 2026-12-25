import { api, canManage, closeDialog, esc, LEAVE_TYPE_LABELS, openDialog, todayISO, toast } from '../api.js';

export const meta = {
  title: 'الإجازات والموافقات',
  subtitle: 'إدارة الإجازات السنوية والمرضية والطارئة والزمنية واعتمادها',
};

let filterStatus = '';

export async function render(root) {
  const [leaves, emps] = await Promise.all([
    api(`/api/leaves${filterStatus ? `?status=${filterStatus}` : ''}`),
    api('/api/employees')
  ]);

  const statusMeta = {
    pending: { label: 'بانتظار الموافقة', cls: 'badge-warn' },
    approved: { label: 'موافق عليه', cls: 'badge-success' },
    rejected: { label: 'مرفوض', cls: 'badge-danger' },
  };

  root.innerHTML = `
    <div class="toolbar">
      <div class="subtabs">
        <button type="button" class="subtab ${filterStatus === '' ? 'active' : ''}" data-st="">الكل</button>
        <button type="button" class="subtab ${filterStatus === 'pending' ? 'active' : ''}" data-st="pending">المعلّقة</button>
        <button type="button" class="subtab ${filterStatus === 'approved' ? 'active' : ''}" data-st="approved">المعتمدة</button>
        <button type="button" class="subtab ${filterStatus === 'rejected' ? 'active' : ''}" data-st="rejected">المرفوضة</button>
      </div>
      <button type="button" class="btn btn-primary" id="btn-add-leave">+ تقديم طلب إجازة</button>
    </div>

    <section class="card card-flush">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>الموظف</th>
              <th>الفرع</th>
              <th>نوع الإجازة</th>
              <th>من</th>
              <th>إلى</th>
              <th>السبب</th>
              <th>الحالة</th>
              <th>إجراءات</th>
            </tr>
          </thead>
          <tbody>
            ${leaves.length ? leaves.map(lv => {
              const sm = statusMeta[lv.status] || { label: lv.status, cls: 'badge-neutral' };
              return `
                <tr>
                  <td><strong>${esc(lv.full_name)}</strong><div class="mono" style="font-size:0.74rem;color:var(--text-muted);">${esc(lv.emp_code)}</div></td>
                  <td>${esc(lv.branch_name || '—')}</td>
                  <td>${esc(LEAVE_TYPE_LABELS[lv.leave_type] || lv.leave_type)} ${lv.hours ? `(${lv.hours} س)` : ''}</td>
                  <td class="mono num-cell">${esc(lv.start_date)}</td>
                  <td class="mono num-cell">${esc(lv.end_date)}</td>
                  <td style="max-inline-size:200px;">${esc(lv.reason || '—')}${lv.decision_note ? `<div style="font-size:0.75rem;color:var(--text-muted);">ملاحظة: ${esc(lv.decision_note)}</div>` : ''}</td>
                  <td><span class="badge ${sm.cls}">${sm.label}</span></td>
                  <td>
                    <div class="toolbar-group" style="gap:0.3rem;">
                      ${lv.status === 'pending' ? `
                        <button type="button" class="btn btn-success-soft btn-sm" data-decide="${lv.id}" data-status="approved">موافقة</button>
                        <button type="button" class="btn btn-danger-soft btn-sm" data-decide="${lv.id}" data-status="rejected">رفض</button>
                      ` : ''}
                      ${canManage() ? `<button type="button" class="btn btn-outline btn-sm" data-del-lv="${lv.id}">حذف</button>` : ''}
                    </div>
                  </td>
                </tr>
              `;
            }).join('') : '<tr><td colspan="8" class="empty-cell">لا توجد طلبات إجازة مطابقة</td></tr>'}
          </tbody>
        </table>
      </div>
    </section>
  `;

  root.querySelectorAll('[data-st]').forEach(btn => {
    btn.addEventListener('click', () => { filterStatus = btn.dataset.st; render(root); });
  });
  root.querySelector('#btn-add-leave').addEventListener('click', () => openLeaveModal(emps, () => render(root)));
  root.querySelectorAll('[data-decide]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const st = btn.dataset.status;
      const note = prompt(st === 'approved' ? 'ملاحظة الموافقة (اختياري):' : 'سبب الرفض (اختياري):', '') ?? '';
      await api(`/api/leaves/${btn.dataset.decide}/decision`, { method: 'PUT', body: { status: st, decision_note: note } });
      toast(st === 'approved' ? 'تمت الموافقة على الإجازة وتحديث سجل الحضور' : 'تم رفض طلب الإجازة', 'success');
      window.dispatchEvent(new CustomEvent('dawami:refresh-badges'));
      render(root);
    });
  });
  root.querySelectorAll('[data-del-lv]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('حذف طلب الإجازة؟')) return;
      await api(`/api/leaves/${btn.dataset.delLv}`, { method: 'DELETE' });
      toast('تم الحذف', 'success');
      render(root);
    });
  });
}

function openLeaveModal(emps, onDone) {
  openDialog('تقديم طلب إجازة جديد', `
    <form id="lv-form" class="form-stack">
      <div class="field">
        <label for="lv-emp">الموظف <span class="req">*</span></label>
        <select id="lv-emp" name="employee_id" required>
          ${emps.map(e => `<option value="${e.id}">${esc(e.full_name)} (${esc(e.code)})</option>`).join('')}
        </select>
      </div>
      <div class="form-grid-2">
        <div class="field">
          <label for="lv-type">نوع الإجازة</label>
          <select id="lv-type" name="leave_type">
            <option value="annual">إجازة سنوية</option>
            <option value="sick">إجازة مرضية</option>
            <option value="emergency">إجازة طارئة</option>
            <option value="unpaid">بدون راتب</option>
            <option value="hourly">إجازة زمنية (ساعات)</option>
          </select>
        </div>
        <div class="field" id="lv-hours-wrap" hidden>
          <label for="lv-hours">عدد الساعات</label>
          <input type="number" id="lv-hours" name="hours" min="0.5" max="6" step="0.5" value="2">
        </div>
      </div>
      <div class="form-grid-2">
        <div class="field"><label for="lv-s">من تاريخ</label><input type="date" id="lv-s" name="start_date" value="${todayISO()}" required></div>
        <div class="field"><label for="lv-e">إلى تاريخ</label><input type="date" id="lv-e" name="end_date" value="${todayISO()}" required></div>
      </div>
      <div class="field"><label for="lv-r">السبب</label><textarea id="lv-r" name="reason" rows="2" placeholder="اذكر سبب طلب الإجازة..."></textarea></div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إلغاء</button>
        <button type="submit" class="btn btn-primary">إرسال الطلب</button>
      </div>
    </form>
  `, {
    onMount(body) {
      const sel = body.querySelector('#lv-type');
      const wrap = body.querySelector('#lv-hours-wrap');
      sel.addEventListener('change', () => { wrap.hidden = sel.value !== 'hourly'; });
      body.querySelector('#lv-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        await api('/api/leaves', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
        toast('تم تقديم طلب الإجازة بنجاح', 'success');
        window.dispatchEvent(new CustomEvent('dawami:refresh-badges'));
        closeDialog();
        onDone();
      });
    }
  });
}
