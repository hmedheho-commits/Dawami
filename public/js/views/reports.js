import { api, currentMonthISO, esc, fmtMin, fmtTime, statusBadge } from '../api.js';

export const meta = {
  title: 'التقارير والطباعة والتصدير',
  subtitle: 'تقرير الحضور الشهري، ملخص الموظف التفصيلي، وتقرير التأخيرات والغيابات',
};

let activeTab = 'monthly';
let monthKey = currentMonthISO();
let filterBranch = '';
let selectedEmpId = '';

export async function render(root) {
  const [branches, emps] = await Promise.all([api('/api/branches'), api('/api/employees')]);
  if (!selectedEmpId && emps.length) selectedEmpId = String(emps[0].id);

  root.innerHTML = `
    <div class="toolbar no-print">
      <div class="subtabs">
        <button type="button" class="subtab ${activeTab === 'monthly' ? 'active' : ''}" data-tab="monthly">التقرير الشهري</button>
        <button type="button" class="subtab ${activeTab === 'employee' ? 'active' : ''}" data-tab="employee">ملخص تقرير الموظف</button>
        <button type="button" class="subtab ${activeTab === 'delays' ? 'active' : ''}" data-tab="delays">التأخيرات والغيابات</button>
      </div>
      <div class="toolbar-group">
        <input type="month" id="rep-month" class="inline-filter" value="${esc(monthKey)}">
        <a class="btn btn-outline" href="/api/reports/export?month=${esc(monthKey)}" target="_blank">تصدير Excel</a>
        <button type="button" class="btn btn-primary" id="btn-print-rep">طباعة التقرير</button>
      </div>
    </div>

    <div id="rep-filter-row" class="no-print"></div>
    <div id="rep-content"></div>
  `;

  root.querySelectorAll('[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => { activeTab = btn.dataset.tab; render(root); });
  });
  root.querySelector('#rep-month').addEventListener('change', (e) => { monthKey = e.target.value; render(root); });
  root.querySelector('#btn-print-rep').addEventListener('click', () => {
    document.getElementById('print-report-title').textContent = `${meta.title} — ${monthKey}`;
    window.print();
  });

  if (activeTab === 'monthly' || activeTab === 'delays') {
    root.querySelector('#rep-filter-row').innerHTML = `
      <select id="rep-br" class="inline-filter">
        <option value="">كل الفروع</option>
        ${branches.map(b => `<option value="${b.id}" ${String(b.id) === String(filterBranch) ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
      </select>
    `;
    root.querySelector('#rep-br').addEventListener('change', (e) => { filterBranch = e.target.value; render(root); });

    const data = await api(`/api/reports/monthly?month=${monthKey}${filterBranch ? `&branch_id=${filterBranch}` : ''}`);
    const rows = activeTab === 'delays'
      ? data.rows.filter(r => r.late_minutes > 0 || r.absent_days > 0).sort((a, b) => (b.absent_days * 1000 + b.late_minutes) - (a.absent_days * 1000 + a.late_minutes))
      : data.rows;

    root.querySelector('#rep-content').innerHTML = `
      <section class="card card-flush">
        <div class="card-header">
          <div>
            <h2 class="card-title">${activeTab === 'delays' ? 'تقرير التأخيرات والغيابات' : 'ملخص الحضور الشهري'} (${esc(monthKey)})</h2>
            <p class="card-subtitle">إجمالي الموظفين بالتقرير: ${rows.length}</p>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>الرمز</th>
                <th>اسم الموظف</th>
                <th>الفرع</th>
                <th>أيام الحضور</th>
                <th>أيام التأخير</th>
                <th>أيام الغياب</th>
                <th>الإجازات</th>
                <th>إجمالي التأخير</th>
                <th>الإضافي</th>
                <th>ساعات العمل</th>
              </tr>
            </thead>
            <tbody>
              ${rows.length ? rows.map(r => `
                <tr>
                  <td class="mono">${esc(r.code)}</td>
                  <td><strong>${esc(r.full_name)}</strong><div style="font-size:0.75rem;color:var(--text-muted);">${esc(r.dept_name || '')}</div></td>
                  <td>${esc(r.branch_name || '—')}</td>
                  <td class="num-cell"><span class="badge badge-success">${r.present_days}</span></td>
                  <td class="num-cell"><span class="badge ${r.late_days ? 'badge-warn' : 'badge-neutral'}">${r.late_days}</span></td>
                  <td class="num-cell"><span class="badge ${r.absent_days ? 'badge-danger' : 'badge-neutral'}">${r.absent_days}</span></td>
                  <td class="num-cell">${r.leave_days}</td>
                  <td class="num-cell">${fmtMin(r.late_minutes)}</td>
                  <td class="num-cell" style="color:var(--success);">${fmtMin(r.overtime_minutes)}</td>
                  <td class="num-cell"><strong>${(r.worked_minutes / 60).toFixed(1)} س</strong></td>
                </tr>
              `).join('') : '<tr><td colspan="10" class="empty-cell">لا توجد بيانات مطابقة</td></tr>'}
            </tbody>
          </table>
        </div>
      </section>
    `;
  } else {
    root.querySelector('#rep-filter-row').innerHTML = `
      <select id="rep-emp" class="inline-filter" style="min-inline-size:260px;">
        ${emps.map(e => `<option value="${e.id}" ${String(e.id) === String(selectedEmpId) ? 'selected' : ''}>${esc(e.full_name)} (${esc(e.code)})</option>`).join('')}
      </select>
    `;
    root.querySelector('#rep-emp').addEventListener('change', (e) => { selectedEmpId = e.target.value; render(root); });
    if (!selectedEmpId) return;

    const data = await api(`/api/reports/employee/${selectedEmpId}?month=${monthKey}`);
    const { employee, summary, daily } = data;
    root.querySelector('#rep-content').innerHTML = `
      <section class="card" style="margin-block-end:1rem;">
        <div class="card-header">
          <div>
            <h2 class="card-title">${esc(employee.full_name)} — ${esc(employee.job_title)}</h2>
            <p class="card-subtitle">${esc(employee.branch_name || '')} • ${esc(employee.dept_name || '')} • الشفت: ${esc(employee.shift_name || '')} (${esc(employee.start_time || '')}-${esc(employee.end_time || '')})</p>
          </div>
          <span class="badge badge-primary mono">${esc(employee.code)}</span>
        </div>
        <div class="kpi-grid">
          <div class="kpi-card kpi-success"><span class="kpi-label">أيام الحضور</span><span class="kpi-value">${summary.present_days}</span></div>
          <div class="kpi-card kpi-warn"><span class="kpi-label">أيام التأخير</span><span class="kpi-value">${summary.late_days}</span><span class="kpi-foot">${fmtMin(summary.late_minutes)}</span></div>
          <div class="kpi-card kpi-danger"><span class="kpi-label">أيام الغياب</span><span class="kpi-value">${summary.absent_days}</span></div>
          <div class="kpi-card kpi-info"><span class="kpi-label">الإجازات</span><span class="kpi-value">${summary.leave_days}</span></div>
          <div class="kpi-card kpi-primary"><span class="kpi-label">الإضافي</span><span class="kpi-value" style="font-size:1.3rem;">${fmtMin(summary.overtime_minutes)}</span><span class="kpi-foot">إجمالي: ${(summary.worked_minutes / 60).toFixed(1)} ساعة</span></div>
        </div>
      </section>

      <section class="card card-flush">
        <div class="table-wrap">
          <table>
            <thead><tr><th>التاريخ</th><th>الدخول</th><th>الخروج</th><th>العمل الفعلي</th><th>التأخير</th><th>الإضافي</th><th>الحالة</th><th>ملاحظة</th></tr></thead>
            <tbody>
              ${daily.map(d => `
                <tr>
                  <td class="mono">${esc(d.work_date)}</td>
                  <td class="mono num-cell">${fmtTime(d.first_in)}</td>
                  <td class="mono num-cell">${fmtTime(d.last_out)}</td>
                  <td class="num-cell">${fmtMin(d.worked_minutes)}</td>
                  <td class="num-cell">${fmtMin(d.late_minutes)}</td>
                  <td class="num-cell">${fmtMin(d.overtime_minutes)}</td>
                  <td>${statusBadge(d.status)}</td>
                  <td>${esc(d.note || '')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </section>
    `;
  }
}
