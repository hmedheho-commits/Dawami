import { api, canManage, closeDialog, esc, fmtIqd, openDialog, todayISO, toast } from '../api.js';

export const meta = {
  title: 'الموظفون والفروع والأقسام',
  subtitle: 'إدارة الملفات الوظيفية، الطاقة الاستيعابية للفروع، والاستيراد من Excel',
};

let activeTab = 'employees';
let filterBranch = '';
let filterQ = '';

export async function render(root) {
  const [branches, depts, shifts] = await Promise.all([
    api('/api/branches'), api('/api/departments'), api('/api/shifts')
  ]);

  root.innerHTML = `
    <div class="toolbar">
      <div class="subtabs" role="tablist">
        <button type="button" class="subtab ${activeTab === 'employees' ? 'active' : ''}" data-tab="employees">الموظفون</button>
        <button type="button" class="subtab ${activeTab === 'branches' ? 'active' : ''}" data-tab="branches">الفروع (${branches.length})</button>
        <button type="button" class="subtab ${activeTab === 'departments' ? 'active' : ''}" data-tab="departments">الأقسام (${depts.length})</button>
      </div>
      <div class="toolbar-group" id="emp-actions">
        ${activeTab === 'employees' ? `
          <a class="btn btn-outline" href="/api/employees/export" target="_blank">تصدير Excel</a>
          ${canManage() ? '<button type="button" class="btn btn-outline" id="btn-import-xlsx">استيراد Excel</button>' : ''}
          ${canManage() ? '<button type="button" class="btn btn-primary" id="btn-add-emp">+ إضافة موظف</button>' : ''}
        ` : activeTab === 'branches' && canManage() ? `
          <button type="button" class="btn btn-primary" id="btn-add-branch">+ إضافة فرع</button>
        ` : activeTab === 'departments' && canManage() ? `
          <button type="button" class="btn btn-primary" id="btn-add-dept">+ إضافة قسم</button>
        ` : ''}
      </div>
    </div>
    <div id="emp-content"></div>
  `;

  root.querySelectorAll('[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => { activeTab = btn.dataset.tab; render(root); });
  });

  if (activeTab === 'employees') {
    await renderEmployees(root, branches, depts, shifts);
    root.querySelector('#btn-add-emp')?.addEventListener('click', () => openEmployeeModal(null, branches, depts, shifts, () => render(root)));
    root.querySelector('#btn-import-xlsx')?.addEventListener('click', () => openImportModal(() => render(root)));
  } else if (activeTab === 'branches') {
    renderBranches(root, branches);
    root.querySelector('#btn-add-branch')?.addEventListener('click', () => openBranchModal(null, () => render(root)));
  } else {
    renderDepartments(root, depts, branches);
    root.querySelector('#btn-add-dept')?.addEventListener('click', () => openDeptModal(branches, () => render(root)));
  }
}

