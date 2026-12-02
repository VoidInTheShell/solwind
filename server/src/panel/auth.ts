import type { IncomingMessage } from 'node:http';
import type { ManagerStorage } from '../runtime/private-files.ts';
type Session = { csrf: string; created: number; last: number };
import { randomBytes, scrypt as scryptCallback, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { unlinkSync } from 'node:fs';
import { fail, readPrivate, safeText, shape } from '../runtime/private-files.ts';

const scrypt = promisify(scryptCallback) as (password: string, salt: string, length: number,
  options: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;
const digest = (value: string) => createHash('sha256').update(value).digest();
const equal = (a: unknown, b: unknown) => typeof a === 'string' && typeof b === 'string' && timingSafeEqual(digest(a), digest(b));
const random = () => randomBytes(32).toString('base64url');
const COOKIE = 'wechat_manager_session';

export class ManagerAuth {
  storage: ManagerStorage; now: () => number; secure: boolean | (() => boolean);
  idleMs: () => number; absoluteMs: () => number;
  sessions: Map<string, Session>; failures: Map<string, { count: number; until: number }>;
  record: { version: number; verifier: { salt: string; hash: string } | null };
  bootstrap?: string; bootstrapPath?: string | null;
  constructor(storage: ManagerStorage, { bootstrapToken, now = Date.now, secure = false, idleMs = () => 1800000, absoluteMs = () => 86400000 }: { bootstrapToken?: string; now?: () => number; secure?: boolean | (() => boolean); idleMs?: () => number; absoluteMs?: () => number } = {}) {
    this.storage = storage; this.now = now; this.secure = secure;
    this.idleMs = idleMs; this.absoluteMs = absoluteMs;
    this.sessions = new Map(); this.failures = new Map();
    this.record = storage.read('auth.json', { version: 1, verifier: null });
    if (this.record.version !== 1 || (this.record.verifier !== null &&
      (!/^[a-f0-9]{64}$/.test(this.record.verifier?.salt ?? '') || !/^[a-f0-9]{128}$/.test(this.record.verifier?.hash ?? '')))) fail('corrupt_storage', 503);
    if (!this.initialized) {
      const path = join(storage.directory, 'bootstrap-token');
      const existing = readPrivate(path, 4096);
      this.bootstrap = bootstrapToken ?? existing?.toString('utf8').trim() ?? random();
      safeText(this.bootstrap, 4096);
      if (this.bootstrap.length < 16 || /[^\x21-\x7e]/.test(this.bootstrap)) fail('invalid_bootstrap', 503);
      if (!bootstrapToken && !existing) storage.write('bootstrap-token', this.bootstrap);
      this.bootstrapPath = bootstrapToken ? null : path;
    }
  }
  get initialized() { return this.record.verifier !== null; }
  cookie(value: string, clear = false, secureOverride?: boolean) {
    const maxAgeSec = clear ? 0 : Math.max(60, Math.floor(this.absoluteMs() / 1000));
    const isSecure = secureOverride ?? (typeof this.secure === 'function' ? this.secure() : this.secure);
    return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; ${isSecure ? 'Secure; ' : ''}Max-Age=${maxAgeSec}`;
  }
  session(req: IncomingMessage) {
    const raw = req.headers.cookie;
    if (typeof raw !== 'string' || raw.length > 8192) return null;
    const values = raw.split(';').map(part => part.trim()).filter(part => part.startsWith(`${COOKIE}=`));
    if (values.length !== 1) return null;
    const token = values[0].slice(COOKIE.length + 1);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const key = digest(token).toString('hex'), session = this.sessions.get(key), now = this.now();
    if (!session || now - session.last > this.idleMs() || now - session.created > this.absoluteMs()) {
      this.sessions.delete(key); return null;
    }
    session.last = now;
    return { ...session, key };
  }
  csrf(req: IncomingMessage, session: Session | null) {
    if (!session) fail('unauthenticated', 401);
    if (!equal(req.headers['x-csrf-token'], session.csrf)) fail('csrf_rejected', 403);
  }
  create(secureOverride?: boolean) {
    const now = this.now(), idle = this.idleMs(), abs = this.absoluteMs();
    for (const [key, value] of this.sessions) if (now - value.last > idle || now - value.created > abs) this.sessions.delete(key);
    if (this.sessions.size >= 32) this.sessions.delete(this.sessions.keys().next().value!);
    const token = random(), session = { csrf: random(), created: now, last: now };
    this.sessions.set(digest(token).toString('hex'), session);
    return { body: { initialized: true, authenticated: true, csrfToken: session.csrf }, cookie: this.cookie(token, false, secureOverride) };
  }
  throttle(peer: string) {
    const now = this.now();
    for (const [key, state] of this.failures) if (state.until < now) this.failures.delete(key);
    const state = this.failures.get(peer);
    if (state && state.count >= 5) fail('login_throttled', 429);
    if (!state && this.failures.size >= 256) fail('login_throttled', 429);
  }
  reject(peer: string): never {
    const state = this.failures.get(peer) ?? { count: 0, until: this.now() + 900000 };
    state.count++; this.failures.set(peer, state);
    fail('invalid_credentials', 401);
  }
  password(value: unknown): string {
    value = safeText(value, 1024);
    if ([...(value as string)].length < 12) fail('invalid_password', 400, ['password']);
    return value as string;
  }
  async hash(password: string, salt = randomBytes(32).toString('hex')) {
    const hash = await scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 67108864 });
    return { salt, hash: hash.toString('hex') };
  }
  async matches(password: unknown) {
    const verifier = this.record.verifier;
    if (!verifier || typeof password !== 'string' || password.length > 1024) return false;
    const candidate = await this.hash(password, verifier.salt);
    return equal(candidate.hash, verifier.hash);
  }
  async bootstrapLogin(input: unknown, peer: string, secureOverride?: boolean) {
    const body = shape(input, ['bootstrapToken', 'password']); this.throttle(peer);
    if (this.initialized) fail('already_initialized', 409);
    if (!equal(body.bootstrapToken, this.bootstrap)) this.reject(peer);
    this.password(body.password);
    const verifier = await this.hash(body.password as string);
    // Caller serializes setup/password changes with all other mutations.
    this.storage.write('auth.json', { version: 1, verifier });
    this.record = { version: 1, verifier }; this.bootstrap = undefined; this.bootstrapPath = null;
    const path = join(this.storage.directory, 'bootstrap-token');
    if (readPrivate(path, 4096)) unlinkSync(path);
    this.failures.delete(peer);
    return this.create(secureOverride);
  }
  async login(input: unknown, peer: string, secureOverride?: boolean) {
    const body = shape(input, ['password']); this.throttle(peer);
    if (!this.initialized || !await this.matches(body.password)) this.reject(peer);
    this.failures.delete(peer); return this.create(secureOverride);
  }
  logout(session: (Session & { key: string }) | null, secureOverride?: boolean) { if (session) this.sessions.delete(session.key); return this.cookie('', true, secureOverride); }
  async change(input: unknown, peer: string, secureOverride?: boolean) {
    const body = shape(input, ['currentPassword', 'newPassword']); this.throttle(peer);
    if (!await this.matches(body.currentPassword)) this.reject(peer);
    this.password(body.newPassword);
    const verifier = await this.hash(body.newPassword as string);
    this.storage.write('auth.json', { version: 1, verifier }); this.record = { version: 1, verifier };
    this.sessions.clear(); this.failures.delete(peer);
    return this.cookie('', true, secureOverride);
  }
  async setPassword(newPassword: unknown) {
    const valid = this.password(newPassword);
    const verifier = await this.hash(valid);
    this.storage.write('auth.json', { version: 1, verifier });
    this.record = { version: 1, verifier };
    this.bootstrap = undefined; this.bootstrapPath = null;
    const path = join(this.storage.directory, 'bootstrap-token');
    if (readPrivate(path, 4096)) unlinkSync(path);
    this.sessions.clear();
  }
  close() { this.sessions.clear(); this.bootstrap = undefined; }
}
