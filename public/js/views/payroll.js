import { api, canManage, closeDialog, currentMonthISO, esc, fmtIqd, isAdmin, openDialog, PROC_TYPE_META, todayISO, toast } from '../api.js';

export const meta = {
  title: 'السلف والإجراءات العامة والرواتب (IQD)',
  subtitle: 'احتساب الرواتب بالدينار العراقي مع الخصم التلقائي للتأخير والغياب والسلف',
};

let activeTab = 'payroll';
let monthKey = currentMonthISO();

export async function render(root) {
  const emps = await api('/api/employees');
  root.innerHTML = `
    <div class="toolbar">
      <div class="subtabs">
        <button type="button" class="subtab ${activeTab === 'payroll' ? 'active' : ''}" data-tab="payroll">كشف الرواتب الشهري</button>
        <button type="button" class="subtab ${activeTab === 'advances' ? 'active' : ''}" data-tab="advances">إدارة السلف</button>
        <button type="button" class="subtab ${activeTab === 'procedures' ? 'active' : ''}" data-tab="procedures">الإجراءات العامة</button>
      </div>
      <div class="toolbar-group" id="pay-actions"></div>
    </div>
    <div id="pay-content"></div>
  `;

  root.querySelectorAll('[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => { activeTab = btn.dataset.tab; render(root); });
  });

  if (activeTab === 'payroll') await renderPayroll(root);
  else if (activeTab === 'advances') await renderAdvances(root, emps);
  else await renderProcedures(root, emps);
}

