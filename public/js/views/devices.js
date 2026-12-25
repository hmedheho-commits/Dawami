import { api, canManage, closeDialog, esc, isAdmin, openDialog, toast } from '../api.js';

export const meta = {
  title: 'إدارة أجهزة البصمة والربط السحابي',
  subtitle: 'ربط أجهزة TIMY وZKTeco ومحاكاة سحب الحركات المباشرة',
};

export async function render(root) {
  const [devices, branches] = await Promise.all([api('/api/devices'), api('/api/branches')]);

  root.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-group">
        <span class="badge badge-primary tabular">إجمالي الأجهزة: ${devices.length}</span>
        <span class="badge badge-success">جاهز لاستقبال بروتوكول ADMS / JSON Webhook</span>
      </div>
      <div class="toolbar-group">
        <button type="button" class="btn btn-outline" id="btn-adms-guide">دليل الربط مع الأجهزة الحقيقية</button>
        ${canManage() ? '<button type="button" class="btn btn-primary" id="btn-add-dev">+ إضافة جهاز بصمة</button>' : ''}
      </div>
    </div>

    <div class="grid-auto">
      ${devices.map(d => `
        <article class="entity-card">
          <div class="entity-top">
            <div>
              <h3 class="entity-title">${esc(d.name)}</h3>
              <p class="entity-sub">${esc(d.brand)} • ${esc(d.model)} • ${esc(d.branch_name || 'غير محدد')}</p>
            </div>
            <span class="badge ${d.status === 'online' ? 'badge-success' : 'badge-danger'}">${d.status === 'online' ? 'متصل' : 'غير متصل'}</span>
          </div>
          <div class="entity-kv">
            <div><span>الرقم التسلسلي</span><strong class="mono">${esc(d.serial_number)}</strong></div>
            <div><span>العنوان / المنفذ</span><strong class="mono">${esc(d.ip_address)}:${d.port}</strong></div>
            <div><span>بصمات اليوم</span><strong class="tabular">${d.today_punches} حركة</strong></div>
            <div><span>البروتوكول</span><strong>${esc(d.protocol)}</strong></div>
          </div>
          <div style="font-size:0.76rem;color:var(--text-muted);">آخر مزامنة: <span class="mono">${esc(d.last_sync_at || 'لم تتم بعد')}</span></div>
          <div class="entity-actions">
            <button type="button" class="btn btn-primary btn-sm" data-sync="${d.id}">سحب الحركات (محاكاة)</button>
            <button type="button" class="btn btn-outline btn-sm" data-api='${esc(JSON.stringify(d))}'>مفتاح الربط</button>
            ${isAdmin() ? `<button type="button" class="btn btn-danger-soft btn-sm" data-del-dev="${d.id}">حذف</button>` : ''}
          </div>
        </article>
      `).join('')}
    </div>
  `;

  root.querySelector('#btn-add-dev')?.addEventListener('click', () => openDeviceModal(branches, () => render(root)));
  root.querySelector('#btn-adms-guide').addEventListener('click', () => openGuideModal());
  root.querySelectorAll('[data-sync]').forEach(btn => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const res = await api(`/api/devices/${btn.dataset.sync}/simulate-sync`, { method: 'POST' });
        toast(`تم سحب ${res.pulled} حركة بصمة مباشرة!`, 'success');
        render(root);
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  });
  root.querySelectorAll('[data-api]').forEach(btn => {
    btn.addEventListener('click', () => openDeviceKeyModal(JSON.parse(btn.dataset.api)));
  });
  root.querySelectorAll('[data-del-dev]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('حذف جهاز البصمة من النظام؟')) return;
      await api(`/api/devices/${btn.dataset.delDev}`, { method: 'DELETE' });
      toast('تم حذف الجهاز', 'success');
      render(root);
    });
  });
}

function openDeviceModal(branches, onDone) {
  openDialog('إضافة جهاز بصمة جديد', `
    <form id="dev-form" class="form-stack">
      <div class="field"><label for="dv-name">اسم الجهاز <span class="req">*</span></label><input id="dv-name" name="name" required placeholder="مثال: بوابة المدخل الرئيسي"></div>
      <div class="form-grid-2">
        <div class="field">
          <label for="dv-brand">الشركة المصنعة</label>
          <select id="dv-brand" name="brand">
            <option value="TIMY">TIMY (نفس أجهزة عراق سوفت)</option>
            <option value="ZKTeco">ZKTeco</option>
            <option value="Mobile">بصمة موبايل GPS/QR</option>
          </select>
        </div>
        <div class="field"><label for="dv-model">الموديل</label><input id="dv-model" name="model" value="TM-AI24"></div>
      </div>
      <div class="form-grid-2">
        <div class="field"><label for="dv-sn">الرقم التسلسلي (SN) <span class="req">*</span></label><input id="dv-sn" name="serial_number" class="mono" required placeholder="TMY-BGW-2026-010"></div>
        <div class="field">
          <label for="dv-br">الفرع</label>
          <select id="dv-br" name="branch_id">${branches.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select>
        </div>
      </div>
      <div class="form-grid-3">
        <div class="field"><label for="dv-ip">IP</label><input id="dv-ip" name="ip_address" class="mono" value="192.168.1.201"></div>
        <div class="field"><label for="dv-port">Port</label><input id="dv-port" name="port" type="number" value="4370"></div>
        <div class="field">
          <label for="dv-proto">البروتوكول</label>
          <select id="dv-proto" name="protocol">
            <option value="ADMS">ADMS (دفع سحابي)</option>
            <option value="API">JSON API Webhook</option>
            <option value="TCP">TCP/IP محلي</option>
            <option value="GPS">Mobile GPS</option>
          </select>
        </div>
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" onclick="document.getElementById('app-dialog').close()">إلغاء</button>
        <button type="submit" class="btn btn-primary">إضافة الجهاز</button>
      </div>
    </form>
  `, {
    onMount(body) {
      body.querySelector('#dev-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api('/api/devices', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
          toast('تمت إضافة جهاز البصمة وتوليد مفتاح الربط', 'success');
          closeDialog();
          onDone();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }
  });
}

function openDeviceKeyModal(d) {
  const origin = window.location.origin;
  const sample = `curl -X POST ${origin}/api/devices/push \\
  -H "Content-Type: application/json" \\
  -H "X-Device-Key: ${d.api_key}" \\
  -d '{"device_user_id":"101","punch_type":"check_in","verify_mode":"face"}'`;

  openDialog(`إعدادات الربط — ${d.name}`, `
    <div class="form-stack">
      <div><strong>مفتاح API الخاص بالجهاز:</strong><div class="code-box">${esc(d.api_key)}</div></div>
      <div><strong>رابط ZKTeco ADMS / iClock:</strong><div class="code-box">${esc(origin)}/iclock/cdata?SN=${esc(d.serial_number)}</div></div>
      <div><strong>مثال إرسال حركة بصمة حية (JSON Webhook):</strong><div class="code-box">${esc(sample)}</div></div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-primary" onclick="document.getElementById('app-dialog').close()">إغلاق</button>
      </div>
    </div>
  `, { wide: true });
}

function openGuideModal() {
  const origin = window.location.origin;
  openDialog('دليل الربط الجاهز لأجهزة TIMY وZKTeco', `
    <div class="form-stack" style="font-size:0.9rem;">
      <p style="margin:0;">تم تجهيز الخادم لاستقبال الحركات مباشرة من الأجهزة الفعلية فور انتقالك من المحاكاة إلى الإنتاج:</p>
      <div>
        <strong>1. أجهزة ZKTeco (بروتوكول ADMS السحابي)</strong>
        <div class="code-box">Server Address: ${esc(window.location.hostname)}
Server Port: ${esc(window.location.port || '443')}
Endpoint: /iclock/cdata?SN=&lt;SERIAL_NUMBER&gt;&amp;table=ATTLOG</div>
      </div>
      <div>
        <strong>2. أجهزة TIMY (مثل عراق سوفت) أو تطبيقات الموبايل</strong>
        <div class="code-box">POST ${esc(origin)}/api/devices/push
Header: X-Device-Key: &lt;DEVICE_API_KEY&gt;
Body: { "device_user_id": "101", "punch_time": "2026-12-25 08:05:00", "verify_mode": "face" }</div>
      </div>
      <p style="margin:0;color:var(--text-muted);">يعمل النظام تلقائياً على منع تكرار البصمات خلال دقيقتين وبث الحركات الجديدة مباشرة إلى لوحة المراقبة الفورية عبر SSE.</p>
      <div class="dialog-actions">
        <button type="button" class="btn btn-primary" onclick="document.getElementById('app-dialog').close()">فهمت</button>
      </div>
    </div>
  `, { wide: true });
}
