import { api, esc, fmtMin, fmtTime, todayISO, toast, VERIFY_LABELS } from '../api.js';

export const meta = {
  title: 'المراقبة الفورية ولوحة التحكم',
  subtitle: 'متابعة حضور وانصراف الموظفين والأجهزة لحظة بلحظة',
};

let cleanupFn = null;

export async function render(root) {
  if (cleanupFn) { cleanupFn(); cleanupFn = null; }
  const today = todayISO();
  const data = await api(`/api/dashboard?date=${today}`);
  const { kpis, trend, branches, recent_logs } = data;
  const maxTrend = Math.max(1, ...trend.map(t => t.present + t.late + t.absent));

  root.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-group">
        <span class="badge badge-primary tabular">تاريخ اليوم: ${esc(data.date)}</span>
        <span class="badge ${kpis.online_devices > 0 ? 'badge-success' : 'badge-danger'} tabular">الأجهزة المتصلة: ${kpis.online_devices} / ${kpis.total_devices}</span>
      </div>
      <div class="toolbar-group">
        <button type="button" class="btn btn-outline" id="btn-recompute-today">إعادة احتساب اليوم</button>
        <button type="button" class="btn btn-primary" id="btn-sim-punch">محاكاة بصمة فورية</button>
      </div>
    </div>

    <section class="kpi-grid" aria-label="مؤشرات الحضور">
      <div class="kpi-card kpi-primary">
        <span class="kpi-label">إجمالي الموظفين النشطين</span>
        <span class="kpi-value" id="kpi-total">${kpis.total_employees}</span>
        <span class="kpi-foot">ضمن الفروع والأقسام المفعّلة</span>
      </div>
      <div class="kpi-card kpi-success">
        <span class="kpi-label">الحاضرون اليوم</span>
        <span class="kpi-value" id="kpi-present">${kpis.present}</span>
        <span class="kpi-foot">${kpis.total_employees ? Math.round((kpis.present / kpis.total_employees) * 100) : 0}% نسبة الالتزام بالدوام</span>
      </div>
      <div class="kpi-card kpi-warn">
        <span class="kpi-label">المتأخرون اليوم</span>
        <span class="kpi-value" id="kpi-late">${kpis.late}</span>
        <span class="kpi-foot">إجمالي التأخير: ${fmtMin(kpis.total_late_min)}</span>
      </div>
      <div class="kpi-card kpi-danger">
        <span class="kpi-label">الغيابات</span>
        <span class="kpi-value" id="kpi-absent">${kpis.absent}</span>
        <span class="kpi-foot">بدون إجازة أو بصمة مسجلة</span>
      </div>
      <div class="kpi-card kpi-info">
        <span class="kpi-label">في إجازة معتمدة</span>
        <span class="kpi-value" id="kpi-leave">${kpis.on_leave}</span>
        <span class="kpi-foot">طلبات معلّقة: ${kpis.pending_leaves}</span>
      </div>
    </section>

    <div class="grid-2">
      <section class="card card-flush">
        <div class="card-header">
          <div>
            <h2 class="card-title">سجل البصمات الفوري (بث مباشر)</h2>
            <p class="card-subtitle">تظهر آخر حركات الدخول والخروج مباشرة من أجهزة البصمة</p>
          </div>
          <a href="#attendance" class="link-btn">عرض الكل ←</a>
        </div>
        <div class="feed-list" id="live-punch-feed">
          ${recent_logs.length ? recent_logs.map(renderFeedItem).join('') : '<div class="empty-cell">لا توجد حركات بصمة مسجلة حتى الآن</div>'}
        </div>
      </section>

      <div style="display:flex;flex-direction:column;gap:1.1rem;">
        <section class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">مؤشر الحضور لآخر 7 أيام</h2>
              <p class="card-subtitle">توزيع الحضور والتأخير والغياب اليومي</p>
            </div>
            <div class="chart-legend">
              <span><i class="legend-dot bar-present"></i>حاضر</span>
              <span><i class="legend-dot bar-late"></i>متأخر</span>
              <span><i class="legend-dot bar-absent"></i>غائب</span>
            </div>
          </div>
          <div class="chart-wrap">
            ${trend.map(t => {
              const pH = Math.round((t.present / maxTrend) * 140);
              const lH = Math.round((t.late / maxTrend) * 140);
              const aH = Math.round((t.absent / maxTrend) * 140);
              return `
                <div class="chart-col" title="${t.date}: حاضر ${t.present}، متأخر ${t.late}، غائب ${t.absent}">
                  <div class="chart-bars">
                    <div class="chart-bar bar-present" style="block-size:${pH}px"></div>
                    <div class="chart-bar bar-late" style="block-size:${lH}px"></div>
                    <div class="chart-bar bar-absent" style="block-size:${aH}px"></div>
                  </div>
                  <span class="chart-label">${t.date.slice(5)}</span>
                </div>
              `;
            }).join('')}
          </div>
        </section>

        <section class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">توزيع الحضور حسب الفروع</h2>
              <p class="card-subtitle">مقارنة الحضور الفعلي مع عدد موظفي كل فرع</p>
            </div>
          </div>
          <div class="branch-bar-list">
            ${branches.map(b => {
              const pct = b.emp_count ? Math.round((b.present_count / b.emp_count) * 100) : 0;
              return `
                <div class="branch-bar-item">
                  <div class="branch-bar-head">
                    <strong>${esc(b.name)}</strong>
                    <span class="tabular">${b.present_count} / ${b.emp_count} (${pct}%)</span>
                  </div>
                  <div class="progress-track">
                    <div class="progress-fill" style="inline-size:${pct}%"></div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </section>
      </div>
    </div>
  `;

  // Actions
  root.querySelector('#btn-sim-punch').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await api('/api/attendance/punch', { method: 'POST', body: { simulate_random: true } });
      toast(`تم تسجيل بصمة مباشرة: ${res.log.full_name}`, 'success');
    } catch (err) {
      toast(err.message, 'warn');
    } finally {
      btn.disabled = false;
    }
  });

  root.querySelector('#btn-recompute-today').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await api('/api/attendance/recompute', { method: 'POST', body: { start_date: today, end_date: today } });
      toast(`تم إعادة احتساب ${res.recomputed} سجل لليوم`, 'success');
      render(root);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // Live SSE punch update handler
  const onLivePunch = (ev) => {
    const { log } = ev.detail;
    const feed = root.querySelector('#live-punch-feed');
    if (!feed) return;
    const empty = feed.querySelector('.empty-cell');
    if (empty) empty.remove();
    const wrapper = document.createElement('div');
    wrapper.innerHTML = renderFeedItem(log, true);
    const node = wrapper.firstElementChild;
    feed.prepend(node);
    setTimeout(() => node.classList.remove('new-flash'), 1800);
    while (feed.children.length > 20) feed.lastElementChild.remove();
  };
  window.addEventListener('dawami:punch', onLivePunch);
  cleanupFn = () => window.removeEventListener('dawami:punch', onLivePunch);
}

function renderFeedItem(l, flash = false) {
  const isIn = l.punch_type === 'check_in';
  return `
    <div class="feed-item ${flash ? 'new-flash' : ''}">
      <div class="feed-main">
        <strong>${esc(l.full_name)} <span class="mono" style="color:var(--text-muted);font-weight:400;">#${esc(l.emp_code)}</span></strong>
        <span>${esc(l.branch_name || '—')} • ${esc(l.device_name || 'إدخال يدوي')} • ${esc(VERIFY_LABELS[l.verify_mode] || l.verify_mode)}</span>
      </div>
      <div class="feed-meta">
        <span class="feed-time">${fmtTime(l.punch_time)}</span>
        <span class="badge ${isIn ? 'badge-success' : 'badge-info'}">${isIn ? 'دخول' : 'انصراف'}</span>
      </div>
    </div>
  `;
}
