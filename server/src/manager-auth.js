import { randomBytes, scrypt as scryptCallback, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { unlinkSync } from 'node:fs';
import { fail, readPrivate, safeText, shape } from './manager-storage.js';

const scrypt = promisify(scryptCallback);
const digest = value => createHash('sha256').update(value).digest();
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && timingSafeEqual(digest(a), digest(b));
const random = () => randomBytes(32).toString('base64url');
const COOKIE = 'wechat_manager_session';

export class ManagerAuth {
  constructor(storage, { bootstrapToken, now = Date.now, secure = false } = {}) {
    this.storage = storage; this.now = now; this.secure = secure;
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
  cookie(value, clear = false) {
    return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; ${this.secure ? 'Secure; ' : ''}Max-Age=${clear ? 0 : 86400}`;
  }
  session(req) {
    const raw = req.headers.cookie;
    if (typeof raw !== 'string' || raw.length > 8192) return null;
    const values = raw.split(';').map(part => part.trim()).filter(part => part.startsWith(`${COOKIE}=`));
    if (values.length !== 1) return null;
    const token = values[0].slice(COOKIE.length + 1);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const key = digest(token).toString('hex'), session = this.sessions.get(key), now = this.now();
    if (!session || now - session.last > 1800000 || now - session.created > 86400000) {
      this.sessions.delete(key); return null;
    }
    session.last = now;
    return { ...session, key };
  }
  csrf(req, session) {
    if (!session) fail('unauthenticated', 401);
    if (!equal(req.headers['x-csrf-token'], session.csrf)) fail('csrf_rejected', 403);
  }
  create() {
    const now = this.now();
    for (const [key, value] of this.sessions) if (now - value.last > 1800000 || now - value.created > 86400000) this.sessions.delete(key);
    if (this.sessions.size >= 32) this.sessions.delete(this.sessions.keys().next().value);
    const token = random(), session = { csrf: random(), created: now, last: now };
    this.sessions.set(digest(token).toString('hex'), session);
    return { body: { initialized: true, authenticated: true, csrfToken: session.csrf }, cookie: this.cookie(token) };
  }
  throttle(peer) {
    const now = this.now();
    for (const [key, state] of this.failures) if (state.until < now) this.failures.delete(key);
    const state = this.failures.get(peer);
    if (state?.count >= 5) fail('login_throttled', 429);
    if (!state && this.failures.size >= 256) fail('login_throttled', 429);
  }
  reject(peer) {
    const state = this.failures.get(peer) ?? { count: 0, until: this.now() + 900000 };
    state.count++; this.failures.set(peer, state);
    fail('invalid_credentials', 401);
  }
  password(value) {
    safeText(value, 1024);
    if ([...value].length < 12) fail('invalid_password', 400, ['password']);
    return value;
  }
  async hash(password, salt = randomBytes(32).toString('hex')) {
    const hash = await scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 67108864 });
    return { salt, hash: hash.toString('hex') };
  }
  async matches(password) {
    const verifier = this.record.verifier;
    if (!verifier || typeof password !== 'string' || password.length > 1024) return false;
    const candidate = await this.hash(password, verifier.salt);
    return equal(candidate.hash, verifier.hash);
  }
  async bootstrapLogin(body, peer) {
    shape(body, ['bootstrapToken', 'password']); this.throttle(peer);
    if (this.initialized) fail('already_initialized', 409);
    if (!equal(body.bootstrapToken, this.bootstrap)) this.reject(peer);
    this.password(body.password);
    const verifier = await this.hash(body.password);
    // Caller serializes setup/password changes with all other mutations.
    this.storage.write('auth.json', { version: 1, verifier });
    this.record = { version: 1, verifier }; this.bootstrap = undefined; this.bootstrapPath = null;
    const path = join(this.storage.directory, 'bootstrap-token');
    if (readPrivate(path, 4096)) unlinkSync(path);
    this.failures.delete(peer);
    return this.create();
  }
  async login(body, peer) {
    shape(body, ['password']); this.throttle(peer);
    if (!this.initialized || !await this.matches(body.password)) this.reject(peer);
    this.failures.delete(peer); return this.create();
  }
  logout(session) { if (session) this.sessions.delete(session.key); return this.cookie('', true); }
  async change(body, peer) {
    shape(body, ['currentPassword', 'newPassword']); this.throttle(peer);
    if (!await this.matches(body.currentPassword)) this.reject(peer);
    this.password(body.newPassword);
    const verifier = await this.hash(body.newPassword);
    this.storage.write('auth.json', { version: 1, verifier }); this.record = { version: 1, verifier };
    this.sessions.clear(); this.failures.delete(peer);
    return this.cookie('', true);
  }
  close() { this.sessions.clear(); this.bootstrap = undefined; }
}
