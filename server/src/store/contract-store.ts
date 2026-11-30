import type { Stats } from 'node:fs';
import {
  closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync,
  mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { NativeEvent, NativeMessage } from '../contract/native.ts';
import type {
  CursorRow, DeliveryRow, EndpointLogRow, EventPostAttemptRow,
  IdMapRow, InboundDelivery, MessageMapRow, OutboxRow,
  PanelStorePort, PeerKind, SendIntentRow, StoreBinding, StorePage,
  StorePageQuery, StorePort, AccountStatsStorePort,
} from '../contract/store.ts';

/** panel_messages.projection holds the panel row plus, under this key, the stored upstream message. */
const STORED = '$stored';
type PanelRow = import('../contract/panel-api.ts').Message & { [STORED]?: NativeMessage };
const withoutStored = ({ [STORED]: _stored, ...message }: PanelRow): import('../contract/panel-api.ts').Message => message;
const SCHEMA_SQL = readFileSync(new URL('../contract/schema.sql', import.meta.url), 'utf8');
const MESSAGE_STATS_SQL = /CREATE TABLE message_stats \([^;]*;/.exec(SCHEMA_SQL)![0];
const HOUR_MS = 3_600_000;

export const PEER_ID_MIN = 1_000_000_000;
export const PEER_ID_MAX = 2_147_483_646; // [10^9, 2^31 - 1)
const PEER_ID_SPAN = PEER_ID_MAX - PEER_ID_MIN + 1; // 1_147_483_647

export const MESSAGE_ID_MIN = 1;
export const MESSAGE_ID_MAX = 2_147_483_646; // [1, 2^31 - 1)
const MESSAGE_ID_SPAN = MESSAGE_ID_MAX - MESSAGE_ID_MIN + 1; // 2_147_483_646

const DAY_MS = 86_400_000;
const MIB = 1024 * 1024;
const DEFAULT_OUTBOX_MAX_MB = 1024;
const DEFAULT_MESSAGE_RETENTION_DAYS = 30;
const DEFAULT_SEND_RETENTION_DAYS = 30;
const DEFAULT_POST_RETENTION_DAYS = 30;
const EPOCH_ISO = '1970-01-01T00:00:00.000Z';

const TERMINAL_SEND_STATES = new Set(['accepted', 'failed', 'cancelled']);
const MUTABLE_SEND_COLUMNS: Record<string, string> = {
  state: 'state',
  native_send_id: 'native_send_id',
  native_job_id: 'native_job_id',
  message_num: 'message_num',
  server_id: 'server_id',
  error_code: 'error_code',
  failure_detail: 'failure_detail',
  updated_at: 'updated_at',
  expires_at: 'expires_at',
};

export type OutboxFullPolicy = 'drop_oldest' | 'pause_endpoint' | 'drop_new';

export interface EndpointOutboxPolicy {
  name?: string;
  maxMB?: number;
  limitBytes?: number;
  onFull?: OutboxFullPolicy;
}

export interface OutboxUsage {
  pending: number;
  bytes: number;
  limitBytes: number;
}

export interface PurgeResult {
  messages: number;
  outbox: number;
  sendIntents: number;
  postAttempts: number;
}

export interface SendReviewRow {
  endpoint_id: string;
  caller_key: string;
  resolution: 'sent' | 'not_sent';
  reviewed_at: string;
}

export interface ContractStoreOptions {
  path: string;
  salt?: string;
  messageRetentionDays?: number;
  sendIntentRetentionDays?: number;
  postAttemptRetentionDays?: number;
  endpoints?: Record<string, EndpointOutboxPolicy>;
  now?: () => Date | number | string;
}

interface ResolvedOutboxPolicy {
  limitBytes: number;
  onFull: OutboxFullPolicy;
}

function storeError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function toIsoTimestamp(value: Date | number | string): string {
  return new Date(value).toISOString();
}

function escapeLike(term: string): string {
  return term.toLowerCase().replace(/[\\%_]/g, ch => `\\${ch}`);
}

function sha1Uint32BE(input: string): number {
  return createHash('sha1').update(input, 'utf8').digest().readUInt32BE(0);
}

/** Deterministic peer number candidate per README sign-off §1: [10^9, 2^31 - 1). */
export function candidatePeerNumber(kind: PeerKind, native: string, salt = ''): number {
  const prefix = kind === 'user' ? 'u' : 'g';
  const v = sha1Uint32BE(`${salt}${prefix}${native}`);
  return PEER_ID_MIN + (v % PEER_ID_SPAN);
}

/** Deterministic message number candidate per README sign-off §1: [1, 2^31 - 1). */
export function candidateMessageNumber(accountId: string, messageId: string, salt = ''): number {
  const v = sha1Uint32BE(`${salt}m${accountId}\u0000${messageId}`);
  return MESSAGE_ID_MIN + (v % MESSAGE_ID_SPAN);
}

function resolveOutboxPolicy(policy?: EndpointOutboxPolicy): ResolvedOutboxPolicy {
  const onFull = policy?.onFull ?? 'drop_oldest';
  if (policy?.limitBytes !== undefined) {
    const limitBytes = policy.limitBytes;
    return { limitBytes, onFull };
  }
  const maxMB = policy?.maxMB ?? DEFAULT_OUTBOX_MAX_MB;
  return { limitBytes: Math.floor(maxMB * MIB), onFull };
}

function statIfPresent(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw cause;
  }
}

function ownedRegular(stat: Stats): boolean {
  return stat.isFile() && stat.nlink === 1 &&
    (typeof process.getuid !== 'function' || stat.uid === process.getuid());
}

function privateDirectory(path: string): void {
  const root = parse(path).root;
  let current = root;
  for (const part of path.slice(root.length).split('/').filter(Boolean)) {
    current = join(current, part);
    let stat = statIfPresent(current);
    if (!stat) {
      try {
        mkdirSync(current, { mode: 0o700 });
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
      }
      stat = lstatSync(current);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw storeError('unsafe_path', 'Unsafe database directory');
    }
  }
  const stat = lstatSync(path);
  if ((stat.mode & 0o777) !== 0o700 || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
    throw storeError('unsafe_path', 'Database requires a private, owned directory (0700)');
  }
}

function processIdentity(pid: number): { start: string; boot: string } | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return {
      start: stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19],
      boot: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
    };
  } catch {
    return undefined;
  }
}

function ownerAlive(owner: { pid?: unknown; start?: unknown; boot?: unknown } | undefined): boolean {
  if (!owner || typeof owner.pid !== 'number' || !Number.isSafeInteger(owner.pid) || owner.pid < 1) {
    throw storeError('store_locked', 'Unrecognized lock; manual inspection required');
  }
  try {
    process.kill(owner.pid, 0);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ESRCH') return false;
    return true;
  }
  const identity = processIdentity(owner.pid);
  if (identity && typeof owner.start === 'string' && typeof owner.boot === 'string') {
    return identity.start === owner.start && identity.boot === owner.boot;
  }
  return true;
}

function sameBinding(a: StoreBinding, b: StoreBinding): boolean {
  return a.serverId === b.serverId && a.accountId === b.accountId && a.ownUsername === b.ownUsername;
}

function mapPeerRow(row: Record<string, unknown>): IdMapRow {
  return {
    kind: row.kind as PeerKind,
    native: row.native as string,
    num: row.num as number,
    first_seen: row.first_seen as string,
  };
}

function mapMessageRow(row: Record<string, unknown>): MessageMapRow {
  return {
    account_id: row.account_id as string,
    native: row.native as string,
    num: row.num as number,
    server_id: (row.server_id as string | null) ?? null,
    thread_id: row.thread_id as string,
    first_seen: row.first_seen as string,
    expires_at: row.expires_at as string,
  };
}

function mapOutboxRow(row: Record<string, unknown>): OutboxRow {
  return {
    id: row.id as number,
    endpoint_id: row.endpoint_id as string,
    cursor: row.cursor as string,
    event_index: row.event_index as number,
    message_num: (row.message_num as number | null) ?? null,
    payload: row.payload as string,
    byte_length: row.byte_length as number,
    created_at: row.created_at as string,
    expires_at: (row.expires_at as string | null) ?? null,
    claimed_at: (row.claimed_at as string | null) ?? null,
    delivered_at: (row.delivered_at as string | null) ?? null,
    outcome: row.outcome as string,
  };
}