async function renderEmployees(root, branches, depts, shifts) {
  const qs = new URLSearchParams();
  if (filterBranch) qs.set('branch_id', filterBranch);
  if (filterQ) qs.set('q', filterQ);
  const emps = await api(`/api/employees?${qs}`);

  const box = root.querySelector('#emp-content');
  box.innerHTML = `
    <search class="card" style="padding:0.85rem 1rem;margin-block-end:1rem;">
      <div class="toolbar-group">
        <select id="ef-branch" class="inline-filter">
          <option value="">كل الفروع</option>
          ${branches.map(b => `<option value="${b.id}" ${String(b.id) === String(filterBranch) ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
        </select>
        <input type="search" id="ef-q" class="search-input" value="${esc(filterQ)}" placeholder="ابحث بالاسم، الرمز، رقم البصمة، الهاتف...">
        <button type="button" class="btn btn-outline btn-sm" id="ef-search">بحث</button>
        <span class="badge badge-neutral tabular" style="margin-inline-start:auto;">العدد: ${emps.length} موظف</span>
      </div>
    </search>

    <section class="card card-flush">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>الرمز</th>
              <th>رقم البصمة</th>
              <th>الموظف</th>
              <th>الفرع / القسم</th>
              <th>الشفت</th>
              <th>الراتب الأساسي</th>
              <th>الهاتف</th>
              <th>الحالة</th>
              ${canManage() ? '<th>إجراءات</th>' : ''}
            </tr>
          </thead>
          <tbody>
            ${emps.length ? emps.map(e => `
              <tr>
                <td class="mono">${esc(e.code)}</td>
                <td class="mono"><span class="badge badge-neutral">${esc(e.device_user_id)}</span></td>
                <td><strong>${esc(e.full_name)}</strong><div style="font-size:0.76rem;color:var(--text-muted);">${esc(e.job_title)}</div></td>
                <td>${esc(e.branch_name || '—')}<div style="font-size:0.76rem;color:var(--text-muted);">${esc(e.dept_name || '')}</div></td>
                <td>${esc(e.shift_name || '—')}</td>
                <td class="num-cell" style="font-weight:600;">${fmtIqd(e.base_salary_iqd)}</td>
                <td class="mono">${esc(e.phone || '—')}</td>
                <td><span class="badge ${e.status === 'active' ? 'badge-success' : 'badge-danger'}">${e.status === 'active' ? 'نشط' : 'غير نشط'}</span></td>
                ${canManage() ? `
                  <td>
                    <div class="toolbar-group" style="gap:0.3rem;">
                      <button type="button" class="btn btn-outline btn-sm" data-edit-emp='${esc(JSON.stringify(e))}'>تعديل</button>
                      <button type="button" class="btn btn-danger-soft btn-sm" data-del-emp="${e.id}" data-name="${esc(e.full_name)}">حذف</button>
                    </div>
                  </td>
                ` : ''}
              </tr>
            `).join('') : '<tr><td colspan="9" class="empty-cell">لا يوجد موظفون مطابقون للبحث</td></tr>'}
          </tbody>
        </table>
      </div>
    </section>
  `;

  box.querySelector('#ef-branch').addEventListener('change', (e) => { filterBranch = e.target.value; renderEmployees(root, branches, depts, shifts); });
  box.querySelector('#ef-search').addEventListener('click', () => { filterQ = box.querySelector('#ef-q').value; renderEmployees(root, branches, depts, shifts); });
  box.querySelector('#ef-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { filterQ = e.target.value; renderEmployees(root, branches, depts, shifts); } });
  box.querySelectorAll('[data-edit-emp]').forEach(btn => {
    btn.addEventListener('click', () => openEmployeeModal(JSON.parse(btn.dataset.editEmp), branches, depts, shifts, () => render(root)));
  });
  box.querySelectorAll('[data-del-emp]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm(`هل أنت متأكد من حذف الموظف "${btn.dataset.name}"؟`)) return;
      await api(`/api/employees/${btn.dataset.delEmp}`, { method: 'DELETE' });
      toast('تم حذف الموظف', 'success');
      render(root);
    });
  });
}

function renderBranches(root, branches) {
  root.querySelector('#emp-content').innerHTML = `
    <div class="grid-auto">
      ${branches.map(b => {
        const pct = b.capacity ? Math.min(100, Math.round((b.employee_count / b.capacity) * 100)) : 0;
        return `
          <article class="entity-card">
            <div class="entity-top">
              <div>
                <h3 class="entity-title">${esc(b.name)}</h3>
                <p class="entity-sub">${esc(b.city)} • ${esc(b.address || 'بدون عنوان')}</p>
              </div>
              <span class="badge badge-primary tabular">${b.employee_count} / ${b.capacity}</span>
            </div>
            <div class="progress-track"><div class="progress-fill" style="inline-size:${pct}%"></div></div>
            <div class="entity-kv">
              <div><span>مدير الفرع</span><strong>${esc(b.manager_name || '—')}</strong></div>
              <div><span>أجهزة البصمة</span><strong>${b.device_count} جهاز</strong></div>
              <div><span>الأقسام</span><strong>${b.dept_count} قسم</strong></div>
              <div><span>الهاتف</span><strong class="mono">${esc(b.phone || '—')}</strong></div>
            </div>
            ${canManage() ? `
              <div class="entity-actions">
                <button type="button" class="btn btn-outline btn-sm" data-edit-branch='${esc(JSON.stringify(b))}'>تعديل</button>
              </div>
            ` : ''}
          </article>
        `;
      }).join('')}
    </div>
  `;
  root.querySelectorAll('[data-edit-branch]').forEach(btn => {
    btn.addEventListener('click', () => openBranchModal(JSON.parse(btn.dataset.editBranch), () => render(root)));
  });
}

function renderDepartments(root, depts, branches) {
  root.querySelector('#emp-content').innerHTML = `
    <section class="card card-flush">
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>اسم القسم</th><th>الفرع</th><th>عدد الموظفين</th><th>الطاقة الاستيعابية</th>${canManage() ? '<th>إجراء</th>' : ''}</tr>
          </thead>
          <tbody>
            ${depts.map(d => `
              <tr>
                <td><strong>${esc(d.name)}</strong></td>
                <td>${esc(d.branch_name || 'مشترك لجميع الفروع')}</td>
                <td class="num-cell">${d.employee_count}</td>
                <td class="num-cell">${d.capacity}</td>
                ${canManage() ? `<td><button type="button" class="btn btn-danger-soft btn-sm" data-del-dept="${d.id}">حذف</button></td>` : ''}
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </section>
  `;
  root.querySelectorAll('[data-del-dept]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('حذف هذا القسم؟')) return;
      await api(`/api/departments/${btn.dataset.delDept}`, { method: 'DELETE' });
      toast('تم حذف القسم', 'success');
      render(root);
    });
  });
}

