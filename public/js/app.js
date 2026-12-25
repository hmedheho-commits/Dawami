import { api, esc, ROLE_LABELS, state, toast } from './api.js';
import * as dashboard from './views/dashboard.js';
import * as attendance from './views/attendance.js';
import * as employees from './views/employees.js';
import * as shifts from './views/shifts.js';
import * as devices from './views/devices.js';
import * as leaves from './views/leaves.js';
import * as payroll from './views/payroll.js';
import * as reports from './views/reports.js';
import * as settings from './views/settings.js';

const ROUTES = { dashboard, attendance, employees, shifts, devices, leaves, payroll, reports, settings };

const authScreen = document.getElementById('auth-screen');
const appShell = document.getElementById('app-shell');
const viewRoot = document.getElementById('view-root');
const sidebar = document.getElementById('sidebar');
const sidebarBackdrop = document.getElementById('sidebar-backdrop');

// Theme toggle persistence
const savedTheme = localStorage.getItem('dawami_theme') || 'light';
document.documentElement.setAttribute('data-theme', savedTheme);
document.getElementById('theme-toggle').addEventListener('click', () => {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('dawami_theme', next);
});

// Password visibility toggle
document.querySelectorAll('[data-toggle-pw]').forEach(btn => {
  btn.addEventListener('click', () => {
    const input = document.getElementById(btn.dataset.togglePw);
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    btn.setAttribute('aria-pressed', String(!showing));
    btn.textContent = showing ? 'إظهار' : 'إخفاء';
  });
});

// Auth Tabs
document.querySelectorAll('[data-auth-tab]').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('[data-auth-tab]').forEach(t => {
      const act = t === tab;
      t.classList.toggle('active', act);
      t.setAttribute('aria-selected', String(act));
    });
    const isLogin = tab.dataset.authTab === 'login';
    document.getElementById('login-form').hidden = !isLogin;
    document.getElementById('register-form').hidden = isLogin;
  });
});

// Quick Demo Account Fill
document.querySelectorAll('[data-demo-user]').forEach(btn => {
  btn.addEventListener('click', () => {
    document.getElementById('login-username').value = btn.dataset.demoUser;
    document.getElementById('login-password').value = 'Admin@123';
    document.getElementById('login-form').requestSubmit();
  });
});

// Login submit
document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = document.getElementById('login-api-error');
  errBox.hidden = true;
  const fd = Object.fromEntries(new FormData(e.target));
  try {
    const res = await api('/api/auth/login', { method: 'POST', body: fd });
    applySession(res);
    toast(`مرحباً بك، ${res.user.full_name}`, 'success');
  } catch (err) {
    errBox.textContent = err.message;
    errBox.hidden = false;
  }
});

// Register Company submit
document.getElementById('register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = document.getElementById('reg-api-error');
  errBox.hidden = true;
  const fd = Object.fromEntries(new FormData(e.target));
  try {
    const res = await api('/api/auth/register-company', { method: 'POST', body: fd });
    applySession(res);
    toast('تم إنشاء شركتك وتجهيز النظام بنجاح!', 'success');
  } catch (err) {
    errBox.textContent = err.message;
    errBox.hidden = false;
  }
});

// Logout
document.getElementById('logout-btn').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
  disconnectSSE();
  state.user = null;
  state.activeCompanyId = null;
  showAuth();
});

// Mobile sidebar drawer
function toggleSidebar(open) {
  sidebar.classList.toggle('open', open);
  sidebarBackdrop.hidden = !open;
}
document.getElementById('sidebar-toggle').addEventListener('click', () => toggleSidebar(true));
document.getElementById('sidebar-close').addEventListener('click', () => toggleSidebar(false));
sidebarBackdrop.addEventListener('click', () => toggleSidebar(false));

function showAuth() {
  authScreen.hidden = false;
  appShell.hidden = true;
}

function applySession(data) {
  state.user = data.user;
  state.company = data.company;
  state.companies = data.companies || (data.company ? [data.company] : []);
  state.activeCompanyId = data.company?.id || data.user.company_id;

  authScreen.hidden = true;
  appShell.hidden = false;

  document.getElementById('user-full-name').textContent = state.user.full_name;
  document.getElementById('user-role-label').textContent = state.user.branch_name
    ? `${ROLE_LABELS[state.user.role]} (${state.user.branch_name})`
    : (ROLE_LABELS[state.user.role] || state.user.role);
  document.getElementById('user-avatar').textContent = (state.user.full_name || 'م').trim()[0];

  renderCompanySwitcher();
  document.getElementById('print-company-name').textContent = state.company?.name || 'دَوامي لإدارة الحضور';
  document.getElementById('print-date').textContent = new Date().toLocaleDateString('ar-IQ');

  connectSSE();
  refreshBadges();
  refreshNotifications();
  navigate(location.hash.replace('#', '') || 'dashboard');
}