function mapSendIntentRow(row: Record<string, unknown>): SendIntentRow {
  return {
    endpoint_id: row.endpoint_id as string,
    key: row.key as string,
    caller_key: row.caller_key as string,
    part_index: row.part_index as number,
    upstream_key: row.upstream_key as string,
    payload_hash: row.payload_hash as string,
    payload: row.payload as string,
    action: row.action as string,
    thread_id: row.thread_id as string,
    state: row.state as string,
    native_send_id: (row.native_send_id as string | null) ?? null,
    native_job_id: (row.native_job_id as string | null) ?? null,
    message_num: (row.message_num as number | null) ?? null,
    server_id: (row.server_id as string | null) ?? null,
    error_code: (row.error_code as string | null) ?? null,
    failure_detail: (row.failure_detail as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
    expires_at: (row.expires_at as string | null) ?? null,
  };
}

function mapPostAttemptRow(row: Record<string, unknown>): EventPostAttemptRow {
  return {
    endpoint_id: row.endpoint_id as string,
    event_id: row.event_id as number,
    payload_hash: row.payload_hash as string,
    state: row.state as string,
    claimed_at: (row.claimed_at as string | null) ?? null,
    settled_at: (row.settled_at as string | null) ?? null,
  };
}

function mapEndpointLogRow(row: Record<string, unknown>): EndpointLogRow {
  return {
    id: row.id as number,
    endpoint_id: row.endpoint_id as string,
    at: row.at as string,
    kind: row.kind as string,
    name: row.name as string,
    summary: row.summary as string,
    result: row.result as string,
    detail: (row.detail as string | null) ?? null,
    ms: (row.ms as number | null) ?? null,
    cursor: (row.cursor as string | null) ?? null,
    send_key: (row.send_key as string | null) ?? null,
  };
}

function mapDeliveryRow(row: Record<string, unknown>): DeliveryRow {
  return {
    endpoint_id: row.endpoint_id as string,
    account_id: row.account_id as string,
    message_native: row.message_native as string,
    cursor: row.cursor as string,
    state: row.state as string,
    reason: (row.reason as string | null) ?? null,
    updated_at: row.updated_at as string,
  };
}

/**
 * Contract v1 SQLite store implementing StorePort and PanelStorePort.
 * Single process per database, synchronous transactions, no network effects.
 */
export class ContractStore implements StorePort, PanelStorePort, AccountStatsStorePort {
  #db: DatabaseSync | undefined;
  #lockPath: string;
  #lockStat: Stats | undefined;
  #salt = '';
  #binding: StoreBinding | undefined;
  #messageRetentionDays: number;
  #sendIntentRetentionDays: number;
  #postAttemptRetentionDays: number;
  #now: () => Date | number | string;
  #txDepth = 0;
  #savepointSeq = 0;
  #outboxPolicies = new Map<string, ResolvedOutboxPolicy>();
  #pausedEndpoints = new Set<string>();
  #collisionCount = 0;

  constructor(options: ContractStoreOptions) {
    const rawPath = options.path;
    const configuredSalt = options.salt ?? '';
    this.#messageRetentionDays = options.messageRetentionDays === undefined
      ? DEFAULT_MESSAGE_RETENTION_DAYS
      : options.messageRetentionDays;
    this.#sendIntentRetentionDays = options.sendIntentRetentionDays === undefined
      ? DEFAULT_SEND_RETENTION_DAYS
      : options.sendIntentRetentionDays;
    this.#postAttemptRetentionDays = options.postAttemptRetentionDays === undefined
      ? DEFAULT_POST_RETENTION_DAYS
      : options.postAttemptRetentionDays;
    this.#now = options.now ?? (() => new Date());

    const initialPolicies = new Map<string, { policy: ResolvedOutboxPolicy; name?: string }>();
    if (options.endpoints !== undefined) {
      for (const [id, cfg] of Object.entries(options.endpoints)) {
        const name = cfg.name;
        initialPolicies.set(id, { policy: resolveOutboxPolicy(cfg), name });
      }
    }

    const dbPath = resolve(rawPath);
    privateDirectory(dirname(dbPath));
    this.#lockPath = `${dbPath}.lock`;
    for (const name of [dbPath, this.#lockPath, `${dbPath}-journal`, `${dbPath}-wal`, `${dbPath}-shm`]) {
      const stat = statIfPresent(name);
      if (stat && !ownedRegular(stat)) throw storeError('unsafe_path', 'Unsafe database or lock file');
    }
    let fd: number | undefined;
    try {
      fd = openSync(dbPath, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
      if (!ownedRegular(fstatSync(fd))) throw storeError('unsafe_path', 'Unsafe database file');
      fchmodSync(fd, 0o600);
    } finally {
      if (fd !== undefined) closeSync(fd);
    }

    try {
      this.#db = new DatabaseSync(dbPath);
      this.#db.exec('PRAGMA busy_timeout=0; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
      this.#acquireLock();
      this.#db.exec('PRAGMA busy_timeout=5000; COMMIT; PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON');

      const hasMetadata = Boolean(
        this.#db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='metadata'").get(),
      );
      if (!hasMetadata) {
        this.#db.exec(SCHEMA_SQL);
      }
      // Databases created before message_stats existed get the table on open (same schema version).
      if (!this.#db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='message_stats'").get()) {
        this.#db.exec(MESSAGE_STATS_SQL);
      }

      this.#db.exec('BEGIN IMMEDIATE');
      try {
        this.#db.prepare("INSERT OR IGNORE INTO metadata (key, value) VALUES ('schema_version', '1')").run();
        const version = this.#db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get()?.value;
        if (version !== '1') {
          throw storeError('schema_mismatch', `Unsupported contract schema version: ${String(version)}`);
        }
        this.#db.prepare("INSERT OR IGNORE INTO metadata (key, value) VALUES ('hash_salt', ?)").run(configuredSalt);
        this.#salt = this.#db.prepare("SELECT value FROM metadata WHERE key='hash_salt'").get()!.value as string;

        const savedBinding = this.#db.prepare("SELECT value FROM metadata WHERE key='binding'").get();
        if (savedBinding) {
          this.#binding = JSON.parse(savedBinding.value as string) as StoreBinding;
        }

        const nowIso = this.#nowIso();
        for (const [id, { policy, name }] of initialPolicies) {
          this.#outboxPolicies.set(id, policy);
          this.#upsertEndpointRow(id, name, nowIso);
          if (policy.onFull === 'pause_endpoint' && this.#pendingBytes(id) >= policy.limitBytes) {
            this.#pausedEndpoints.add(id);
          }
        }
        this.#db.exec('COMMIT');
      } catch (inner) {
        try { this.#db.exec('ROLLBACK'); } catch { /* ignore rollback error */ }
        throw inner;
      }
      this.#db.exec('PRAGMA busy_timeout=0');
    } catch (cause) {
      try { this.#db?.close(); } finally {
        this.#db = undefined;
        this.#releaseLock();
      }
      if ((cause as NodeJS.ErrnoException).code === 'ERR_SQLITE_ERROR' && /locked|busy/i.test((cause as Error).message)) {
        throw storeError('store_locked', 'Database already has an owner');
      }
      throw cause;
    }
  }

  #acquireLock(): void {
    const existing = statIfPresent(this.#lockPath);
    if (existing) {
      if (!ownedRegular(existing)) throw storeError('unsafe_path', 'Unsafe lock file');
      let owner: { pid?: unknown; start?: unknown; boot?: unknown } | undefined;
      try {
        owner = JSON.parse(readFileSync(this.#lockPath, 'utf8')) as { pid?: unknown; start?: unknown; boot?: unknown };
      } catch {
        owner = undefined;
      }
      if (owner !== undefined && ownerAlive(owner)) {
        throw storeError('store_locked', 'Database already has an owner');
      }
      unlinkSync(this.#lockPath);
    }
    const fd = openSync(
      this.#lockPath,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      this.#lockStat = fstatSync(fd);
      fchmodSync(fd, 0o600);
      writeFileSync(fd, JSON.stringify({
        pid: process.pid,
        ...processIdentity(process.pid),
        token: randomUUID(),
      }));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  #releaseLock(): void {
    if (!this.#lockStat) return;
    const current = statIfPresent(this.#lockPath);
    if (current && current.dev === this.#lockStat.dev && current.ino === this.#lockStat.ino) {
      unlinkSync(this.#lockPath);
    }
    this.#lockStat = undefined;
  }

  #dbOrThrow(): DatabaseSync {
    if (!this.#db) throw storeError('store_closed', 'Store is closed');
    return this.#db;
  }

  #nowMs(): number {
    const value = this.#now();
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number') return value;
    const parsed = Date.parse(value);
    return parsed;
  }

  #nowIso(): string {
    const ms = this.#nowMs();
    return new Date(ms).toISOString();
  }

  #ensureEndpoint(db: DatabaseSync, endpointId: string, nowIso: string): void {
    db.prepare(
      'INSERT INTO endpoint_registry (id, name, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING',
    ).run(endpointId, endpointId, nowIso);
  }

  #upsertEndpointRow(endpointId: string, name: string | undefined, nowIso: string): void {
    const db = this.#dbOrThrow();
    if (name !== undefined) {
      db.prepare(`
        INSERT INTO endpoint_registry (id, name, created_at, deleted_at)
        VALUES (?, ?, ?, NULL)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, deleted_at = NULL
      `).run(endpointId, name, nowIso);
    } else {
      db.prepare(`
        INSERT INTO endpoint_registry (id, name, created_at, deleted_at)
        VALUES (?, ?, ?, NULL)
        ON CONFLICT(id) DO UPDATE SET deleted_at = NULL
      `).run(endpointId, endpointId, nowIso);
    }
  }

  #policyFor(endpointId: string): ResolvedOutboxPolicy {
    return this.#outboxPolicies.get(endpointId) ?? {
      limitBytes: DEFAULT_OUTBOX_MAX_MB * MIB,
      onFull: 'drop_oldest',
    };
  }

  #pendingBytes(endpointId: string): number {
    const db = this.#dbOrThrow();
    const row = db.prepare(
      "SELECT COALESCE(SUM(byte_length), 0) AS bytes FROM outbox WHERE endpoint_id = ? AND outcome = 'pending'",
    ).get(endpointId);
    return (row?.bytes as number) ?? 0;
  }

  #nextOutboxId(): number {
    const db = this.#dbOrThrow();
    const row = db.prepare(`INSERT INTO metadata (key, value) VALUES ('outbox_sequence', '1')
      ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)
      RETURNING value`).get()!;
    return Number(row.value);
  }

  #incrementDropped(endpointId: string, count = 1): void {
    this.#dbOrThrow().prepare(`INSERT INTO metadata (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + CAST(excluded.value AS INTEGER) AS TEXT)`)
      .run(`outbox_dropped:${endpointId}`, String(count));
  }

  transaction<T>(work: () => T): T {
    const db = this.#dbOrThrow();
    const savedBinding = this.#binding ? { ...this.#binding } : undefined;
    const savedPolicies = new Map(this.#outboxPolicies);
    const savedPaused = new Set(this.#pausedEndpoints);
    const savedCollisions = this.#collisionCount;

    if (this.#txDepth === 0) {
      db.exec('BEGIN IMMEDIATE');
      this.#txDepth++;
      try {
        const result = work();
        db.exec('COMMIT');
        return result;
      } catch (cause) {
        this.#outboxPolicies = savedPolicies;
        this.#binding = savedBinding;
        this.#pausedEndpoints = savedPaused;
        this.#collisionCount = savedCollisions;
        try { db.exec('ROLLBACK'); } catch { /* ignore rollback failure */ }
        throw cause;
      } finally {
        this.#txDepth--;
      }
    }

    const sp = `sp_${++this.#savepointSeq}`;
    db.exec(`SAVEPOINT ${sp}`);
    this.#txDepth++;
    try {
      const result = work();
      db.exec(`RELEASE SAVEPOINT ${sp}`);
      return result;
    } catch (cause) {
      this.#outboxPolicies = savedPolicies;
      this.#binding = savedBinding;
      this.#pausedEndpoints = savedPaused;
      this.#collisionCount = savedCollisions;
      try { db.exec(`ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}`); } catch { /* ignore */ }
      throw cause;
    } finally {
      this.#txDepth--;
    }
  }

  bind(binding: StoreBinding): void {
    const clean = { ...binding };
    this.transaction(() => {
      const db = this.#dbOrThrow();
      const existingRow = db.prepare("SELECT value FROM metadata WHERE key='binding'").get();
      if (existingRow) {
        const stored = JSON.parse(existingRow.value as string) as StoreBinding;
        if (!sameBinding(stored, clean)) {
          throw storeError('identity_mismatch', 'Backend or account identity does not match this database');
        }
        this.#binding = stored;
        return;
      }
      db.prepare("INSERT INTO metadata (key, value) VALUES ('binding', ?)").run(JSON.stringify(clean));
      this.#binding = clean;
    });
  }

  binding(): StoreBinding | undefined {
    this.#dbOrThrow();
    return this.#binding ? { ...this.#binding } : undefined;
  }

  endpointMetrics(id: string): import('../contract/panel-api.ts').Endpoint['stats'] {
    const db = this.#dbOrThrow(), since = new Date(Date.now() - 86400000).toISOString();
    const counts = db.prepare(`SELECT sum(kind='event' AND result='ok') events, sum(kind='action') actions,
      sum(result='failed') failed, max(CASE WHEN kind='event' AND result='ok' THEN at END) last
      FROM endpoint_log WHERE endpoint_id=? AND at>=?`).get(id, since)!;
    return { eventsOut24h: Number(counts.events ?? 0), actions24h: Number(counts.actions ?? 0), failed24h: Number(counts.failed ?? 0), lastEventAt: counts.last as string | null };
  }

  messageStats(hours: number, now?: Date | number | string): import('../contract/panel-api.ts').MessageBucket[] {
    const nowMs = Date.parse(now === undefined ? this.#nowIso() : toIsoTimestamp(now));
    const last = nowMs - nowMs % HOUR_MS, first = last - (hours - 1) * HOUR_MS;
    const rows = new Map(this.#dbOrThrow().prepare('SELECT bucket_hour, inbound, outbound FROM message_stats WHERE bucket_hour >= ? AND bucket_hour <= ?')
      .all(new Date(first).toISOString(), new Date(last).toISOString()).map(row => [row.bucket_hour as string, row]));
    return Array.from({ length: hours }, (_, i) => {
      const at = new Date(first + i * HOUR_MS).toISOString(), row = rows.get(at);
      return { at, inbound: Number(row?.inbound ?? 0), outbound: Number(row?.outbound ?? 0) };
    });
  }

  loginSince(): string | null {
    return (this.#dbOrThrow().prepare("SELECT value FROM metadata WHERE key='login_since'").get()?.value as string | undefined) ?? null;
  }

  setLoginSince(at: string | null): void {
    const db = this.#dbOrThrow();
    if (at === null) db.prepare("DELETE FROM metadata WHERE key='login_since'").run();
    else db.prepare("INSERT INTO metadata (key, value) VALUES ('login_since', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(toIsoTimestamp(at));
  }

  runtimeMetrics(cursor?: { current: string; newest: string }): import('../contract/panel-api.ts').Metrics {
    const db = this.#dbOrThrow();
    const count = (sql: string) => Number(db.prepare(sql).get()!.n);
    const since = new Date(Date.now() - 86400000).toISOString();
    const recent = (table: string, condition = '1') => Number(db.prepare(`SELECT count(*) n FROM ${table} WHERE ${condition} AND created_at >= ?`).get(since)!.n);
    return { inbound24h: Number(db.prepare('SELECT count(DISTINCT cursor) n FROM outbox WHERE created_at >= ?').get(since)!.n), forwarded24h: recent('outbox', "outcome = 'accepted'"), filtered24h: Number(db.prepare("SELECT count(*) n FROM endpoint_log WHERE result='filtered' AND at>=?").get(since)!.n),
      outbound24h: recent('send_intents'), failed24h: recent('send_intents', "state = 'failed'"),
      needsReview: count("SELECT count(*) n FROM send_intents s WHERE state = 'needs_review' AND NOT EXISTS (SELECT 1 FROM send_reviews r WHERE r.endpoint_id=s.endpoint_id AND r.caller_key=s.caller_key)"),
      idMap: { users: count("SELECT count(*) n FROM id_map WHERE kind = 'user'"), groups: count("SELECT count(*) n FROM id_map WHERE kind = 'group'"), messages: count('SELECT count(*) n FROM message_map') },
      storage: { dbMB: Number(db.prepare('PRAGMA page_count').get()!.page_count) * Number(db.prepare('PRAGMA page_size').get()!.page_size) / 1048576, mediaCacheMB: 0, mediaCacheLimitMB: 0 },
      lagEvents: cursor ? Number(BigInt(cursor.newest) - BigInt(cursor.current)) : 0,
      hourly: this.messageStats(24) };
  }

  hashSalt(): string {
    this.#dbOrThrow();
    return this.#salt;
  }

  collisions(): number {
    this.#dbOrThrow();
    return this.#collisionCount;
  }

  setIntentRetentionDays(sendDays: number, postDays: number): void {
    this.#sendIntentRetentionDays = sendDays;
    this.#postAttemptRetentionDays = postDays;
  }

  setMessageRetentionDays(days: number): void {
    this.#dbOrThrow();
    this.#messageRetentionDays = days;
  }

  setEndpointOutbox(endpointId: string, policy: EndpointOutboxPolicy): void {
    this.#dbOrThrow();
    const id = endpointId;
    const name = policy.name;
    const resolved = resolveOutboxPolicy(policy);
    this.transaction(() => {
      this.#outboxPolicies.set(id, resolved);
      this.#upsertEndpointRow(id, name, this.#nowIso());
      if (resolved.onFull !== 'pause_endpoint' || this.#pendingBytes(id) < resolved.limitBytes) {
        this.#pausedEndpoints.delete(id);
      }
    });
  }

  setEndpoints(endpoints: Record<string, EndpointOutboxPolicy>): void {
    this.#dbOrThrow();
    this.transaction(() => {
      for (const [id, policy] of Object.entries(endpoints)) {
        this.setEndpointOutbox(id, policy);
      }
    });
  }

  outboxUsage(endpointId: string): OutboxUsage {
    const db = this.#dbOrThrow();
    const id = endpointId;
    const row = db.prepare(
      "SELECT COUNT(*) AS pending, COALESCE(SUM(byte_length), 0) AS bytes FROM outbox WHERE endpoint_id = ? AND outcome = 'pending'",
    ).get(id);
    const { limitBytes } = this.#policyFor(id);
    return {
      pending: (row?.pending as number) ?? 0,
      bytes: (row?.bytes as number) ?? 0,
      limitBytes,
    };
  }

  outboxDropped(endpointId: string): number {
    this.#dbOrThrow();
    const id = endpointId;
    return Number(this.#dbOrThrow().prepare('SELECT value FROM metadata WHERE key=?').get(`outbox_dropped:${id}`)?.value ?? 0);
  }

  outboxDroppedAll(): Record<string, number> {
    this.#dbOrThrow();
    const out: Record<string, number> = {};
    for (const row of this.#dbOrThrow().prepare("SELECT key, value FROM metadata WHERE key LIKE 'outbox_dropped:%'").all()) {
      out[(row.key as string).slice('outbox_dropped:'.length)] = Number(row.value);
    }
    return out;
  }

  isEndpointPaused(endpointId: string): boolean {
    this.#dbOrThrow();
    const id = endpointId;
    return this.#pausedEndpoints.has(id);
  }

  peer(kind: PeerKind, native: string): IdMapRow {
    const k = kind;
    const nat = native;
    return this.transaction(() => {
      const db = this.#dbOrThrow();
      const existing = db.prepare(
        'SELECT kind, native, num, first_seen FROM id_map WHERE kind = ? AND native = ?',
      ).get(k, nat);
      if (existing) return mapPeerRow(existing);

      let num = candidatePeerNumber(k, nat, this.#salt);
      const checkNum = db.prepare('SELECT 1 FROM id_map WHERE num = ?');
      let probed = 0;
      while (checkNum.get(num)) {
        this.#collisionCount++;
        probed++;
        if (probed >= PEER_ID_SPAN) throw storeError('id_exhausted', 'Peer numeric ID space exhausted');
        num = num === PEER_ID_MAX ? PEER_ID_MIN : num + 1;
      }
      const firstSeen = this.#nowIso();
      db.prepare('INSERT INTO id_map (kind, native, num, first_seen) VALUES (?, ?, ?, ?)').run(k, nat, num, firstSeen);
      return { kind: k, native: nat, num, first_seen: firstSeen };
    });
  }

  nativePeer(kind: PeerKind, num: number): IdMapRow | undefined {
    const db = this.#dbOrThrow();
    const k = kind;
    const row = db.prepare(
      'SELECT kind, native, num, first_seen FROM id_map WHERE kind = ? AND num = ?',
    ).get(k, num);
    return row ? mapPeerRow(row) : undefined;
  }

  message(
    accountId: string,
    native: string,
    details?: { serverId?: string | null; threadId?: string },
  ): MessageMapRow {
    const acc = accountId;
    const nat = native;
    const serverId = details?.serverId !== undefined && details.serverId !== null
      ? details.serverId
      : null;
    const threadId = details?.threadId !== undefined
      ? details.threadId
      : '';

    return this.transaction(() => {
      const db = this.#dbOrThrow();
      const existing = db.prepare(
        'SELECT account_id, native, num, server_id, thread_id, first_seen, expires_at FROM message_map WHERE account_id = ? AND native = ?',
      ).get(acc, nat);
      if (existing) {
        const mapped = mapMessageRow(existing);
        const nextServerId = mapped.server_id ?? serverId;
        const nextThreadId = mapped.thread_id || threadId;
        if (nextServerId !== mapped.server_id || nextThreadId !== mapped.thread_id) {
          db.prepare(
            'UPDATE message_map SET server_id = ?, thread_id = ? WHERE account_id = ? AND native = ?',
          ).run(nextServerId, nextThreadId, acc, nat);
          return { ...mapped, server_id: nextServerId, thread_id: nextThreadId };
        }
        return mapped;
      }

      let num = candidateMessageNumber(acc, nat, this.#salt);
      const checkNum = db.prepare('SELECT 1 FROM message_map WHERE num = ?');
      let probed = 0;
      while (checkNum.get(num)) {
        this.#collisionCount++;
        probed++;
        if (probed >= MESSAGE_ID_SPAN) throw storeError('id_exhausted', 'Message numeric ID space exhausted');
        num = num === MESSAGE_ID_MAX ? MESSAGE_ID_MIN : num + 1;
      }
      const firstSeenMs = this.#nowMs();
      const firstSeen = new Date(firstSeenMs).toISOString();
      const expiresAt = new Date(firstSeenMs + this.#messageRetentionDays * DAY_MS).toISOString();
      db.prepare(`
        INSERT INTO message_map (account_id, native, num, server_id, thread_id, first_seen, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(acc, nat, num, serverId, threadId, firstSeen, expiresAt);
      return {
        account_id: acc,
        native: nat,
        num,
        server_id: serverId,
        thread_id: threadId,
        first_seen: firstSeen,
        expires_at: expiresAt,
      };
    });
  }

  nativeMessage(num: number): MessageMapRow | undefined {
    const db = this.#dbOrThrow();
    const row = db.prepare(
      'SELECT account_id, native, num, server_id, thread_id, first_seen, expires_at FROM message_map WHERE num = ?',
    ).get(num);
    return row ? mapMessageRow(row) : undefined;
  }

  findMessage(accountId: string, query: { native: string } | { threadId: string; serverId: string }): MessageMapRow | undefined {
    const db = this.#dbOrThrow();
    const columns = 'SELECT account_id, native, num, server_id, thread_id, first_seen, expires_at FROM message_map';
    const row = 'native' in query
      ? db.prepare(`${columns} WHERE account_id = ? AND native = ?`).get(accountId, query.native)
      : db.prepare(`${columns} WHERE account_id = ? AND thread_id = ? AND server_id = ?`).get(accountId, query.threadId, query.serverId);
    return row ? mapMessageRow(row) : undefined;
  }

  purgeExpired(now?: Date | number | string): PurgeResult {
    this.#dbOrThrow();
    const nowIso = now === undefined ? this.#nowIso() : toIsoTimestamp(now);
    const nowMs = Date.parse(nowIso);
    const sendCutoffIso = new Date(nowMs - this.#sendIntentRetentionDays * DAY_MS).toISOString();
    const postCutoffIso = new Date(nowMs - this.#postAttemptRetentionDays * DAY_MS).toISOString();

    return this.transaction(() => {
      const db = this.#dbOrThrow();
      const messages = Number(
        db.prepare('DELETE FROM message_map WHERE expires_at <= ?').run(nowIso).changes,
      );

      // Never purge pending outbox rows or rows referenced by unsettled POST claims.
      const outbox = Number(db.prepare(`
        DELETE FROM outbox
        WHERE outcome != 'pending'
          AND ((expires_at IS NOT NULL AND expires_at <= ?) OR (expires_at IS NULL AND delivered_at IS NOT NULL AND delivered_at <= ?))
          AND NOT EXISTS (
            SELECT 1 FROM event_post_attempts p
            WHERE p.endpoint_id = outbox.endpoint_id
              AND p.event_id = outbox.id
              AND (p.settled_at IS NULL OR p.state NOT IN ('accepted', 'failed'))
          )
      `).run(nowIso, postCutoffIso).changes);

      // Only terminal send states past retention; never prepared/queued/submitting/inflight/needs_review.
      const terminalList = Array.from(TERMINAL_SEND_STATES);
      const sendIntents = Number(db.prepare(`
        DELETE FROM send_intents
        WHERE state IN (${terminalList.map(() => '?').join(', ')})
          AND ((expires_at IS NOT NULL AND expires_at <= ?) OR (expires_at IS NULL AND updated_at <= ?))
      `).run(...terminalList, nowIso, sendCutoffIso).changes);

      // Only settled terminal POST attempts (accepted/failed) past retention.
      const postAttempts = Number(db.prepare(`
        DELETE FROM event_post_attempts
        WHERE state IN ('accepted', 'failed')
          AND settled_at IS NOT NULL
          AND settled_at <= ?
          AND NOT EXISTS (
            SELECT 1 FROM outbox o
            WHERE o.endpoint_id = event_post_attempts.endpoint_id
              AND o.id = event_post_attempts.event_id
              AND o.outcome = 'pending'
          )
      `).run(postCutoffIso).changes);

      db.prepare('DELETE FROM endpoint_log WHERE at < ?').run(postCutoffIso);
      db.prepare("DELETE FROM deliveries WHERE state != 'pending' AND updated_at < ?").run(postCutoffIso);

      db.prepare('DELETE FROM message_stats WHERE bucket_hour < ?')
        .run(new Date(nowMs - this.#messageRetentionDays * DAY_MS).toISOString());

      return { messages, outbox, sendIntents, postAttempts };
    });
  }

  cursor(consumer: string): CursorRow {
    const db = this.#dbOrThrow();
    const name = consumer;
    const row = db.prepare(
      'SELECT consumer, persisted, acked, updated_at FROM cursor WHERE consumer = ?',
    ).get(name);
    if (!row) {
      return { consumer: name, persisted: '0', acked: '0', updated_at: EPOCH_ISO };
    }
    return {
      consumer: row.consumer as string,
      persisted: row.persisted as string,
      acked: row.acked as string,
      updated_at: row.updated_at as string,
    };
  }

  acceptEvent(consumer: string, event: NativeEvent, deliveries: InboundDelivery[]): void {
    const consumerName = consumer;
    const eventCursor = event.cursor;

    const prepared = deliveries.map(item => {
      const endpointId = item.endpointId;
      const eventIndex = item.eventIndex;
      const payload = JSON.stringify(item.event);
      const byteLength = Buffer.byteLength(payload, 'utf8');
      const messageNum = 'message_id' in item.event ? item.event.message_id ?? null : null;
      const wechatMessageNative = item.event.wechat?.message_id;
      return { endpointId, eventIndex, payload, byteLength, messageNum, wechatMessageNative };
    });

    this.transaction(() => {
      const db = this.#dbOrThrow();
      const existingCursor = db.prepare('SELECT persisted FROM cursor WHERE consumer = ?').get(consumerName);
      if (existingCursor && existingCursor.persisted === eventCursor) {
        return;
      }

      const nowIso = this.#nowIso();
      const eventData = event.data && typeof event.data === 'object' && !Array.isArray(event.data)
        ? (event.data as Record<string, unknown>)
        : undefined;
      const eventMessageNative = typeof eventData?.messageId === 'string' && eventData.messageId
        ? eventData.messageId
        : undefined;
      const eventAccountId = typeof eventData?.accountId === 'string' && eventData.accountId
        ? eventData.accountId
        : undefined;

      if (
        event.kind === 'message.committed' &&
        eventData?.direction === 'incoming' &&
        typeof eventData.threadId === 'string' &&
        eventData.threadId.trim()
      ) {
        const inboundAt = toIsoTimestamp(event.createdAt);
        db.prepare(`
          INSERT INTO conversation_settings (native, forward, last_inbound_at)
          VALUES (?, 'default', ?)
          ON CONFLICT(native) DO UPDATE SET last_inbound_at = excluded.last_inbound_at
        `).run(eventData.threadId, inboundAt);
      }

      if (event.kind === 'message.committed' && (eventData?.direction === 'incoming' || eventData?.direction === 'outgoing')) {
        const createdMs = Date.parse(toIsoTimestamp(event.createdAt));
        if (createdMs > Date.parse(nowIso) - this.#messageRetentionDays * DAY_MS) {
          const column = eventData.direction === 'incoming' ? 'inbound' : 'outbound';
          db.prepare(`INSERT INTO message_stats (bucket_hour, ${column}) VALUES (?, 1)
            ON CONFLICT(bucket_hour) DO UPDATE SET ${column} = ${column} + 1`)
            .run(new Date(createdMs - createdMs % HOUR_MS).toISOString());
        }
      }

      const insertOutbox = db.prepare(`
        INSERT INTO outbox (id, endpoint_id, cursor, event_index, message_num, payload, byte_length, created_at, outcome)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')
      `);
      const upsertDelivery = db.prepare(`
        INSERT INTO deliveries (endpoint_id, account_id, message_native, cursor, state, reason, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(endpoint_id, account_id, message_native, cursor) DO UPDATE SET
          state = CASE WHEN deliveries.state = 'dropped' THEN deliveries.state ELSE excluded.state END,
          reason = CASE WHEN deliveries.state = 'dropped' THEN deliveries.reason ELSE excluded.reason END,
          updated_at = excluded.updated_at
      `);
      const selectOldestPending = db.prepare(
        "SELECT id, cursor, byte_length FROM outbox WHERE endpoint_id = ? AND outcome = 'pending' ORDER BY id ASC",
      );
      const deleteOutboxById = db.prepare('DELETE FROM outbox WHERE id = ?');
      const markEvictedDelivery = db.prepare(`
        UPDATE deliveries
        SET state = 'dropped', reason = 'outbox_full', updated_at = ?
        WHERE endpoint_id = ? AND cursor = ? AND state = 'pending'
      `);
      const lookupMessageByNum = db.prepare(
        'SELECT account_id, native FROM message_map WHERE num = ?',
      );

      for (const item of prepared) {
        if (db.prepare('SELECT 1 FROM outbox WHERE endpoint_id=? AND cursor=? AND event_index=?')
          .get(item.endpointId, eventCursor, item.eventIndex)) continue;
        this.#ensureEndpoint(db, item.endpointId, nowIso);
        const mappedMsg = item.messageNum !== null
          ? (lookupMessageByNum.get(item.messageNum) as { account_id: string; native: string } | undefined)
          : undefined;
        const messageNative = item.wechatMessageNative ?? eventMessageNative ?? mappedMsg?.native;
        const accountId = this.#binding?.accountId ?? mappedMsg?.account_id ?? eventAccountId;

        const { limitBytes, onFull } = this.#policyFor(item.endpointId);
        let currentBytes = this.#pendingBytes(item.endpointId);
        let stored = false;
        let skipReason: string | null = null;

        if (onFull === 'pause_endpoint') {
          if (this.#pausedEndpoints.has(item.endpointId)) {
            this.#incrementDropped(item.endpointId);
            skipReason = 'endpoint_paused';
          } else if (currentBytes + item.byteLength > limitBytes) {
            this.#pausedEndpoints.add(item.endpointId);
            this.#incrementDropped(item.endpointId);
            skipReason = 'outbox_full';
          } else {
            insertOutbox.run(
              this.#nextOutboxId(), item.endpointId, eventCursor, item.eventIndex, item.messageNum,
              item.payload, item.byteLength, nowIso,
            );
            stored = true;
          }
        } else if (onFull === 'drop_new') {
          if (currentBytes + item.byteLength > limitBytes) {
            this.#incrementDropped(item.endpointId);
            skipReason = 'outbox_full';
          } else {
            insertOutbox.run(
              this.#nextOutboxId(), item.endpointId, eventCursor, item.eventIndex, item.messageNum,
              item.payload, item.byteLength, nowIso,
            );
            stored = true;
          }
        } else {
          // Default: drop_oldest
          if (item.byteLength > limitBytes) {
            this.#incrementDropped(item.endpointId);
            skipReason = 'outbox_full';
          } else {
            if (currentBytes + item.byteLength > limitBytes) {
              const oldest = selectOldestPending.all(item.endpointId) as { id: number; cursor: string; byte_length: number }[];
              for (const old of oldest) {
                if (currentBytes + item.byteLength <= limitBytes) break;
                deleteOutboxById.run(old.id);
                currentBytes -= old.byte_length;
                this.#incrementDropped(item.endpointId);
                markEvictedDelivery.run(nowIso, item.endpointId, old.cursor);
              }
            }
            insertOutbox.run(
              this.#nextOutboxId(), item.endpointId, eventCursor, item.eventIndex, item.messageNum,
              item.payload, item.byteLength, nowIso,
            );
            stored = true;
          }
        }

        if (messageNative && accountId) {
          upsertDelivery.run(
            item.endpointId,
            accountId,
            messageNative,
            eventCursor,
            stored ? 'pending' : 'dropped',
            stored ? null : skipReason,
            nowIso,
          );
        }
      }

      db.prepare(`
        INSERT INTO cursor (consumer, persisted, acked, updated_at)
        VALUES (?, ?, '0', ?)
        ON CONFLICT(consumer) DO UPDATE SET persisted = excluded.persisted, updated_at = excluded.updated_at
      `).run(consumerName, eventCursor, nowIso);
    });
  }

  recordDelivery(row: DeliveryRow): void {
    const endpointId = row.endpoint_id;
    const accountId = row.account_id;
    const messageNative = row.message_native;
    const cursor = row.cursor;
    const state = row.state;
    const reason = (row.reason ?? null);
    const updatedAt = row.updated_at ? toIsoTimestamp(row.updated_at) : this.#nowIso();

    this.transaction(() => {
      const db = this.#dbOrThrow();
      this.#ensureEndpoint(db, endpointId, updatedAt);
      db.prepare(`
        INSERT INTO deliveries (endpoint_id, account_id, message_native, cursor, state, reason, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(endpoint_id, account_id, message_native, cursor) DO UPDATE SET
          state = excluded.state,
          reason = excluded.reason,
          updated_at = excluded.updated_at
      `).run(endpointId, accountId, messageNative, cursor, state, reason, updatedAt);
    });
  }

  markAcked(consumer: string, cursor: string): void {
    const consumerName = consumer;
    const ackedCursor = cursor;
    this.transaction(() => {
      const db = this.#dbOrThrow();
      const nowIso = this.#nowIso();
      db.prepare(`
        INSERT INTO cursor (consumer, persisted, acked, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(consumer) DO UPDATE SET acked = excluded.acked, updated_at = excluded.updated_at
      `).run(consumerName, ackedCursor, ackedCursor, nowIso);
    });
  }

  pending(endpointId: string, limit: number): OutboxRow[] {
    const db = this.#dbOrThrow();
    const id = endpointId;
    const lim = limit;
    if (lim === 0) return [];
    return db.prepare(`
      SELECT id, endpoint_id, cursor, event_index, message_num, payload, byte_length,
             created_at, expires_at, claimed_at, delivered_at, outcome
      FROM outbox
      WHERE endpoint_id = ? AND outcome = 'pending'
      ORDER BY id ASC
      LIMIT ?
    `).all(id, lim).map(mapOutboxRow);
  }

  settleDelivery(id: number, outcome: string): void {
    const outboxId = id;
    const nextOutcome = outcome;
    this.transaction(() => {
      const db = this.#dbOrThrow();
      const row = db.prepare(
        'SELECT endpoint_id, cursor, outcome FROM outbox WHERE id = ?',
      ).get(outboxId) as { endpoint_id: string; cursor: string; outcome: string } | undefined;
      if (!row) return;

      const nowIso = this.#nowIso();
      const deliveredAt = nextOutcome === 'pending' ? null : nowIso;
      db.prepare(
        'UPDATE outbox SET outcome = ?, delivered_at = ? WHERE id = ?',
      ).run(nextOutcome, deliveredAt, outboxId);

      const remaining = db.prepare(
        "SELECT COUNT(*) AS count FROM outbox WHERE endpoint_id = ? AND cursor = ? AND outcome = 'pending'",
      ).get(row.endpoint_id, row.cursor) as { count: number };
      if (remaining.count === 0) {
        db.prepare(`
          UPDATE deliveries
          SET state = ?, updated_at = ?
          WHERE endpoint_id = ? AND cursor = ? AND state = 'pending'
        `).run(nextOutcome, nowIso, row.endpoint_id, row.cursor);
      }

      if (this.#pausedEndpoints.has(row.endpoint_id)) {
        const { limitBytes } = this.#policyFor(row.endpoint_id);
        if (this.#pendingBytes(row.endpoint_id) < limitBytes) {
          this.#pausedEndpoints.delete(row.endpoint_id);
        }
      }
    });
  }

  beginSend(intent: SendIntentRow): SendIntentRow {
    const endpointId = intent.endpoint_id;
    const callerKey = intent.caller_key;
    const partIndex = intent.part_index;
    const key = `${callerKey}#${partIndex}`;
    const upstreamKey = `${endpointId}:${key}`;
    const payloadHash = intent.payload_hash;
    const payload = intent.payload;
    const action = intent.action;
    const threadId = intent.thread_id;
    const state = intent.state;
    const nativeSendId = (intent.native_send_id ?? null);
    const nativeJobId = (intent.native_job_id ?? null);
    const messageNum = intent.message_num === null || intent.message_num === undefined
      ? null
      : intent.message_num;
    const serverId = (intent.server_id ?? null);
    const errorCode = (intent.error_code ?? null);
    const failureDetail = intent.failure_detail === null || intent.failure_detail === undefined
      ? null
      : intent.failure_detail;
    const nowIso = this.#nowIso();
    const createdAt = intent.created_at ? toIsoTimestamp(intent.created_at) : nowIso;
    const updatedAt = intent.updated_at ? toIsoTimestamp(intent.updated_at) : createdAt;
    const expiresAt = intent.expires_at === null || intent.expires_at === undefined
      ? null
      : toIsoTimestamp(intent.expires_at);

    return this.transaction(() => {
      const db = this.#dbOrThrow();
      const existing = db.prepare(
        'SELECT * FROM send_intents WHERE endpoint_id = ? AND key = ?',
      ).get(endpointId, key);
      if (existing) {
        if (existing.payload_hash !== payloadHash) {
          throw storeError('idempotency_conflict', 'Idempotency key already exists with a different payload');
        }
        return mapSendIntentRow(existing);
      }

      db.prepare(`
        INSERT INTO send_intents (
          endpoint_id, key, caller_key, part_index, upstream_key,
          payload_hash, payload, action, thread_id, state,
          native_send_id, native_job_id, message_num, server_id,
          error_code, failure_detail, created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        endpointId, key, callerKey, partIndex, upstreamKey,
        payloadHash, payload, action, threadId, state,
        nativeSendId, nativeJobId, messageNum, serverId,
        errorCode, failureDetail, createdAt, updatedAt, expiresAt,
      );

      const inserted = db.prepare(
        'SELECT * FROM send_intents WHERE endpoint_id = ? AND key = ?',
      ).get(endpointId, key)!;
      return mapSendIntentRow(inserted);
    });
  }

  send(endpointId: string, callerKey: string): SendIntentRow[] {
    const db = this.#dbOrThrow();
    const ep = endpointId;
    const ck = callerKey;
    return db.prepare(`
      SELECT * FROM send_intents
      WHERE endpoint_id = ? AND caller_key = ?
      ORDER BY part_index ASC
    `).all(ep, ck).map(mapSendIntentRow);
  }

  updateSend(endpointId: string, key: string, patch: Partial<SendIntentRow>): void {
    const ep = endpointId;
    const k = key;
    this.transaction(() => {
      const db = this.#dbOrThrow();
      const existing = db.prepare(
        'SELECT * FROM send_intents WHERE endpoint_id = ? AND key = ?',
      ).get(ep, k);
      if (!existing) return;

      const updates: string[] = [];
      const values: (string | number | null)[] = [];
      let hasExplicitUpdatedAt = false;

      for (const [field, val] of Object.entries(patch)) {
        if (val === undefined) continue;

        const column = MUTABLE_SEND_COLUMNS[field];
        if (!column) continue;

        if (field === 'updated_at') {
          hasExplicitUpdatedAt = true;
          updates.push('updated_at = ?');
          values.push(toIsoTimestamp(val as string));
        } else if (field === 'expires_at') {
          updates.push('expires_at = ?');
          values.push(val === null ? null : toIsoTimestamp(val as string));
        } else {
          updates.push(`${column} = ?`);
          values.push(val);
        }
      }

      if (updates.length === 0) return;
      if (!hasExplicitUpdatedAt) {
        updates.push('updated_at = ?');
        values.push(this.#nowIso());
      }
      db.prepare(
        `UPDATE send_intents SET ${updates.join(', ')} WHERE endpoint_id = ? AND key = ?`,
      ).run(...values, ep, k);
    });
  }

  /**
   * Persists a POST claim as 'unknown' before network IO and returns state='claimed'
   * to the winning caller. Any repeat call (including after crash/restart) returns the
   * stored row ('unknown' | 'accepted' | 'failed') without claiming again.
   * Only 'not_sent' (proved failure before any request bytes) may be reclaimed.
   */
  claimPost(endpointId: string, eventId: number, hash: string): EventPostAttemptRow {
    const ep = endpointId;
    const id = eventId;
    const payloadHash = hash;

    return this.transaction(() => {
      const db = this.#dbOrThrow();
      const existing = db.prepare(`
        SELECT endpoint_id, event_id, payload_hash, state, claimed_at, settled_at
        FROM event_post_attempts
        WHERE endpoint_id = ? AND event_id = ?
      `).get(ep, id);
      if (existing && (existing.state !== 'not_sent' || existing.payload_hash !== payloadHash))
        return mapPostAttemptRow(existing);

      const claimedAt = this.#nowIso();
      this.#ensureEndpoint(db, ep, claimedAt);
      db.prepare(
        'UPDATE outbox SET claimed_at = COALESCE(claimed_at, ?) WHERE id = ? AND endpoint_id = ?',
      ).run(claimedAt, id, ep);
      db.prepare(`
        INSERT INTO event_post_attempts (endpoint_id, event_id, payload_hash, state, claimed_at, settled_at)
        VALUES (?, ?, ?, 'unknown', ?, NULL)
        ON CONFLICT(endpoint_id, event_id) DO UPDATE SET state = 'unknown',
          claimed_at = excluded.claimed_at, settled_at = NULL
      `).run(ep, id, payloadHash, claimedAt);

      return {
        endpoint_id: ep,
        event_id: id,
        payload_hash: payloadHash,
        state: 'claimed',
        claimed_at: claimedAt,
        settled_at: null,
      };
    });
  }

  settlePost(endpointId: string, eventId: number, state: string): void {
    const ep = endpointId;
    const id = eventId;

    this.transaction(() => {
      const db = this.#dbOrThrow();
      const existing = db.prepare(
        'SELECT state FROM event_post_attempts WHERE endpoint_id = ? AND event_id = ?',
      ).get(ep, id);
      if (!existing) return;
      if (existing.state !== 'unknown') return;
      if (state === 'unknown') return;

      const settledAt = this.#nowIso();
      db.prepare(`
        UPDATE event_post_attempts
        SET state = ?, settled_at = ?
        WHERE endpoint_id = ? AND event_id = ?
      `).run(state, settledAt, ep, id);
    });
  }

  appendEndpointLog(row: Omit<EndpointLogRow, 'id'>): void {
    const endpointId = row.endpoint_id;
    const at = toIsoTimestamp(row.at);
    const kind = row.kind;
    const name = row.name;
    const summary = row.summary;
    const result = row.result;
    const detail = row.detail === null || row.detail === undefined ? null : row.detail;
    const ms = row.ms === null || row.ms === undefined ? null : row.ms;
    const cursor = (row.cursor ?? null);
    const sendKey = (row.send_key ?? null);

    this.transaction(() => {
      const db = this.#dbOrThrow();
      this.#ensureEndpoint(db, endpointId, at);
      db.prepare(`
        INSERT INTO endpoint_log (endpoint_id, at, kind, name, summary, result, detail, ms, cursor, send_key)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(endpointId, at, kind, name, summary, result, detail, ms, cursor, sendKey);
    });
  }

  endpointLogs(
    endpointId: string,
    query: StorePageQuery & { kind?: string; result?: string },
  ): StorePage<EndpointLogRow> {
    const db = this.#dbOrThrow();
    const ep = endpointId;
    const offset = query.offset;
    const limit = query.limit;

    const where: string[] = ['endpoint_id = ?'];
    const args: (string | number)[] = [ep];

    if (query.kind !== undefined && query.kind !== '') {
      where.push('kind = ?');
      args.push(query.kind);
    }
    if (query.result !== undefined && query.result !== '') {
      where.push('result = ?');
      args.push(query.result);
    }
    if (query.q !== undefined && query.q.trim() !== '') {
      const needle = `%${escapeLike(query.q.trim())}%`;
      where.push(`(
        LOWER(name) LIKE ? ESCAPE '\\' OR
        LOWER(summary) LIKE ? ESCAPE '\\' OR
        LOWER(COALESCE(detail, '')) LIKE ? ESCAPE '\\' OR
        LOWER(COALESCE(cursor, '')) LIKE ? ESCAPE '\\' OR
        LOWER(COALESCE(send_key, '')) LIKE ? ESCAPE '\\'
      )`);
      args.push(needle, needle, needle, needle, needle);
    }

    const clause = where.join(' AND ');
    const total = (db.prepare(`SELECT COUNT(*) AS count FROM endpoint_log WHERE ${clause}`).get(...args) as { count: number }).count;
    if (limit === 0) return { items: [], total };

    const items = db.prepare(`
      SELECT id, endpoint_id, at, kind, name, summary, result, detail, ms, cursor, send_key
      FROM endpoint_log
      WHERE ${clause}
      ORDER BY id DESC
      LIMIT ? OFFSET ?
    `).all(...args, limit, offset).map(mapEndpointLogRow);

    return { items, total };
  }

  configurePanelMessages(policy: import('../contract/config.ts').GatewayConfig['messageLog']): void {
    this.transaction(() => {
      const db = this.#dbOrThrow();
      if (!policy.persist || !policy.enabled) { db.exec('DELETE FROM panel_messages'); return; }
      for (const row of db.prepare('SELECT account_id,native,projection FROM panel_messages').all()) {
        const message = JSON.parse(row.projection as string) as import('../contract/panel-api.ts').Message;
        if (!policy.recordOutbound && message.direction === 'outgoing') {
          db.prepare('DELETE FROM panel_messages WHERE account_id=? AND native=?').run(row.account_id!,row.native!);
        } else if (!policy.includeBody) {
          const { link, quote, forward, location, [STORED]: _stored, ...metadata } = message as PanelRow;
          db.prepare('UPDATE panel_messages SET projection=? WHERE account_id=? AND native=?')
            .run(JSON.stringify({...metadata,body:''}),row.account_id!,row.native!);
        }
      }
      db.prepare(`DELETE FROM panel_messages WHERE rowid NOT IN
        (SELECT rowid FROM panel_messages ORDER BY at DESC,rowid DESC LIMIT ?)`).run(policy.maxEntries);
    });
  }

  /**
   * Records a panel projection row. `stored` is the upstream message as received (body, media
   * references), kept with the row so a later recall cannot erase the content; it lives and is
   * evicted with the row (messageLog.maxEntries). Omitted → the copy already stored is kept.
   */
  recordPanelMessage(accountId: string, message: import('../contract/panel-api.ts').Message, maxEntries: number, stored?: NativeMessage): void {
    this.transaction(() => {
      const db = this.#dbOrThrow();
      const kept = stored ?? this.#panelRow(accountId, message.id)?.[STORED];
      const row: PanelRow = { ...message, ...(kept ? { [STORED]: kept } : {}) };
      db.prepare(`INSERT INTO panel_messages(account_id,native,at,projection) VALUES (?,?,?,?)
        ON CONFLICT(account_id,native) DO UPDATE SET at=excluded.at,projection=excluded.projection`)
        .run(accountId, message.id, message.at, JSON.stringify(row));
      db.prepare(`DELETE FROM panel_messages WHERE rowid NOT IN
        (SELECT rowid FROM panel_messages ORDER BY at DESC,rowid DESC LIMIT ?)`).run(maxEntries);
    });
  }

  panelMessages(accountId: string): import('../contract/panel-api.ts').Message[] {
    return this.#dbOrThrow().prepare('SELECT projection FROM panel_messages WHERE account_id=? ORDER BY at DESC,rowid DESC')
      .all(accountId).map(row => withoutStored(JSON.parse(row.projection as string) as PanelRow));
  }

  panelMessage(accountId: string, native: string): import('../contract/panel-api.ts').Message | undefined {
    const row = this.#panelRow(accountId, native);
    return row ? withoutStored(row) : undefined;
  }

  /** The upstream message stored with a panel row at receive time (see recordPanelMessage). */
  panelStoredMessage(accountId: string, native: string): NativeMessage | undefined {
    return this.#panelRow(accountId, native)?.[STORED];
  }

  #panelRow(accountId: string, native: string): PanelRow | undefined {
    const row = this.#dbOrThrow().prepare('SELECT projection FROM panel_messages WHERE account_id=? AND native=?').get(accountId,native);
    return row ? JSON.parse(row.projection as string) as PanelRow : undefined;
  }

  panelMessageEvent(accountId: string, native: string, endpointId?: string): import('../contract/onebot.ts').OneBotEvent | null {
    const row = this.#dbOrThrow().prepare(`SELECT o.payload FROM outbox o JOIN message_map m ON m.num=o.message_num
      WHERE m.account_id=? AND m.native=? AND (? IS NULL OR o.endpoint_id=?) ORDER BY o.id LIMIT 1`)
      .get(accountId,native,endpointId ?? null,endpointId ?? null);
    return row ? JSON.parse(row.payload as string) as import('../contract/onebot.ts').OneBotEvent : null;
  }

  sendIntents(
    query: StorePageQuery & { endpointId?: string; state?: string },
  ): StorePage<SendIntentRow> {
    const db = this.#dbOrThrow();
    const offset = query.offset;
    const limit = query.limit;

    const where: string[] = [];
    const args: (string | number)[] = [];

    if (query.endpointId !== undefined && query.endpointId !== '') {
      where.push('endpoint_id = ?');
      args.push(query.endpointId);
    }
    if (query.state !== undefined && query.state !== '') {
      where.push('state = ?');
      args.push(query.state);
    }
    if (query.q !== undefined && query.q.trim() !== '') {
      const needle = `%${escapeLike(query.q.trim())}%`;
      where.push(`(
        LOWER(key) LIKE ? ESCAPE '\\' OR
        LOWER(caller_key) LIKE ? ESCAPE '\\' OR
        LOWER(upstream_key) LIKE ? ESCAPE '\\' OR
        LOWER(action) LIKE ? ESCAPE '\\' OR
        LOWER(thread_id) LIKE ? ESCAPE '\\' OR
        LOWER(COALESCE(native_send_id, '')) LIKE ? ESCAPE '\\' OR
        LOWER(COALESCE(native_job_id, '')) LIKE ? ESCAPE '\\' OR
        LOWER(COALESCE(server_id, '')) LIKE ? ESCAPE '\\' OR
        LOWER(COALESCE(error_code, '')) LIKE ? ESCAPE '\\' OR
        LOWER(COALESCE(failure_detail, '')) LIKE ? ESCAPE '\\'
      )`);
      args.push(needle, needle, needle, needle, needle, needle, needle, needle, needle, needle);
    }

    if (query.state === 'needs_review') where.push("NOT EXISTS (SELECT 1 FROM send_reviews r WHERE r.endpoint_id=send_intents.endpoint_id AND r.caller_key=send_intents.caller_key)");
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = (db.prepare(`SELECT COUNT(*) AS count FROM send_intents ${clause}`).get(...args) as { count: number }).count;
    if (limit === 0) return { items: [], total };

    const items = db.prepare(`
      SELECT * FROM send_intents
      ${clause}
      ORDER BY created_at DESC, endpoint_id ASC, caller_key ASC, part_index ASC
      LIMIT ? OFFSET ?
    `).all(...args, limit, offset).map(mapSendIntentRow).map(row => {
      const review = this.sendReview(row.endpoint_id,row.caller_key);
      return review ? {...row,failure_detail:`Manual review: ${review.resolution}${row.failure_detail ? '; ' + row.failure_detail : ''}`} : row;
    });

    return { items, total };
  }

  /** Read model: which endpoint ('panel' = debug page) sent each OneBot message number. */
  sendEndpoints(messageNums: number[]): Map<number, string> {
    const result = new Map<number, string>();
    if (!messageNums.length) return result;
    const db = this.#dbOrThrow();
    for (let i = 0; i < messageNums.length; i += 500) {
      const chunk = messageNums.slice(i, i + 500);
      for (const row of db.prepare(`SELECT message_num, endpoint_id FROM send_intents WHERE message_num IN (${chunk.map(() => '?').join(',')})`).all(...chunk))
        result.set(row.message_num as number, row.endpoint_id as string);
    }
    return result;
  }

  /** Read model: messages whose delivery to this endpoint came from the event at `cursor`. */
  deliveryMessages(endpointId: string, cursor: string): { account_id: string; message_native: string }[] {
    return this.#dbOrThrow().prepare('SELECT DISTINCT account_id, message_native FROM deliveries WHERE endpoint_id = ? AND cursor = ?')
      .all(endpointId, cursor).map(row => ({ account_id: row.account_id as string, message_native: row.message_native as string }));
  }

  recordFilteredDelivery(endpointId: string, accountId: string, messageNative: string, cursor: string): void {
    this.#dbOrThrow().prepare(`
      INSERT INTO deliveries (endpoint_id, account_id, message_native, cursor, state, reason, updated_at)
      VALUES (?, ?, ?, ?, 'filtered', 'policy_filtered', ?)
      ON CONFLICT(endpoint_id, account_id, message_native, cursor) DO NOTHING
    `).run(endpointId, accountId, messageNative, cursor, this.#nowIso());
  }

  deliveries(accountId: string, messageNative: string): DeliveryRow[] {
    const db = this.#dbOrThrow();
    const acc = accountId;
    const msg = messageNative;
    return db.prepare(`
      SELECT endpoint_id, account_id, message_native, cursor, state, reason, updated_at
      FROM deliveries
      WHERE account_id = ? AND message_native = ?
      ORDER BY endpoint_id ASC, cursor ASC
    `).all(acc, msg).map(mapDeliveryRow);
  }

  conversations(): { native: string; forward: 'default' | 'on' | 'off'; last_inbound_at: string | null }[] {
    const db = this.#dbOrThrow();
    return db.prepare(`
      SELECT native, forward, last_inbound_at
      FROM conversation_settings
      ORDER BY native ASC
    `).all().map(row => ({
      native: row.native as string,
      forward: row.forward as 'default' | 'on' | 'off',
      last_inbound_at: (row.last_inbound_at as string | null) ?? null,
    }));
  }

  setConversation(native: string, forward: 'default' | 'on' | 'off'): void {
    const nat = native;
    this.transaction(() => {
      const db = this.#dbOrThrow();
      db.prepare(`
        INSERT INTO conversation_settings (native, forward, last_inbound_at)
        VALUES (?, ?, NULL)
        ON CONFLICT(native) DO UPDATE SET forward = excluded.forward
      `).run(nat, forward);
    });
  }

  reviewSend(endpointId: string, callerKey: string, resolution: 'sent' | 'not_sent'): void {
    const ep = endpointId;
    const ck = callerKey;
    this.transaction(() => {
      const db = this.#dbOrThrow();
      const exists = db.prepare(
        'SELECT 1 FROM send_intents WHERE endpoint_id = ? AND caller_key = ? LIMIT 1',
      ).get(ep, ck);
      if (!exists) return;
      const reviewedAt = this.#nowIso();
      db.prepare(`
        INSERT INTO send_reviews (endpoint_id, caller_key, resolution, reviewed_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(endpoint_id, caller_key) DO UPDATE SET
          resolution = excluded.resolution,
          reviewed_at = excluded.reviewed_at
      `).run(ep, ck, resolution, reviewedAt);
    });
  }

  sendReview(endpointId: string, callerKey: string): SendReviewRow | undefined {
    const db = this.#dbOrThrow();
    const ep = endpointId;
    const ck = callerKey;
    const row = db.prepare(
      'SELECT endpoint_id, caller_key, resolution, reviewed_at FROM send_reviews WHERE endpoint_id = ? AND caller_key = ?',
    ).get(ep, ck);
    if (!row) return undefined;
    return {
      endpoint_id: row.endpoint_id as string,
      caller_key: row.caller_key as string,
      resolution: row.resolution as 'sent' | 'not_sent',
      reviewed_at: row.reviewed_at as string,
    };
  }

  sendReviews(query?: StorePageQuery): StorePage<SendReviewRow> {
    const db = this.#dbOrThrow();
    const offset = query?.offset === undefined ? 0 : query.offset;
    const limit = query?.limit === undefined ? 100 : query.limit;
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (query?.q !== undefined && query.q.trim() !== '') {
      const needle = `%${escapeLike(query.q.trim())}%`;
      where.push("(LOWER(endpoint_id) LIKE ? ESCAPE '\\' OR LOWER(caller_key) LIKE ? ESCAPE '\\')");
      args.push(needle, needle);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = (db.prepare(`SELECT COUNT(*) AS count FROM send_reviews ${clause}`).get(...args) as { count: number }).count;
    if (limit === 0) return { items: [], total };
    const items = db.prepare(`
      SELECT endpoint_id, caller_key, resolution, reviewed_at
      FROM send_reviews
      ${clause}
      ORDER BY reviewed_at DESC, endpoint_id ASC, caller_key ASC
      LIMIT ? OFFSET ?
    `).all(...args, limit, offset).map(row => ({
      endpoint_id: row.endpoint_id as string,
      caller_key: row.caller_key as string,
      resolution: row.resolution as 'sent' | 'not_sent',
      reviewed_at: row.reviewed_at as string,
    }));
    return { items, total };
  }

  close(): void {
    if (!this.#db) return;
    this.#db.close();
    this.#db = undefined;
    this.#releaseLock();
  }
}