async function renderPayroll(root) {
  const actions = root.querySelector('#pay-actions');
  actions.innerHTML = `
    <input type="month" id="pay-month" class="inline-filter" value="${esc(monthKey)}" aria-label="الشهر">
    <a class="btn btn-outline" href="/api/payroll/export?month=${esc(monthKey)}" target="_blank">تصدير Excel</a>
    <button type="button" class="btn btn-outline" id="btn-print-payroll">طباعة</button>
    ${canManage() ? '<button type="button" class="btn btn-primary" id="btn-gen-payroll">احتساب كشف الشهر</button>' : ''}
  `;

  const data = await api(`/api/payroll?month=${monthKey}`);
  const { run, items } = data;
  const runMeta = {
    draft: { label: 'مسودة قيد المراجعة', cls: 'badge-warn' },
    approved: { label: 'معتمد للصرف', cls: 'badge-info' },
    paid: { label: 'تم الصرف', cls: 'badge-success' },
  };
  const rm = run ? runMeta[run.status] : null;

  root.querySelector('#pay-content').innerHTML = run ? `
    <section class="kpi-grid" style="margin-block-end:1rem;">
      <div class="kpi-card kpi-primary"><span class="kpi-label">إجمالي المستحقات</span><span class="kpi-value" style="font-size:1.35rem;">${fmtIqd(run.total_gross_iqd)}</span><span class="kpi-foot">${run.employee_count} موظف</span></div>
      <div class="kpi-card kpi-danger"><span class="kpi-label">إجمالي الاستقطاعات</span><span class="kpi-value" style="font-size:1.35rem;">${fmtIqd(run.total_deductions_iqd)}</span><span class="kpi-foot">تأخير + غياب + جزاءات + سلف</span></div>
      <div class="kpi-card kpi-success"><span class="kpi-label">صافي الرواتب المستحق</span><span class="kpi-value" style="font-size:1.35rem;">${fmtIqd(run.total_net_iqd)}</span><span class="kpi-foot"><span class="badge ${rm.cls}">${rm.label}</span></span></div>
    </section>

    <div class="toolbar no-print" style="margin-block-end:0.75rem;">
      <span style="font-size:0.85rem;color:var(--text-muted);">كشف رواتب شهر <strong class="mono">${esc(monthKey)}</strong></span>
      ${isAdmin() && run.status !== 'paid' ? `
        <div class="toolbar-group">
          ${run.status === 'draft' ? `<button type="button" class="btn btn-outline btn-sm" data-run-status="approved" data-run-id="${run.id}">اعتماد الكشف</button>` : ''}
          <button type="button" class="btn btn-success btn-sm" data-run-status="paid" data-run-id="${run.id}">تأكيد الصرف (وخصم أقساط السلف)</button>
        </div>
      ` : ''}
    </div>

    <section class="card card-flush">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>الموظف</th>
              <th>الأساسي</th>
              <th>حضور / غياب</th>
              <th>الإضافي</th>
              <th>المكافآت</th>
              <th>خصم تأخير</th>
              <th>خصم غياب</th>
              <th>جزاءات</th>
              <th>قسط سلفة</th>
              <th>الصافي (IQD)</th>
              <th class="no-print">قسيمة</th>
            </tr>
          </thead>
          <tbody>
            ${items.map(it => `
              <tr>
                <td><strong>${esc(it.full_name)}</strong><div style="font-size:0.74rem;color:var(--text-muted);">${esc(it.branch_name || '')}</div></td>
                <td class="num-cell">${fmtIqd(it.base_salary_iqd)}</td>
                <td class="num-cell"><span class="badge badge-success">${it.present_days}</span> / <span class="badge ${it.absent_days ? 'badge-danger' : 'badge-neutral'}">${it.absent_days}</span></td>
                <td class="num-cell" style="color:var(--success);">${fmtIqd(it.overtime_pay_iqd)}</td>
                <td class="num-cell" style="color:var(--success);">${fmtIqd(it.bonus_iqd)}</td>
                <td class="num-cell" style="color:${it.late_deduction_iqd ? 'var(--warn)' : 'inherit'};">${fmtIqd(it.late_deduction_iqd)}</td>
                <td class="num-cell" style="color:${it.absence_deduction_iqd ? 'var(--danger)' : 'inherit'};">${fmtIqd(it.absence_deduction_iqd)}</td>
                <td class="num-cell">${fmtIqd(it.penalty_iqd)}</td>
                <td class="num-cell">${fmtIqd(it.advance_deduction_iqd)}</td>
                <td class="num-cell"><strong>${fmtIqd(it.net_salary_iqd)}</strong></td>
                <td class="no-print"><button type="button" class="btn btn-outline btn-sm" data-slip='${esc(JSON.stringify(it))}'>قسيمة</button></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </section>
  ` : `
    <div class="card empty-cell">
      لا يوجد كشف رواتب محسوب لشهر <strong>${esc(monthKey)}</strong> بعد.<br>
      <button type="button" class="btn btn-primary" style="margin-block-start:0.85rem;" id="btn-gen-empty">احتساب كشف الرواتب الآن</button>
    </div>
  `;

  root.querySelector('#pay-month').addEventListener('change', (e) => { monthKey = e.target.value; renderPayroll(root); });
  root.querySelector('#btn-print-payroll').addEventListener('click', () => {
    document.getElementById('print-report-title').textContent = `كشف الرواتب الشهري — ${monthKey}`;
    window.print();
  });
  const gen = async () => {
    try {
      await api('/api/payroll/generate', { method: 'POST', body: { month: monthKey } });
      toast(`تم احتساب كشف رواتب شهر ${monthKey} بنجاح`, 'success');
      renderPayroll(root);
    } catch (err) { toast(err.message, 'error'); }
  };
  root.querySelector('#btn-gen-payroll')?.addEventListener('click', gen);
  root.querySelector('#btn-gen-empty')?.addEventListener('click', gen);
  root.querySelectorAll('[data-run-status]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const st = btn.dataset.runStatus;
      if (st === 'paid' && !confirm('سيتم تأكيد صرف الرواتب وخصم أقساط السلف تلقائياً. متابعة؟')) return;
      await api(`/api/payroll/${btn.dataset.runId}/status`, { method: 'POST', body: { status: st } });
      toast(st === 'paid' ? 'تم تأكيد الصرف وخصم أقساط السلف' : 'تم اعتماد كشف الرواتب', 'success');
      renderPayroll(root);
    });
  });
  root.querySelectorAll('[data-slip]').forEach(btn => {
    btn.addEventListener('click', () => openPayslip(JSON.parse(btn.dataset.slip)));
  });
}

function openPayslip(it) {
  openDialog(`قسيمة راتب — ${it.full_name}`, `
    <div class="form-stack">
      <div class="entity-kv">
        <div><span>الشهر</span><strong class="mono">${esc(monthKey)}</strong></div>
        <div><span>الرمز الوظيفي</span><strong class="mono">${esc(it.emp_code)}</strong></div>
        <div><span>الفرع / القسم</span><strong>${esc(it.branch_name || '')} / ${esc(it.dept_name || '')}</strong></div>
        <div><span>حضور / غياب / إجازة</span><strong>${it.present_days} / ${it.absent_days} / ${it.leave_days}</strong></div>
      </div>
      <table>
        <tbody>
          <tr><td>الراتب الأساسي</td><td class="num-cell"><strong>${fmtIqd(it.base_salary_iqd)}</strong></td></tr>
          <tr><td>بدل العمل الإضافي (${it.overtime_minutes} د)</td><td class="num-cell" style="color:var(--success);">+ ${fmtIqd(it.overtime_pay_iqd)}</td></tr>
          <tr><td>المكافآت</td><td class="num-cell" style="color:var(--success);">+ ${fmtIqd(it.bonus_iqd)}</td></tr>
          <tr><td>استقطاع التأخير (${it.late_minutes} د)</td><td class="num-cell" style="color:var(--danger);">- ${fmtIqd(it.late_deduction_iqd)}</td></tr>
          <tr><td>استقطاع الغياب (${it.absent_days} يوم)</td><td class="num-cell" style="color:var(--danger);">- ${fmtIqd(it.absence_deduction_iqd)}</td></tr>
          <tr><td>الجزاءات والاستقطاعات</td><td class="num-cell" style="color:var(--danger);">- ${fmtIqd(it.penalty_iqd)}</td></tr>
          <tr><td>قسط السلفة الشهري</td><td class="num-cell" style="color:var(--danger);">- ${fmtIqd(it.advance_deduction_iqd)}</td></tr>
          <tr style="background:var(--primary-soft);"><td><strong>صافي الراتب المستحق</strong></td><td class="num-cell"><strong style="font-size:1.1rem;color:var(--primary-text);">${fmtIqd(it.net_salary_iqd)}</strong></td></tr>
        </tbody>
      </table>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إغلاق</button>
        <button type="button" class="btn btn-primary" onclick="window.print()">طباعة القسيمة</button>
      </div>
    </div>
  `);
}

async function renderAdvances(root, emps) {
  root.querySelector('#pay-actions').innerHTML = canManage() ? '<button type="button" class="btn btn-primary" id="btn-add-adv">+ إضافة سلفة</button>' : '';
  const advs = await api('/api/advances');
  root.querySelector('#pay-content').innerHTML = `
    <section class="card card-flush">
      <div class="table-wrap">
        <table>
          <thead><tr><th>الموظف</th><th>مبلغ السلفة</th><th>القسط الشهري</th><th>المسدد</th><th>المتبقي</th><th>التاريخ</th><th>السبب</th><th>الحالة</th>${canManage() ? '<th>إجراء</th>' : ''}</tr></thead>
          <tbody>
            ${advs.length ? advs.map(a => `
              <tr>
                <td><strong>${esc(a.full_name)}</strong></td>
                <td class="num-cell">${fmtIqd(a.amount_iqd)}</td>
                <td class="num-cell">${fmtIqd(a.monthly_installment_iqd)}</td>
                <td class="num-cell" style="color:var(--success);">${fmtIqd(a.paid_iqd)}</td>
                <td class="num-cell" style="color:${a.remaining_iqd ? 'var(--danger)' : 'inherit'};font-weight:600;">${fmtIqd(a.remaining_iqd)}</td>
                <td class="mono">${esc(a.request_date)}</td>
                <td>${esc(a.reason || '—')}</td>
                <td><span class="badge ${a.status === 'paid' ? 'badge-success' : 'badge-warn'}">${a.status === 'paid' ? 'مسددة' : 'نشطة'}</span></td>
                ${canManage() ? `<td>${a.status === 'active' ? `<button type="button" class="btn btn-outline btn-sm" data-pay-adv="${a.id}">تسديد قسط</button>` : '—'}</td>` : ''}
              </tr>
            `).join('') : '<tr><td colspan="9" class="empty-cell">لا توجد سلف مسجلة</td></tr>'}
          </tbody>
        </table>
      </div>
    </section>
  `;
  root.querySelector('#btn-add-adv')?.addEventListener('click', () => {
    openDialog('إضافة سلفة جديدة', `
      <form id="adv-form" class="form-stack">
        <div class="field"><label for="av-emp">الموظف</label><select id="av-emp" name="employee_id" required>${emps.map(e => `<option value="${e.id}">${esc(e.full_name)}</option>`).join('')}</select></div>
        <div class="form-grid-2">
          <div class="field"><label for="av-amt">مبلغ السلفة (IQD)</label><input type="number" id="av-amt" name="amount_iqd" min="25000" step="25000" required value="500000"></div>
          <div class="field"><label for="av-inst">القسط الشهري (IQD)</label><input type="number" id="av-inst" name="monthly_installment_iqd" min="25000" step="25000" required value="125000"></div>
        </div>
        <div class="form-grid-2">
          <div class="field"><label for="av-dt">تاريخ السلفة</label><input type="date" id="av-dt" name="request_date" value="${todayISO()}"></div>
          <div class="field"><label for="av-rs">السبب</label><input id="av-rs" name="reason" placeholder="ظرف طارئ / صيانة..."></div>
        </div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إلغاء</button>
          <button type="submit" class="btn btn-primary">تسجيل السلفة</button>
        </div>
      </form>
    `, {
      onMount(body) {
        body.querySelector('#adv-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          await api('/api/advances', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
          toast('تم تسجيل السلفة بنجاح', 'success');
          closeDialog();
          renderAdvances(root, emps);
        });
      }
    });
  });
  root.querySelectorAll('[data-pay-adv]').forEach(btn => {
    btn.addEventListener('click', async () => {
      await api(`/api/advances/${btn.dataset.payAdv}/pay`, { method: 'POST', body: {} });
      toast('تم تسجيل سداد قسط السلفة', 'success');
      renderAdvances(root, emps);
    });
  });
}

async function renderProcedures(root, emps) {
  root.querySelector('#pay-actions').innerHTML = canManage() ? '<button type="button" class="btn btn-primary" id="btn-add-proc">+ تسجيل إجراء</button>' : '';
  const procs = await api('/api/procedures');
  root.querySelector('#pay-content').innerHTML = `
    <section class="card card-flush">
      <div class="table-wrap">
        <table>
          <thead><tr><th>التاريخ</th><th>الموظف</th><th>نوع الإجراء</th><th>العنوان</th><th>المبلغ (IQD)</th><th>ملاحظات</th>${canManage() ? '<th>إجراء</th>' : ''}</tr></thead>
          <tbody>
            ${procs.length ? procs.map(p => {
              const pm = PROC_TYPE_META[p.proc_type] || { label: p.proc_type, cls: 'badge-neutral' };
              return `
                <tr>
                  <td class="mono">${esc(p.effective_date)}</td>
                  <td><strong>${esc(p.full_name)}</strong></td>
                  <td><span class="badge ${pm.cls}">${pm.label}</span></td>
                  <td>${esc(p.title)}</td>
                  <td class="num-cell">${p.amount_iqd ? fmtIqd(p.amount_iqd) : '—'}</td>
                  <td>${esc(p.notes || '—')}</td>
                  ${canManage() ? `<td><button type="button" class="btn btn-danger-soft btn-sm" data-del-pr="${p.id}">حذف</button></td>` : ''}
                </tr>
              `;
            }).join('') : '<tr><td colspan="7" class="empty-cell">لا توجد إجراءات عامة مسجلة</td></tr>'}
          </tbody>
        </table>
      </div>
    </section>
  `;
  root.querySelector('#btn-add-proc')?.addEventListener('click', () => {
    openDialog('إضافة إجراء إداري أو مالي', `
      <form id="pr-form" class="form-stack">
        <div class="field"><label for="pr-emp">الموظف</label><select id="pr-emp" name="employee_id" required>${emps.map(e => `<option value="${e.id}">${esc(e.full_name)}</option>`).join('')}</select></div>
        <div class="form-grid-2">
          <div class="field">
            <label for="pr-type">نوع الإجراء</label>
            <select id="pr-type" name="proc_type">
              <option value="bonus">مكافأة مالية</option>
              <option value="deduction">استقطاع مالي</option>
              <option value="penalty">غرامة / جزاء</option>
              <option value="warning">إنذار إداري</option>
              <option value="commendation">كتاب شكر وتقدير</option>
            </select>
          </div>
          <div class="field"><label for="pr-dt">التاريخ</label><input type="date" id="pr-dt" name="effective_date" value="${todayISO()}"></div>
        </div>
        <div class="form-grid-2">
          <div class="field"><label for="pr-title">العنوان <span class="req">*</span></label><input id="pr-title" name="title" required placeholder="مكافأة تميز / تنبيه..."></div>
          <div class="field"><label for="pr-amt">المبلغ (IQD)</label><input type="number" id="pr-amt" name="amount_iqd" min="0" step="5000" value="0"></div>
        </div>
        <div class="field"><label for="pr-note">ملاحظات</label><textarea id="pr-note" name="notes" rows="2"></textarea></div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إلغاء</button>
          <button type="submit" class="btn btn-primary">حفظ الإجراء</button>
        </div>
      </form>
    `, {
      onMount(body) {
        body.querySelector('#pr-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          await api('/api/procedures', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
          toast('تم تسجيل الإجراء العام', 'success');
          closeDialog();
          renderProcedures(root, emps);
        });
      }
    });
  });
  root.querySelectorAll('[data-del-pr]').forEach(btn => {
    btn.addEventListener('click', async () => {
      await api(`/api/procedures/${btn.dataset.delPr}`, { method: 'DELETE' });
      toast('تم حذف الإجراء', 'success');
      renderProcedures(root, emps);
    });
  });
}