function openEmployeeModal(emp, branches, depts, shifts, onDone) {
  const isEdit = !!emp;
  openDialog(isEdit ? `تعديل بيانات: ${emp.full_name}` : 'إضافة موظف جديد', `
    <form id="emp-form" class="form-stack">
      <div class="form-grid-2">
        <div class="field">
          <label for="em-name">الاسم الكامل <span class="req">*</span></label>
          <input id="em-name" name="full_name" required value="${esc(emp?.full_name || '')}">
        </div>
        <div class="field">
          <label for="em-title">المسمى الوظيفي</label>
          <input id="em-title" name="job_title" value="${esc(emp?.job_title || '')}">
        </div>
      </div>
      <div class="form-grid-3">
        <div class="field">
          <label for="em-code">الرمز الوظيفي <span class="req">*</span></label>
          <input id="em-code" name="code" class="mono" required value="${esc(emp?.code || `EMP-${Math.floor(100 + Math.random() * 899)}`)}">
        </div>
        <div class="field">
          <label for="em-devuid">رقم البصمة بالجهاز <span class="req">*</span></label>
          <input id="em-devuid" name="device_user_id" class="mono" required value="${esc(emp?.device_user_id || Math.floor(400 + Math.random() * 599))}">
        </div>
        <div class="field">
          <label for="em-salary">الراتب الأساسي (IQD)</label>
          <input id="em-salary" name="base_salary_iqd" type="number" min="0" step="25000" value="${emp?.base_salary_iqd ?? 900000}">
        </div>
      </div>
      <div class="form-grid-3">
        <div class="field">
          <label for="em-branch">الفرع</label>
          <select id="em-branch" name="branch_id">
            ${branches.map(b => `<option value="${b.id}" ${emp?.branch_id == b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="em-dept">القسم</label>
          <select id="em-dept" name="department_id">
            ${depts.map(d => `<option value="${d.id}" ${emp?.department_id == d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="em-shift">الشفت الافتراضي</label>
          <select id="em-shift" name="shift_id">
            ${shifts.map(s => `<option value="${s.id}" ${emp?.shift_id == s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="form-grid-3">
        <div class="field">
          <label for="em-phone">الهاتف</label>
          <input id="em-phone" name="phone" value="${esc(emp?.phone || '')}" placeholder="0770xxxxxxx">
        </div>
        <div class="field">
          <label for="em-hire">تاريخ التعيين</label>
          <input id="em-hire" name="hire_date" type="date" value="${esc(emp?.hire_date || todayISO())}">
        </div>
        <div class="field">
          <label for="em-status">الحالة</label>
          <select id="em-status" name="status">
            <option value="active" ${(emp?.status || 'active') === 'active' ? 'selected' : ''}>نشط</option>
            <option value="inactive" ${emp?.status === 'inactive' ? 'selected' : ''}>موقوف مؤقتاً</option>
            <option value="terminated" ${emp?.status === 'terminated' ? 'selected' : ''}>منتهي الخدمة</option>
          </select>
        </div>
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إلغاء</button>
        <button type="submit" class="btn btn-primary">${isEdit ? 'حفظ التعديلات' : 'إضافة الموظف'}</button>
      </div>
    </form>
  `, {
    wide: true,
    onMount(body) {
      body.querySelector('#emp-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = Object.fromEntries(new FormData(e.target));
        try {
          if (isEdit) await api(`/api/employees/${emp.id}`, { method: 'PUT', body: fd });
          else await api('/api/employees', { method: 'POST', body: fd });
          toast(isEdit ? 'تم تحديث بيانات الموظف' : 'تمت إضافة الموظف بنجاح', 'success');
          closeDialog();
          onDone();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }
  });
}

function openBranchModal(branch, onDone) {
  const isEdit = !!branch;
  openDialog(isEdit ? 'تعديل فرع' : 'إضافة فرع جديد', `
    <form id="br-form" class="form-stack">
      <div class="form-grid-2">
        <div class="field"><label for="br-name">اسم الفرع <span class="req">*</span></label><input id="br-name" name="name" required value="${esc(branch?.name || '')}"></div>
        <div class="field"><label for="br-city">المحافظة</label><input id="br-city" name="city" value="${esc(branch?.city || 'بغداد')}"></div>
      </div>
      <div class="field"><label for="br-addr">العنوان</label><input id="br-addr" name="address" value="${esc(branch?.address || '')}"></div>
      <div class="form-grid-3">
        <div class="field"><label for="br-cap">الطاقة الاستيعابية</label><input id="br-cap" name="capacity" type="number" min="1" value="${branch?.capacity ?? 50}"></div>
        <div class="field"><label for="br-mgr">مدير الفرع</label><input id="br-mgr" name="manager_name" value="${esc(branch?.manager_name || '')}"></div>
        <div class="field"><label for="br-ph">الهاتف</label><input id="br-ph" name="phone" value="${esc(branch?.phone || '')}"></div>
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إلغاء</button>
        <button type="submit" class="btn btn-primary">حفظ الفرع</button>
      </div>
    </form>
  `, {
    onMount(body) {
      body.querySelector('#br-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = Object.fromEntries(new FormData(e.target));
        if (isEdit) await api(`/api/branches/${branch.id}`, { method: 'PUT', body: fd });
        else await api('/api/branches', { method: 'POST', body: fd });
        toast('تم حفظ بيانات الفرع', 'success');
        closeDialog();
        onDone();
      });
    }
  });
}

function openDeptModal(branches, onDone) {
  openDialog('إضافة قسم جديد', `
    <form id="dp-form" class="form-stack">
      <div class="field"><label for="dp-name">اسم القسم <span class="req">*</span></label><input id="dp-name" name="name" required></div>
      <div class="form-grid-2">
        <div class="field">
          <label for="dp-br">الفرع</label>
          <select id="dp-br" name="branch_id">
            <option value="">مشترك لكل الفروع</option>
            ${branches.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label for="dp-cap">الطاقة الاستيعابية</label><input id="dp-cap" name="capacity" type="number" min="1" value="25"></div>
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إلغاء</button>
        <button type="submit" class="btn btn-primary">إضافة القسم</button>
      </div>
    </form>
  `, {
    onMount(body) {
      body.querySelector('#dp-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        await api('/api/departments', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
        toast('تمت إضافة القسم', 'success');
        closeDialog();
        onDone();
      });
    }
  });
}

function openImportModal(onDone) {
  openDialog('استيراد الموظفين من Excel', `
    <form id="imp-form" class="form-stack">
      <p style="margin:0;color:var(--text-secondary);font-size:0.88rem;">
        يدعم ملفات <code>.xlsx</code> و<code>.csv</code> بنفس أعمدة التصدير: <strong>الرمز الوظيفي، رقم البصمة، الاسم الكامل، المسمى الوظيفي، الهاتف، الراتب الأساسي (IQD)</strong>.
      </p>
      <div class="field">
        <label for="imp-file">اختر الملف <span class="req">*</span></label>
        <input type="file" id="imp-file" name="file" accept=".xlsx,.xls,.csv" required>
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إلغاء</button>
        <button type="submit" class="btn btn-primary">بدء الاستيراد</button>
      </div>
    </form>
  `, {
    onMount(body) {
      body.querySelector('#imp-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          const res = await api('/api/employees/import', { method: 'POST', body: fd });
          toast(`تم استيراد ${res.imported} موظف (تخطي ${res.skipped})`, 'success');
          closeDialog();
          onDone();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }
  });
}
