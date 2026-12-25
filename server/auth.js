import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const secretFile = path.join(__dirname, '..', 'data', '.token_secret');

function getSecret() {
  if (process.env.TOKEN_SECRET) return process.env.TOKEN_SECRET;
  if (fs.existsSync(secretFile)) {
    return fs.readFileSync(secretFile, 'utf8').trim();
  }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(secretFile), { recursive: true });
  fs.writeFileSync(secretFile, secret, { mode: 0o600 });
  return secret;
}

const SECRET = getSecret();
const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derived = crypto.scryptSync(String(password), salt, 64);
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

function base64url(input) {
  return Buffer.from(input).toString('base64url');
}

export function signToken(payload) {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64url(JSON.stringify({
    ...payload,
    exp: Date.now() + TOKEN_TTL_MS,
  }));
  const sig = crypto
    .createHmac('sha256', SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

export function verifyToken(token) {
  try {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;
    const expected = crypto
      .createHmac('sha256', SECRET)
      .update(`${header}.${body}`)
      .digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader = '') {
  const out = {};
  if (!cookieHeader) return out;
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function extractToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookies = parseCookies(req.headers.cookie || '');
  if (cookies.dawami_token) return cookies.dawami_token;
  if (req.query?.token) return String(req.query.token);
  return null;
}

export function requireAuth(req, res, next) {
  const token = extractToken(req);
  const payload = verifyToken(token);
  if (!payload) {
    return res.status(401).json({ error: 'يرجى تسجيل الدخول للمتابعة' });
  }
  const user = db.prepare(`
    SELECT id, company_id, branch_id, username, full_name, email, role, is_active
    FROM users WHERE id = ?
  `).get(payload.uid);
  if (!user || !user.is_active) {
    return res.status(401).json({ error: 'الجلسة غير صالحة أو الحساب معطّل' });
  }

  // Super admin can switch active tenant company via X-Company-Id header or token payload
  let activeCompanyId = user.company_id;
  if (user.role === 'super_admin') {
    const headerCid = Number(req.headers['x-company-id'] || req.query?.company_id || payload.cid || user.company_id);
    if (headerCid > 0) {
      const exists = db.prepare('SELECT id FROM companies WHERE id = ?').get(headerCid);
      if (exists) activeCompanyId = exists.id;
    }
  }

  req.user = user;
  req.companyId = activeCompanyId;
  req.branchScope = user.role === 'branch_manager' && user.branch_id ? user.branch_id : null;
  next();
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
    if (req.user.role === 'super_admin') return next();
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'ليس لديك صلاحية تنفيذ هذا الإجراء' });
    }
    next();
  };
}

export function setAuthCookie(res, token) {
  res.setHeader(
    'Set-Cookie',
    `dawami_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(TOKEN_TTL_MS / 1000)}`
  );
}

export function clearAuthCookie(res) {
  res.setHeader('Set-Cookie', 'dawami_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
}
