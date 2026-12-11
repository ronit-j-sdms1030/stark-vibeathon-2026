import express, { type Request, type Response, type NextFunction } from 'express';
import { randomBytes, randomUUID, scrypt as deriveKey, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import type { DB } from '../db.ts';

const scrypt = promisify(deriveKey);
const COOKIE = 'seatflow_session';
const MAX_AGE = 7 * 24 * 60 * 60;
export type AdminUser = { id: string; name: string; email: string; role: string };
type Account = AdminUser & { password_hash: string; salt: string };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export function createAuthService(db: DB, options: { demoMode: boolean; adminEmail?: string; adminPassword?: string }) {
  db.exec(`CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, salt TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user'
    );
    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES accounts(id), expires_at INTEGER NOT NULL
    );`);
  const columns = db.prepare('PRAGMA table_info(accounts)').all() as { name: string }[];
  if (!columns.some(c => c.name === 'role')) db.exec("ALTER TABLE accounts ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
  const allowDemoCredentials = options.demoMode && process.env.NODE_ENV !== 'production';
  const email = (options.adminEmail ?? process.env.ADMIN_EMAIL ?? (allowDemoCredentials ? 'admin@seatflow.local' : '')).trim().toLowerCase();
  const password = options.adminPassword ?? process.env.ADMIN_PASSWORD ?? (allowDemoCredentials ? 'SeatFlowDemo!2026' : '');
  if (!email || password.length < 8) throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD (at least 8 characters) before starting outside local demo mode.');
  const existing = db.prepare('SELECT id, role FROM accounts WHERE email=?').get(email) as { id: string; role: string } | undefined;
  if (!existing || existing.role !== 'admin') {
    const salt = randomBytes(16).toString('hex');
    const hash = scryptSync(password, salt, 64).toString('hex');
    if (existing) db.prepare("UPDATE accounts SET name='Restaurant Admin',role='admin',salt=?,password_hash=? WHERE id=?").run(salt, hash, existing.id);
    else db.prepare("INSERT INTO accounts VALUES (?,?,?,?,?,'admin')").run(randomUUID(), 'Restaurant Admin', email, hash, salt);
  }
  function token(req: Request) { return req.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1); }
  function currentUser(req: Request): AdminUser | null {
    const value = token(req);
    if (!value || !/^[a-f0-9]{64}$/.test(value)) return null;
    return (db.prepare(`SELECT a.id,a.name,a.email,a.role FROM accounts a JOIN auth_sessions s ON s.user_id=a.id
      WHERE s.token_hash=? AND s.expires_at>?`).get(digest(value), Date.now()) as AdminUser | undefined) ?? null;
  }
  function requireAdmin(req: Request, res: Response, next: NextFunction) {
    const user = currentUser(req);
    if (!user) { res.status(401).json({ error: { code: 'AUTH_REQUIRED', message: 'Sign in as an admin to continue.' } }); return; }
    if (user.role !== 'admin') { res.status(403).json({ error: { code: 'ADMIN_REQUIRED', message: 'Admin permission is required.' } }); return; }
    next();
  }
  function issueSession(req: Request, res: Response, user: AdminUser) {
    const previous = token(req);
    if (previous) db.prepare('DELETE FROM auth_sessions WHERE token_hash=?').run(digest(previous));
    db.prepare('DELETE FROM auth_sessions WHERE expires_at<=?').run(Date.now());
    const value = randomBytes(32).toString('hex');
    db.prepare('INSERT INTO auth_sessions VALUES (?,?,?)').run(digest(value), user.id, Date.now() + MAX_AGE * 1000);
    res.cookie(COOKIE, value, { httpOnly: true, sameSite: 'strict', secure: req.secure || process.env.NODE_ENV === 'production', path: '/', maxAge: MAX_AGE * 1000 });
  }
  const router = express.Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  const attempts = new Map<string, { count: number; reset: number }>();
  router.post('/signin', async (req, res, next) => {
    try {
      const now = Date.now();
      for (const [key, item] of attempts) if (item.reset <= now) attempts.delete(key);
      const key = req.socket.remoteAddress ?? 'local';
      const entry = attempts.get(key) ?? { count: 0, reset: now + 15 * 60 * 1000 };
      attempts.set(key, entry);
      if (entry.count >= 20) { res.setHeader('Retry-After', String(Math.ceil((entry.reset - now) / 1000))); res.status(429).json({ error: 'Too many login attempts. Please try again later.' }); return; }
      entry.count++;
      const loginEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const loginPassword = req.body?.password;
      if (typeof loginPassword !== 'string' || loginPassword.length > 128 || !loginEmail || loginEmail.length > 254) { res.status(400).json({ error: 'Enter your email and password.' }); return; }
      const account = db.prepare('SELECT * FROM accounts WHERE email=?').get(loginEmail) as Account | undefined;
      const candidate = (await scrypt(loginPassword, account?.salt ?? 'seatflow-unknown-account', 64)) as Buffer;
      if (!account || !timingSafeEqual(candidate, Buffer.from(account.password_hash, 'hex'))) { res.status(401).json({ error: 'Email or password is incorrect.' }); return; }
      if (account.role !== 'admin') { res.status(403).json({ error: 'This account does not have admin access.' }); return; }
      attempts.delete(key);
      const user = { id: account.id, name: account.name, email: account.email, role: account.role };
      issueSession(req, res, user); res.json({ user });
    } catch (error) { next(error); }
  });
  router.get('/session', (req, res) => { res.json({ user: currentUser(req) }); });
  router.post('/signout', (req, res) => {
    const value = token(req); if (value) db.prepare('DELETE FROM auth_sessions WHERE token_hash=?').run(digest(value));
    res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'strict', path: '/', secure: req.secure || process.env.NODE_ENV === 'production' }); res.json({ ok: true });
  });
  // No registration route: public customers book as guests; only the configured admin is provisioned.
  router.use((_req, res) => { res.status(404).json({ error: 'No such account endpoint.' }); });
  return { router, requireAdmin };
}
