import { DatabaseSync } from 'node:sqlite';
import {
  closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync,
  mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const INT32_MAX = 2_147_483_647;
const SAFE_MAX = Number.MAX_SAFE_INTEGER;
const SEND_FIELDS = new Set(['state', 'nativeSendId', 'messageId', 'errorCode']);

function error(code, message) {
  return Object.assign(new Error(message), { code });
}

function text(value, label, maxBytes = 4096) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') ||
      !value.isWellFormed() || Buffer.byteLength(value) > maxBytes) {
    throw error('invalid_input', `Invalid ${label}`);
  }
  return value;
}

function integer(value, label, max = SAFE_MAX, min = 1) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw error('invalid_input', `Invalid ${label}`);
  }
  return value;
}

function kind(value) {
  if (value !== 'user' && value !== 'group') throw error('invalid_input', 'Invalid peer kind');
  return value;
}

// No coercion, accessors, toJSON hooks, silent omission, or non-JSON values.
// Sorting keys recursively gives object-order-independent idempotency hashes.
function canonical(value) {
  const seen = new Set();
  function visit(item, depth) {
    if (depth > 100) throw error('invalid_input', 'JSON is too deeply nested');
    if (item === null || typeof item === 'boolean') return JSON.stringify(item);
    if (typeof item === 'string') {
      if (!item.isWellFormed()) throw error('invalid_input', 'Invalid JSON string');
      return JSON.stringify(item);
    }
    if (typeof item === 'number' && Number.isFinite(item) &&
        (!Number.isInteger(item) || Number.isSafeInteger(item))) return JSON.stringify(item);
    if (typeof item !== 'object' || item === null || seen.has(item)) {
      throw error('invalid_input', 'Expected finite, acyclic JSON values');
    }
    const array = Array.isArray(item);
    if (!array && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) {
      throw error('invalid_input', 'Expected a plain JSON object');
    }
    if (Object.getOwnPropertySymbols(item).length) throw error('invalid_input', 'Invalid JSON keys');
    seen.add(item);
    let result;
    if (array) {
      const values = [];
      if (Object.keys(item).length !== item.length) throw error('invalid_input', 'Invalid JSON array');
      for (let i = 0; i < item.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(item, String(i));
        if (!descriptor || !('value' in descriptor)) throw error('invalid_input', 'Invalid JSON array');
        values.push(visit(descriptor.value, depth + 1));
      }
      result = `[${values.join(',')}]`;
    } else {
      const values = [];
      for (const key of Object.getOwnPropertyNames(item).sort()) {
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!key.isWellFormed() || !descriptor.enumerable || !('value' in descriptor)) {
          throw error('invalid_input', 'Invalid JSON property');
        }
        values.push(`${JSON.stringify(key)}:${visit(descriptor.value, depth + 1)}`);
      }
      result = `{${values.join(',')}}`;
    }
    seen.delete(item);
    return result;
  }
  const result = visit(value, 0);
  if (Buffer.byteLength(result) > 1_048_576) throw error('invalid_input', 'JSON exceeds 1 MiB');
  return result;
}

function jsonObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw error('invalid_input', 'Expected a JSON object');
  }
  return canonical(value);
}

function statIfPresent(path) {
  try { return lstatSync(path); } catch (cause) {
    if (cause.code === 'ENOENT') return undefined;
    throw cause;
  }
}

function ownedRegular(stat) {
  return stat.isFile() && stat.nlink === 1 &&
    (typeof process.getuid !== 'function' || stat.uid === process.getuid());
}

