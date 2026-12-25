import { api, canManage, closeDialog, esc, isAdmin, openDialog, ROLE_LABELS, state, todayISO, toast } from '../api.js';

export const meta = {
  title: 'المستخدمون والصلاحيات والشركات (SaaS)',
  subtitle: 'إدارة حسابات الدخول، الصلاحيات، العطل الرسمية، وتعدد الشركات',
};

let activeTab = 'users';

export async function render(root) {
  const isSuper = state.user?.role === 'super_admin';
  const [branches, holidays] = await Promise.all([api('/api/branches'), api('/api/holidays')]);

  root.innerHTML = `
    <div class="toolbar">
      <div class="subtabs">
        <button type="button" class="subtab ${activeTab === 'users' ? 'active' : ''}" data-tab="users">المستخدمون والصلاحيات</button>
        <button type="button" class="subtab ${activeTab === 'holidays' ? 'active' : ''}" data-tab="holidays">العطل الرسمية</button>
        ${isSuper ? `<button type="button" class="subtab ${activeTab === 'companies' ? 'active' : ''}" data-tab="companies">الشركات المشتركة (SaaS)</button>` : ''}
      </div>
      <div class="toolbar-group" id="set-actions"></div>
    </div>
    <div id="set-content"></div>
  `;

  root.querySelectorAll('[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => { activeTab = btn.dataset.tab; render(root); });
  });

  if (activeTab === 'users') await renderUsers(root, branches);
  else if (activeTab === 'holidays') renderHolidays(root, holidays);
  else if (isSuper) await renderCompanies(root);
}

