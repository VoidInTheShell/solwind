-- Contract v1, not run by the prototype. solwind starts from a fresh database (no prototype migration).
-- The process holds the existing exclusive ownership lock; all timestamps are RFC3339 TEXT.
PRAGMA foreign_keys = ON;
BEGIN IMMEDIATE;
CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
-- Required metadata: schema_version, binding (serverId/accountId/ownUsername), hash_salt.
-- hash_salt defaults to the empty string (signed off 2026-11-30): numbers are not secret and are
-- meant to be recomputable from native IDs. No import/export: move machines by copying the data dir.
CREATE TABLE cursor (
  consumer TEXT PRIMARY KEY,
  persisted TEXT NOT NULL,
  acked TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
-- Users (including self) and groups share a numeric space. Messages have their own space.
CREATE TABLE id_map (
  kind TEXT NOT NULL CHECK (kind IN ('user', 'group')),
  native TEXT NOT NULL,
  num INTEGER NOT NULL UNIQUE,
  first_seen TEXT NOT NULL,
  PRIMARY KEY (kind, native)
) STRICT;
CREATE TABLE message_map (
  account_id TEXT NOT NULL,
  native TEXT NOT NULL,
  num INTEGER NOT NULL UNIQUE,
  server_id TEXT,
  thread_id TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (account_id, native)
) STRICT;
CREATE INDEX message_map_server ON message_map(account_id, thread_id, server_id);
CREATE INDEX message_map_retention ON message_map(expires_at);
CREATE TABLE endpoint_registry (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT
) STRICT;
-- One logical upstream event fans out to one row per eligible endpoint. Format and
-- filtering are resolved before storing payload. The upstream cursor itself is opaque TEXT.
CREATE TABLE outbox (
  id INTEGER PRIMARY KEY,
  endpoint_id TEXT NOT NULL REFERENCES endpoint_registry(id),
  cursor TEXT NOT NULL,
  event_index INTEGER NOT NULL DEFAULT 0,
  message_num INTEGER,
  payload TEXT NOT NULL,
  byte_length INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  claimed_at TEXT,
  delivered_at TEXT,
  outcome TEXT NOT NULL DEFAULT 'pending',
  UNIQUE (endpoint_id, cursor, event_index)
) STRICT;
CREATE INDEX outbox_pending ON outbox(endpoint_id, outcome, id);
-- key = caller key + '#' + zero-based part_index; caller identity is endpoint_id
-- (or reserved panel identity). upstream_key = endpoint_id + ':' + key, so two endpoints
-- using the same caller key never collide upstream. Persisted before network effects.
CREATE TABLE send_intents (
  endpoint_id TEXT NOT NULL,
  key TEXT NOT NULL,
  caller_key TEXT NOT NULL,
  part_index INTEGER NOT NULL,
  upstream_key TEXT NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL,
  payload TEXT NOT NULL,
  action TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  state TEXT NOT NULL,
  native_send_id TEXT,
  native_job_id TEXT,
  message_num INTEGER,
  server_id TEXT,
  error_code TEXT,
  failure_detail TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT,
  PRIMARY KEY (endpoint_id, key),
  UNIQUE (endpoint_id, caller_key, part_index)
) STRICT;
CREATE INDEX send_intents_review ON send_intents(state, created_at);
CREATE TABLE event_post_attempts (
  endpoint_id TEXT NOT NULL REFERENCES endpoint_registry(id),
  event_id INTEGER NOT NULL,
  payload_hash TEXT NOT NULL,
  state TEXT NOT NULL,
  claimed_at TEXT,
  settled_at TEXT,
  PRIMARY KEY (endpoint_id, event_id)
) STRICT;
-- Diagnostic ledgers are observations, never a second authoritative contact/message store.
CREATE TABLE endpoint_log (
  id INTEGER PRIMARY KEY,
  endpoint_id TEXT NOT NULL REFERENCES endpoint_registry(id),
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  summary TEXT NOT NULL,
  result TEXT NOT NULL,
  detail TEXT,
  ms INTEGER,
  cursor TEXT,
  send_key TEXT
) STRICT;
CREATE INDEX endpoint_log_page ON endpoint_log(endpoint_id, id);
CREATE TABLE deliveries (
  endpoint_id TEXT NOT NULL REFERENCES endpoint_registry(id),
  account_id TEXT NOT NULL,
  message_native TEXT NOT NULL,
  cursor TEXT NOT NULL,
  state TEXT NOT NULL,
  reason TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (endpoint_id, account_id, message_native, cursor)
) STRICT;
CREATE TABLE conversation_settings (
  native TEXT PRIMARY KEY,
  forward TEXT NOT NULL DEFAULT 'default',
  last_inbound_at TEXT
) STRICT;
-- Optional bounded panel message projection, controlled by messageLog.persist/includeBody.
-- It may be evicted without changing IDs or the upstream source of truth.
CREATE TABLE panel_messages (
  account_id TEXT NOT NULL,
  native TEXT NOT NULL,
  at TEXT NOT NULL,
  projection TEXT NOT NULL,
  PRIMARY KEY (account_id, native)
) STRICT;
CREATE TABLE send_reviews (
  endpoint_id TEXT NOT NULL,
  caller_key TEXT NOT NULL,
  resolution TEXT NOT NULL,
  reviewed_at TEXT NOT NULL,
  PRIMARY KEY (endpoint_id, caller_key)
) STRICT;
-- Durable hourly message counters for the overview trend (bucket_hour = RFC3339 hour start, UTC).
-- Incremented inside the intake transaction for message.committed by direction; rows older than
-- idMapping.messageRetentionDays are purged. Store metadata key login_since holds this login's start.
CREATE TABLE message_stats (
  bucket_hour TEXT PRIMARY KEY,
  inbound INTEGER NOT NULL DEFAULT 0,
  outbound INTEGER NOT NULL DEFAULT 0
) STRICT;
-- Configuration and password-file handling keep the prototype's private atomic files;
-- sessions remain in memory, preferences and debug history remain in the browser.
COMMIT;