function privateDirectory(path) {
  const root = parse(path).root;
  let current = root;
  for (const part of path.slice(root.length).split('/').filter(Boolean)) {
    current = join(current, part);
    let stat = statIfPresent(current);
    if (!stat) {
      try { mkdirSync(current, { mode: 0o700 }); } catch (cause) {
        if (cause.code !== 'EEXIST') throw cause;
      }
      stat = lstatSync(current);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw error('unsafe_path', 'Unsafe database directory');
  }
  const stat = lstatSync(path);
  // Never chmod an arbitrary existing parent (including a caller's home or cwd).
  if ((stat.mode & 0o777) !== 0o700 || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
    throw error('unsafe_path', 'Database requires a private, owned directory (0700)');
  }
}

function processIdentity(pid) {
  // Linux start ticks distinguish PID reuse; boot ID distinguishes host reboots.
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return {
      start: stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19],
      boot: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
    };
  } catch { return undefined; }
}

function ownerAlive(owner) {
  if (!owner || !Number.isSafeInteger(owner.pid) || owner.pid < 1) {
    throw error('store_locked', 'Unrecognized lock; manual inspection required');
  }
  try { process.kill(owner.pid, 0); } catch (cause) {
    if (cause.code === 'ESRCH') return false;
    // EPERM and all unknown failures are conservatively considered alive.
    return true;
  }
  const identity = processIdentity(owner.pid);
  if (identity && typeof owner.start === 'string' && typeof owner.boot === 'string') {
    return identity.start === owner.start && identity.boot === owner.boot;
  }
  return true;
}

/** One process / one database; all mutating operations commit synchronously. */
export class Store {
  #db;
  #lockPath;
  #lockStat;
  #maxPending;