function renderCompanySwitcher() {
  const wrap = document.getElementById('company-switcher-wrap');
  const sel = document.getElementById('company-switcher');
  const badge = document.getElementById('active-company-badge');

  if (state.user?.role === 'super_admin' && state.companies.length > 0) {
    wrap.hidden = false;
    badge.hidden = true;
    sel.innerHTML = state.companies.map(c =>
      `<option value="${c.id}" ${c.id === state.activeCompanyId ? 'selected' : ''}>${esc(c.name)}</option>`
    ).join('');
  } else {
    wrap.hidden = true;
    badge.hidden = false;
    badge.textContent = state.company?.name || '';
  }
}

document.getElementById('company-switcher').addEventListener('change', (e) => {
  switchCompany(Number(e.target.value));
});

function switchCompany(cid) {
  state.activeCompanyId = cid;
  const found = state.companies.find(c => c.id === cid);
  if (found) {
    state.company = found;
    document.getElementById('print-company-name').textContent = found.name;
  }
  renderCompanySwitcher();
  connectSSE();
  refreshBadges();
  refreshNotifications();
  navigate(state.route);
  toast(`تم التبديل إلى: ${state.company?.name || ''}`, 'info');
}

async function refreshBadges() {
  try {
    const lv = await api('/api/leaves?status=pending');
    const b = document.getElementById('nav-pending-leaves');
    b.textContent = lv.length;
    b.hidden = lv.length === 0;
  } catch { /* ignore */ }
}

async function refreshNotifications() {
  try {
    const list = await api('/api/notifications');
    const unread = list.some(n => !n.is_read);
    document.getElementById('notif-dot').hidden = !unread;
    const box = document.getElementById('notif-list');
    box.innerHTML = list.length ? list.map(n => `
      <div class="notif-item ${n.is_read ? '' : 'unread'}">
        <strong>${esc(n.title)}</strong>
        <p>${esc(n.message)}</p>
        <time>${esc(n.created_at)}</time>
      </div>
    `).join('') : '<div class="empty-cell">لا توجد إشعارات</div>';
  } catch { /* ignore */ }
}

document.getElementById('notif-read-all').addEventListener('click', async () => {
  await api('/api/notifications/read-all', { method: 'POST' });
  refreshNotifications();
});

function disconnectSSE() {
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
}

function connectSSE() {
  disconnectSSE();
  const ind = document.getElementById('live-status');
  const txt = ind.querySelector('.live-text');
  try {
    const es = new EventSource(`/api/events?company_id=${state.activeCompanyId || ''}`);
    state.sse = es;
    es.addEventListener('connected', () => {
      ind.classList.remove('offline');
      txt.textContent = 'مباشر';
    });
    es.addEventListener('punch', (e) => {
      const data = JSON.parse(e.data);
      window.dispatchEvent(new CustomEvent('dawami:punch', { detail: data }));
    });
    es.addEventListener('notification', () => {
      refreshNotifications();
      refreshBadges();
    });
    es.onerror = () => {
      ind.classList.add('offline');
      txt.textContent = 'إعادة اتصال';
    };
  } catch {
    ind.classList.add('offline');
  }
}

async function navigate(routeName) {
  const key = ROUTES[routeName] ? routeName : 'dashboard';
  state.route = key;
  if (location.hash !== `#${key}`) history.replaceState(null, '', `#${key}`);

  document.querySelectorAll('.nav-link').forEach(a => {
    a.classList.toggle('active', a.dataset.route === key);
  });
  toggleSidebar(false);

  const mod = ROUTES[key];
  document.getElementById('page-title').textContent = mod.meta.title;
  document.getElementById('page-subtitle').textContent = mod.meta.subtitle;

  viewRoot.innerHTML = '<div class="card empty-cell">جارٍ التحميل...</div>';
  try {
    await mod.render(viewRoot);
  } catch (err) {
    viewRoot.innerHTML = `<div class="card form-alert">${esc(err.message)}</div>`;
  }
}

window.addEventListener('hashchange', () => {
  if (!state.user) return;
  navigate(location.hash.replace('#', '') || 'dashboard');
});
window.addEventListener('dawami:unauthorized', showAuth);
window.addEventListener('dawami:refresh-badges', refreshBadges);
window.addEventListener('dawami:switch-company', (e) => switchCompany(e.detail));
window.addEventListener('dawami:reload-companies', async () => {
  state.companies = await api('/api/companies');
  renderCompanySwitcher();
});

// Sync aria-invalid with :user-invalid across forms
document.addEventListener('blur', (e) => {
  const el = e.target;
  if (el?.matches?.('input, select, textarea')) {
    el.setAttribute('aria-invalid', el.matches(':user-invalid') ? 'true' : 'false');
  }
}, true);

// Bootstrap session
(async () => {
  try {
    const me = await api('/api/auth/me');
    applySession(me);
  } catch {
    showAuth();
  }
})();