async function renderUsers(root, branches) {
  if (!canManage()) {
    root.querySelector('#set-content').innerHTML = '<div class="card empty-cell">عرض المستخدمين متاح لمدير الشركة والموارد البشرية فقط.</div>';
    return;
  }
  root.querySelector('#set-actions').innerHTML = isAdmin() ? '<button type="button" class="btn btn-primary" id="btn-add-user">+ إضافة مستخدم</button>' : '';
  const users = await api('/api/users');
  root.querySelector('#set-content').innerHTML = `
    <section class="card card-flush">
      <div class="table-wrap">
        <table>
          <thead><tr><th>الاسم</th><th>اسم المستخدم</th><th>الصلاحية</th><th>الفرع المقيّد</th><th>آخر دخول</th><th>الحالة</th>${isAdmin() ? '<th>إجراء</th>' : ''}</tr></thead>
          <tbody>
            ${users.map(u => `
              <tr>
                <td><strong>${esc(u.full_name)}</strong><div style="font-size:0.75rem;color:var(--text-muted);">${esc(u.email || '')}</div></td>
                <td class="mono">${esc(u.username)}</td>
                <td><span class="badge badge-primary">${esc(ROLE_LABELS[u.role] || u.role)}</span></td>
                <td>${esc(u.branch_name || 'جميع الفروع')}</td>
                <td class="mono" style="font-size:0.8rem;">${esc(u.last_login_at || '—')}</td>
                <td><span class="badge ${u.is_active ? 'badge-success' : 'badge-danger'}">${u.is_active ? 'فعّال' : 'معطّل'}</span></td>
                ${isAdmin() ? `<td>${u.id !== state.user.id ? `<button type="button" class="btn btn-outline btn-sm" data-toggle-u="${u.id}">${u.is_active ? 'تعطيل' : 'تفعيل'}</button>` : '—'}</td>` : ''}
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </section>
  `;

  root.querySelector('#btn-add-user')?.addEventListener('click', () => {
    openDialog('إضافة مستخدم نظام جديد', `
      <form id="u-form" class="form-stack">
        <div class="form-grid-2">
          <div class="field"><label for="u-name">الاسم الكامل <span class="req">*</span></label><input id="u-name" name="full_name" required></div>
          <div class="field"><label for="u-un">اسم المستخدم <span class="req">*</span></label><input id="u-un" name="username" class="mono" required></div>
        </div>
        <div class="form-grid-2">
          <div class="field"><label for="u-email">البريد الإلكتروني</label><input type="email" id="u-email" name="email"></div>
          <div class="field"><label for="u-pw">كلمة المرور <span class="req">*</span></label><input type="password" id="u-pw" name="password" minlength="6" required></div>
        </div>
        <div class="form-grid-2">
          <div class="field">
            <label for="u-role">الدور الوظيفي</label>
            <select id="u-role" name="role">
              <option value="hr_manager">مسؤول الموارد البشرية</option>
              <option value="branch_manager">مدير فرع (مقيّد بالفرع)</option>
              <option value="company_admin">مدير شركة</option>
            </select>
          </div>
          <div class="field" id="u-br-wrap" hidden>
            <label for="u-br">الفرع</label>
            <select id="u-br" name="branch_id">${branches.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select>
          </div>
        </div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إلغاء</button>
          <button type="submit" class="btn btn-primary">إنشاء الحساب</button>
        </div>
      </form>
    `, {
      onMount(body) {
        const rs = body.querySelector('#u-role');
        const bw = body.querySelector('#u-br-wrap');
        rs.addEventListener('change', () => { bw.hidden = rs.value !== 'branch_manager'; });
        body.querySelector('#u-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            await api('/api/users', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
            toast('تم إنشاء حساب المستخدم', 'success');
            closeDialog();
            renderUsers(root, branches);
          } catch (err) { toast(err.message, 'error'); }
        });
      }
    });
  });

  root.querySelectorAll('[data-toggle-u]').forEach(btn => {
    btn.addEventListener('click', async () => {
      await api(`/api/users/${btn.dataset.toggleU}/toggle`, { method: 'PUT' });
      toast('تم تحديث حالة الحساب', 'success');
      renderUsers(root, branches);
    });
  });
}

function renderHolidays(root, holidays) {
  root.querySelector('#set-actions').innerHTML = canManage() ? '<button type="button" class="btn btn-primary" id="btn-add-hol">+ إضافة عطلة رسمية</button>' : '';
  root.querySelector('#set-content').innerHTML = `
    <section class="card card-flush">
      <div class="table-wrap">
        <table>
          <thead><tr><th>المناسبة / العطلة الرسمية</th><th>التاريخ</th>${canManage() ? '<th>إجراء</th>' : ''}</tr></thead>
          <tbody>
            ${holidays.length ? holidays.map(h => `
              <tr>
                <td><strong>${esc(h.name)}</strong></td>
                <td class="mono">${esc(h.holiday_date)}</td>
                ${canManage() ? `<td><button type="button" class="btn btn-danger-soft btn-sm" data-del-h="${h.id}">حذف</button></td>` : ''}
              </tr>
            `).join('') : '<tr><td colspan="3" class="empty-cell">لا توجد عطل رسمية مضافة</td></tr>'}
          </tbody>
        </table>
      </div>
    </section>
  `;
  root.querySelector('#btn-add-hol')?.addEventListener('click', () => {
    openDialog('إضافة عطلة رسمية', `
      <form id="hol-form" class="form-stack">
        <div class="field"><label for="h-name">اسم العطلة <span class="req">*</span></label><input id="h-name" name="name" required placeholder="عيد الفطر المبارك"></div>
        <div class="field"><label for="h-dt">التاريخ <span class="req">*</span></label><input type="date" id="h-dt" name="holiday_date" value="${todayISO()}" required></div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إلغاء</button>
          <button type="submit" class="btn btn-primary">حفظ</button>
        </div>
      </form>
    `, {
      onMount(body) {
        body.querySelector('#hol-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          await api('/api/holidays', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
          toast('تمت إضافة العطلة الرسمية', 'success');
          closeDialog();
          render(root);
        });
      }
    });
  });
  root.querySelectorAll('[data-del-h]').forEach(btn => {
    btn.addEventListener('click', async () => {
      await api(`/api/holidays/${btn.dataset.delH}`, { method: 'DELETE' });
      toast('تم حذف العطلة', 'success');
      render(root);
    });
  });
}

async function renderCompanies(root) {
  root.querySelector('#set-actions').innerHTML = '<button type="button" class="btn btn-primary" id="btn-add-co">+ إضافة شركة (Tenant)</button>';
  const companies = await api('/api/companies');
  root.querySelector('#set-content').innerHTML = `
    <div class="grid-auto">
      ${companies.map(c => `
        <article class="entity-card">
          <div class="entity-top">
            <div>
              <h3 class="entity-title">${esc(c.name)}</h3>
              <p class="entity-sub mono">${esc(c.code)} • ${esc(c.city)}</p>
            </div>
            <span class="badge ${c.id === state.activeCompanyId ? 'badge-success' : 'badge-neutral'}">${c.id === state.activeCompanyId ? 'الشركة النشطة' : esc(c.plan)}</span>
          </div>
          <div class="entity-kv">
            <div><span>الموظفون</span><strong>${c.employee_count} / ${c.max_employees}</strong></div>
            <div><span>الفروع</span><strong>${c.branch_count}</strong></div>
            <div><span>أجهزة البصمة</span><strong>${c.device_count}</strong></div>
            <div><span>العملة</span><strong>${esc(c.currency)}</strong></div>
          </div>
          <div class="entity-actions">
            <button type="button" class="btn btn-outline btn-sm" data-switch-co="${c.id}">إدارة هذه الشركة</button>
          </div>
        </article>
      `).join('')}
    </div>
  `;
  root.querySelectorAll('[data-switch-co]').forEach(btn => {
    btn.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('dawami:switch-company', { detail: Number(btn.dataset.switchCo) }));
    });
  });
  root.querySelector('#btn-add-co').addEventListener('click', () => {
    openDialog('إضافة شركة جديدة للمنصة (SaaS Tenant)', `
      <form id="co-form" class="form-stack">
        <div class="form-grid-2">
          <div class="field"><label for="c-name">اسم الشركة <span class="req">*</span></label><input id="c-name" name="name" required></div>
          <div class="field"><label for="c-city">المدينة</label><input id="c-city" name="city" value="بغداد"></div>
        </div>
        <div class="form-grid-2">
          <div class="field"><label for="c-plan">الباقة</label><select id="c-plan" name="plan"><option value="starter">Starter</option><option value="pro" selected>Pro</option><option value="enterprise">Enterprise</option></select></div>
          <div class="field"><label for="c-max">الحد الأقصى للموظفين</label><input type="number" id="c-max" name="max_employees" value="250"></div>
        </div>
        <div class="form-grid-2">
          <div class="field"><label for="c-au">اسم مستخدم مدير الشركة</label><input id="c-au" name="admin_username" class="mono" placeholder="اختياري"></div>
          <div class="field"><label for="c-ap">كلمة المرور</label><input type="password" id="c-ap" name="admin_password" placeholder="6 أحرف+"></div>
        </div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إلغاء</button>
          <button type="submit" class="btn btn-primary">إنشاء الشركة</button>
        </div>
      </form>
    `, {
      onMount(body) {
        body.querySelector('#co-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          await api('/api/companies', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
          toast('تم إنشاء الشركة وتجهيز بيئتها بنجاح', 'success');
          closeDialog();
          window.dispatchEvent(new CustomEvent('dawami:reload-companies'));
          renderCompanies(root);
        });
      }
    });
  });
}