  constructor({ path, maxPending = 10000 } = {}) {
    text(path, 'database path');
    integer(maxPending, 'maxPending', SAFE_MAX, 0);
    path = resolve(path);
    privateDirectory(dirname(path));
    this.#maxPending = maxPending;
    this.#lockPath = `${path}.lock`;
    for (const name of [path, this.#lockPath, `${path}-journal`, `${path}-wal`, `${path}-shm`]) {
      const stat = statIfPresent(name);
      if (stat && !ownedRegular(stat)) throw error('unsafe_path', 'Unsafe database or lock file');
    }
    let fd;
    try {
      fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
      if (!ownedRegular(fstatSync(fd))) throw error('unsafe_path', 'Unsafe database file');
      fchmodSync(fd, 0o600);
    } finally { if (fd !== undefined) closeSync(fd); }
    try {
      this.#db = new DatabaseSync(path);
      this.#db.exec('PRAGMA busy_timeout=0; PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE');
      // SQLite's kernel-backed exclusive lock serializes stale-lock reclamation.
      // Two simultaneous recoverers can never unlink each other's new live lock.
      this.#acquireLock();
      this.#db.exec(`
        CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT OR IGNORE INTO metadata VALUES ('cursor', '0');
        CREATE TABLE IF NOT EXISTS peers (
          id INTEGER PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
          kind TEXT NOT NULL CHECK(kind IN ('user','group')), native_id TEXT NOT NULL,
          UNIQUE(kind, native_id)
        );
        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY CHECK(id BETWEEN 1 AND 2147483647), native_id TEXT NOT NULL UNIQUE
        );
        CREATE TABLE IF NOT EXISTS outbox (
          id INTEGER PRIMARY KEY AUTOINCREMENT CHECK(id BETWEEN 1 AND 9007199254740991),
          cursor TEXT NOT NULL UNIQUE, event TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sends (
          key TEXT PRIMARY KEY, hash TEXT NOT NULL, payload TEXT NOT NULL,
          state TEXT NOT NULL, native_send_id TEXT, message_id INTEGER, error_code TEXT
        );
        CREATE TABLE IF NOT EXISTS event_post_attempts (
          endpoint_id TEXT NOT NULL, event_id INTEGER NOT NULL, payload_hash TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('unknown','accepted','failed')),
          PRIMARY KEY(endpoint_id,event_id)
        );
        COMMIT;
      `);
    } catch (cause) {
      try { this.#db?.close(); } finally { this.#db = undefined; this.#releaseLock(); }
      if (cause.code === 'ERR_SQLITE_ERROR' && /locked|busy/i.test(cause.message)) {
        throw error('store_locked', 'Database already has an owner');
      }
      throw cause;
    }
  }

  #acquireLock() {
    const existing = statIfPresent(this.#lockPath);
    if (existing) {
      if (!ownedRegular(existing)) throw error('unsafe_path', 'Unsafe lock file');
      let owner;
      try { owner = JSON.parse(readFileSync(this.#lockPath, 'utf8')); } catch {
        // A crash between O_EXCL and fsync may leave an empty/partial lock.
        // The SQLite EXCLUSIVE transaction proves no constructor is writing it.
        owner = undefined;
      }
      if (owner !== undefined && ownerAlive(owner)) throw error('store_locked', 'Database already has an owner');
      unlinkSync(this.#lockPath);
    }
    const fd = openSync(this.#lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    try {
      this.#lockStat = fstatSync(fd);
      fchmodSync(fd, 0o600);
      writeFileSync(fd, JSON.stringify({ pid: process.pid, ...processIdentity(process.pid), token: randomUUID() }));
      fsyncSync(fd);
    } finally { closeSync(fd); }
  }

  #releaseLock() {
    if (!this.#lockStat) return;
    const current = statIfPresent(this.#lockPath);
    if (current && current.dev === this.#lockStat.dev && current.ino === this.#lockStat.ino) unlinkSync(this.#lockPath);
    this.#lockStat = undefined;
  }

  #open() {
    if (!this.#db) throw error('store_closed', 'Store is closed');
  }

  #transaction(operation) {
    this.#open();
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.#db.exec('COMMIT');
      return result;
    } catch (cause) {
      this.#db.exec('ROLLBACK');
      throw cause;
    }
  }

  bind({ serverId, accountId, ownUsername } = {}) {
    const binding = canonical({
      serverId: text(serverId, 'serverId'), accountId: text(accountId, 'accountId'),
      ownUsername: text(ownUsername, 'ownUsername'),
    });
    return this.#transaction(() => {
      const old = this.#db.prepare("SELECT value FROM metadata WHERE key='binding'").get();
      if (old && old.value !== binding) throw error('binding_mismatch', 'Backend/account identity does not match this database');
      if (!old) this.#db.prepare("INSERT INTO metadata VALUES ('binding', ?)").run(binding);
    });
  }

  #allocate(table, nativeId, peerKind, max) {
    return this.#transaction(() => {
      const where = peerKind ? 'native_id=? AND kind=?' : 'native_id=?';
      const args = peerKind ? [nativeId, peerKind] : [nativeId];
      const old = this.#db.prepare(`SELECT id FROM ${table} WHERE ${where}`).get(...args);
      if (old) return old.id;
      const last = this.#db.prepare(`SELECT COALESCE(MAX(id),0) AS id FROM ${table}`).get().id;
      if (last >= max) throw error('id_exhausted', 'Numeric ID space exhausted');
      const id = last + 1;
      if (peerKind) this.#db.prepare('INSERT INTO peers (id, native_id, kind) VALUES (?, ?, ?)').run(id, nativeId, peerKind);
      else this.#db.prepare('INSERT INTO messages (id, native_id) VALUES (?, ?)').run(id, nativeId);
      return id;
    });
  }

  peer(peerKind, nativeId) {
    return this.#allocate('peers', text(nativeId, 'native peer ID'), kind(peerKind), SAFE_MAX);
  }

  nativePeer(peerKind, onebotId) {
    this.#open();
    kind(peerKind); integer(onebotId, 'OneBot peer ID');
    return this.#db.prepare('SELECT native_id FROM peers WHERE kind=? AND id=?').get(peerKind, onebotId)?.native_id;
  }

  message(nativeId) {
    return this.#allocate('messages', text(nativeId, 'native message ID'), undefined, INT32_MAX);
  }

  nativeMessage(onebotId) {
    this.#open();
    integer(onebotId, 'OneBot message ID', INT32_MAX);
    return this.#db.prepare('SELECT native_id FROM messages WHERE id=?').get(onebotId)?.native_id;
  }

  get cursor() {
    this.#open();
    return this.#db.prepare("SELECT value FROM metadata WHERE key='cursor'").get().value;
  }

  acceptEvent(cursor, eventOrNull) {
    if (typeof cursor !== 'string' || cursor.length > 4096 || !/^[0-9]+$/.test(cursor)) {
      throw error('invalid_input', 'Invalid decimal cursor');
    }
    const next = BigInt(cursor);
    const event = eventOrNull === null ? null : jsonObject(eventOrNull);
    return this.#transaction(() => {
      if (next <= BigInt(this.cursor)) return false;
      if (event !== null) {
        if (this.pendingCount() >= this.#maxPending) throw error('outbox_full', 'Pending outbox is full');
        this.#db.prepare('INSERT INTO outbox (cursor,event) VALUES (?,?)').run(next.toString(), event);
      }
      this.#db.prepare("UPDATE metadata SET value=? WHERE key='cursor'").run(next.toString());
      return true;
    });
  }

  pending(limit = 100) {
    this.#open(); integer(limit, 'pending limit', SAFE_MAX, 0);
    return this.#db.prepare('SELECT id,event FROM outbox ORDER BY id LIMIT ?').all(limit)
      .map(({ id, event }) => ({ id, event: JSON.parse(event) }));
  }

  delivered(id) {
    this.#open(); integer(id, 'outbox ID');
    return this.#db.prepare('DELETE FROM outbox WHERE id=?').run(id).changes !== 0;
  }

  pendingCount() {
    this.#open();
    return this.#db.prepare('SELECT COUNT(*) AS count FROM outbox').get().count;
  }

  /** Claim an HTTP report once before effects. Unknown claims survive crash/restart;
   * the caller must never replay them. Contains no URL, token or message body. */
  claimEventPost(endpointId, eventId, payloadHash) {
    text(endpointId, 'endpoint ID', 64); integer(eventId, 'outbox ID');
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(endpointId) ||
      typeof payloadHash !== 'string' || !/^[a-f0-9]{64}$/.test(payloadHash)) throw error('invalid_input', 'Invalid POST claim');
    return this.#transaction(() => {
      const old = this.#db.prepare('SELECT payload_hash,state FROM event_post_attempts WHERE endpoint_id=? AND event_id=?').get(endpointId, eventId);
      if (old) {
        if (old.payload_hash !== payloadHash) throw error('event_post_conflict', 'POST payload does not match prior claim');
        return { claimed: false, state: old.state };
      }
      if (!this.#db.prepare('SELECT id FROM outbox WHERE id=?').get(eventId)) throw error('event_not_found', 'Unknown pending event');
      this.#db.prepare("INSERT INTO event_post_attempts VALUES (?,?,?,'unknown')").run(endpointId, eventId, payloadHash);
      return { claimed: true, state: 'unknown' };
    });
  }

  settleEventPost(endpointId, eventId, payloadHash, state) {
    text(endpointId, 'endpoint ID', 64); integer(eventId, 'outbox ID');
    if (!['accepted', 'failed', 'unknown'].includes(state) || typeof payloadHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(payloadHash)) throw error('invalid_input', 'Invalid POST outcome');
    return this.#transaction(() => {
      const old = this.#db.prepare('SELECT payload_hash,state FROM event_post_attempts WHERE endpoint_id=? AND event_id=?').get(endpointId, eventId);
      if (!old || old.payload_hash !== payloadHash) throw error('event_post_conflict', 'POST outcome does not match claim');
      if (old.state === 'unknown') this.#db.prepare('UPDATE event_post_attempts SET state=? WHERE endpoint_id=? AND event_id=?').run(state, endpointId, eventId);
      return old.state === 'unknown' ? state : old.state;
    });
  }

  eventPostStats() {
    this.#open();
    const result = { accepted: 0, failed: 0, unknown: 0 };
    for (const row of this.#db.prepare('SELECT state,COUNT(*) AS count FROM event_post_attempts GROUP BY state').all()) result[row.state] = row.count;
    return result;
  }

  // Counts only: never expose persisted payloads, native IDs or send keys to a dashboard.
  stats() {
    this.#open();
    const peers = this.#db.prepare("SELECT kind, COUNT(*) AS count FROM peers GROUP BY kind").all();
    const sendStates = { prepared: 0, inflight: 0, accepted: 0, needs_review: 0,
      conflict: 0, failed: 0, cancelled: 0, other: 0 };
    let sendIntents = 0;
    for (const row of this.#db.prepare('SELECT state, COUNT(*) AS count FROM sends GROUP BY state').all()) {
      sendIntents += row.count;
      const state = Object.hasOwn(sendStates, row.state) ? row.state : 'other';
      sendStates[state] += row.count;
    }
    return {
      cursor: this.cursor,
      pendingEvents: this.pendingCount(),
      mappedUsers: peers.find(row => row.kind === 'user')?.count ?? 0,
      mappedGroups: peers.find(row => row.kind === 'group')?.count ?? 0,
      mappedMessages: this.#db.prepare('SELECT COUNT(*) AS count FROM messages').get().count,
      sendIntents, sendStates,
    };
  }

  beginSend(key, payload) {
    text(key, 'idempotency key');
    const encoded = canonical(payload);
    const hash = createHash('sha256').update(encoded).digest('hex');
    return this.#transaction(() => {
      const old = this.#db.prepare('SELECT hash FROM sends WHERE key=?').get(key);
      if (old && old.hash !== hash) throw error('idempotency_conflict', 'Idempotency key has a different payload');
      if (!old) this.#db.prepare("INSERT INTO sends (key,hash,payload,state) VALUES (?,?,?,'prepared')").run(key, hash, encoded);
      return this.send(key);
    });
  }

  send(key) {
    this.#open(); text(key, 'idempotency key');
    const row = this.#db.prepare(`SELECT key,payload,state,native_send_id AS nativeSendId,
      message_id AS messageId,error_code AS errorCode FROM sends WHERE key=?`).get(key);
    return row ? { ...row, payload: JSON.parse(row.payload) } : undefined;
  }

  updateSend(key, patch) {
    this.#open(); text(key, 'idempotency key');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
        (Object.getPrototypeOf(patch) !== Object.prototype && Object.getPrototypeOf(patch) !== null) ||
        Reflect.ownKeys(patch).some(name => !SEND_FIELDS.has(name))) throw error('invalid_input', 'Invalid send patch');
    const columns = { state: 'state', nativeSendId: 'native_send_id', messageId: 'message_id', errorCode: 'error_code' };
    const fields = Object.keys(patch);
    const values = fields.map(name => {
      const descriptor = Object.getOwnPropertyDescriptor(patch, name);
      if (!('value' in descriptor)) throw error('invalid_input', 'Invalid send patch');
      const value = descriptor.value;
      if (name === 'messageId') return value === null ? null : integer(value, name, INT32_MAX);
      if (name !== 'state' && value === null) return null;
      return text(value, name);
    });
    return this.#transaction(() => {
      if (!this.send(key)) throw error('send_not_found', 'Unknown send key');
      if (fields.length) this.#db.prepare(`UPDATE sends SET ${fields.map(name => `${columns[name]}=?`).join(',')} WHERE key=?`).run(...values, key);
      return this.send(key);
    });
  }

  close() {
    if (!this.#db) return;
    this.#db.close();
    this.#db = undefined;
    this.#releaseLock();
  }
}
