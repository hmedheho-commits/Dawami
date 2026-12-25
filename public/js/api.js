// Shared API helper, formatters, labels, and native <dialog> helpers

export const state = {
  user: null,
  company: null,
  companies: [],
  activeCompanyId: null,
  route: 'dashboard',
  sse: null,
};

export function esc(val) {
  return String(val ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function fmtIqd(num) {
  const n = Math.round(Number(num || 0));
  return `${n.toLocaleString('en-US')} د.ع`;
}

export function fmtMin(min) {
  const m = Number(min || 0);
  if (m <= 0) return '—';
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r} د`;
  if (r === 0) return `${h} س`;
  return `${h} س ${r} د`;
}

export function fmtTime(ts) {
  if (!ts) return '—';
  const s = String(ts).replace('T', ' ');
  const parts = s.split(' ');
  return parts.length > 1 ? parts[1].slice(0, 5) : s.slice(0, 5);
}

export function todayISO() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function currentMonthISO() {
  return todayISO().slice(0, 7);
}

export const ROLE_LABELS = {
  super_admin: 'مدير المنصة (SaaS)',
  company_admin: 'مدير الشركة',
  hr_manager: 'مسؤول الموارد البشرية',
  branch_manager: 'مدير فرع',
};

export const STATUS_META = {
  present: { label: 'حاضر', cls: 'badge-success' },
  late: { label: 'متأخر', cls: 'badge-warn' },
  absent: { label: 'غائب', cls: 'badge-danger' },
  leave: { label: 'إجازة', cls: 'badge-info' },
  holiday: { label: 'عطلة', cls: 'badge-neutral' },
  missing_punch: { label: 'بصمة ناقصة', cls: 'badge-warn' },
};

export const LEAVE_TYPE_LABELS = {
  annual: 'إجازة سنوية',
  sick: 'إجازة مرضية',
  emergency: 'إجازة طارئة',
  unpaid: 'بدون راتب',
  hourly: 'إجازة زمنية (ساعات)',
};

export const PROC_TYPE_META = {
  bonus: { label: 'مكافأة', cls: 'badge-success' },
  commendation: { label: 'كتاب شكر', cls: 'badge-primary' },
  deduction: { label: 'استقطاع', cls: 'badge-warn' },
  penalty: { label: 'غرامة / جزاء', cls: 'badge-danger' },
  warning: { label: 'إنذار إداري', cls: 'badge-danger' },
};

export const VERIFY_LABELS = {
  face: 'بصمة وجه',
  fingerprint: 'بصمة إصبع',
  card: 'بطاقة RFID',
  qr: 'رمز QR',
  mobile: 'تطبيق الموبايل',
  manual: 'إدخال يدوي',
};

export const DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

export function statusBadge(status) {
  const m = STATUS_META[status] || { label: status, cls: 'badge-neutral' };
  return `<span class="badge ${m.cls}">${esc(m.label)}</span>`;
}

export async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.activeCompanyId) headers['X-Company-Id'] = String(state.activeCompanyId);
  if (!(options.body instanceof FormData) && options.body !== undefined && typeof options.body !== 'string') {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(options.body);
  }
  const res = await fetch(url, { ...options, headers, credentials: 'same-origin' });
  if (res.status === 401 && !url.includes('/api/auth/login') && !url.includes('/api/auth/me')) {
    window.dispatchEvent(new CustomEvent('dawami:unauthorized'));
    throw new Error('انتهت الجلسة، يرجى إعادة تسجيل الدخول');
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    throw new Error(data?.error || 'حدث خطأ غير متوقع في الخادم');
  }
  return data;
}

export function toast(message, type = 'info') {
  const box = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 3400);
}

// Native <dialog> helper with Safari closedby fallback
let dialogSetupDone = false;
function ensureDialogFallback() {
  if (dialogSetupDone) return;
  dialogSetupDone = true;
  const dialog = document.getElementById('app-dialog');
  document.getElementById('dialog-close-btn').addEventListener('click', () => dialog.close());
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
    dialog.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e)) dialog.close(); });
  }
}

export function openDialog(title, html, { wide = false, onMount } = {}) {
  ensureDialogFallback();
  const dialog = document.getElementById('app-dialog');
  dialog.style.inlineSize = wide ? 'min(820px, 95vw)' : 'min(600px, 94vw)';
  document.getElementById('dialog-title').textContent = title;
  const body = document.getElementById('dialog-body');
  body.innerHTML = html;
  if (!dialog.open) dialog.showModal();
  if (onMount) onMount(body, dialog);
  const firstInput = body.querySelector('input:not([type=hidden]), select, textarea');
  if (firstInput) firstInput.focus();
}

export function closeDialog() {
  const dialog = document.getElementById('app-dialog');
  if (dialog.open) dialog.close();
}

export function canManage() {
  return ['super_admin', 'company_admin', 'hr_manager'].includes(state.user?.role);
}
export function isAdmin() {
  return ['super_admin', 'company_admin'].includes(state.user?.role);
}
