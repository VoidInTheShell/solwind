import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

export class ManagerError extends Error {
  constructor(code, status = 400, fields) {
    super('Management operation failed');
    this.code = code; this.status = status; this.fields = fields;
  }
}
export const fail = (code, status = 400, fields) => { throw new ManagerError(code, status, fields); };
export const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
export function shape(value, keys) {
  if (!plain(value) || Object.keys(value).some(key => !keys.includes(key))) fail('invalid_request');
  return value;
}
export function safeText(value, max = 256, empty = false) {
  if (typeof value !== 'string' || !value.isWellFormed() || (!empty && !value) ||
    Buffer.byteLength(value) > max || /[\x00-\x1f\x7f-\x9f]/.test(value)) fail('invalid_request');
  return value;
}
export function safeInteger(value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail('invalid_request');
  return value;
}
export function privateDir(input) {
  const path = resolve(input);
  let current = parse(path).root;
  for (const part of path.slice(current.length).split('/').filter(Boolean)) {
    current = join(current, part);
    try { mkdirSync(current, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const stat = lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail('unsafe_storage', 503);
  }
  const stat = lstatSync(path);
  if ((stat.mode & 0o777) !== 0o700 || (process.getuid && stat.uid !== process.getuid())) fail('unsafe_storage', 503);
  return path;
}
function ownedFile(stat) {
  return stat.isFile() && stat.nlink === 1 && (stat.mode & 0o777) === 0o600 &&
    (!process.getuid || stat.uid === process.getuid());
}
export function readPrivate(path, limit = 1048576) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!ownedFile(stat) || stat.size > limit) fail('unsafe_storage', 503);
    const bytes = readFileSync(fd);
    if (bytes.length > limit) fail('unsafe_storage', 503);
    return bytes;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error instanceof ManagerError) throw error;
    fail('storage_unavailable', 503);
  } finally { if (fd !== undefined) closeSync(fd); }
}
export function atomicPrivate(path, value) {
  const bytes = Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
  if (bytes.length > 1048576) fail('storage_limit', 503);
  const existing = readPrivate(path);
  if (existing === null) {
    try { if (lstatSync(path)) fail('unsafe_storage', 503); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const temporary = join(dirname(path), `.pending-${randomUUID()}`);
  let fd;
  try {
    fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    writeFileSync(fd, bytes); fsyncSync(fd); closeSync(fd); fd = undefined;
    renameSync(temporary, path);
    const directory = openSync(dirname(path), constants.O_RDONLY);
    try { fsyncSync(directory); } finally { closeSync(directory); }
  } finally {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
function processStart(pid) {
  try { return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').slice(1).join(') ').split(' ')[19]; }
  catch { return null; }
}
export class ManagerStorage {
  constructor(dataRoot) {
    this.root = privateDir(dataRoot);
    this.directory = privateDir(join(this.root, 'manager'));
    this.lockPath = join(this.directory, 'owner.lock');
    this.owner = { pid: process.pid, start: processStart(process.pid), nonce: randomUUID() };
    let fd;
    try {
      fd = openSync(this.lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') fail('storage_unavailable', 503);
      // Serialize stale-lock recovery. An abandoned recovery guard fails closed
      // for manual inspection rather than permitting two contenders to unlink
      // a newly acquired owner lock based on the same stale observation.
      const recoveryPath = join(this.directory, 'owner-recovery.lock');
      let recovery;
      try { recovery = openSync(recoveryPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
      catch { fail('manager_locked', 503); }
      try {
        let old;
        try { old = JSON.parse(readPrivate(this.lockPath, 4096)); } catch { fail('manager_locked', 503); }
        if (!Number.isSafeInteger(old?.pid) || old.pid < 1) fail('manager_locked', 503);
        let exited = false;
        try { process.kill(old.pid, 0); }
        catch (cause) { exited = cause.code === 'ESRCH'; }
        const currentStart = processStart(old.pid);
        if (!exited && !(old.start && currentStart && old.start !== currentStart)) fail('manager_locked', 503);
        unlinkSync(this.lockPath);
        try { fd = openSync(this.lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
        catch { fail('manager_locked', 503); }
      } finally { closeSync(recovery); unlinkSync(recoveryPath); }
    }
    try { writeFileSync(fd, JSON.stringify(this.owner)); fsyncSync(fd); }
    finally { closeSync(fd); }
  }
  read(name, fallback) {
    const bytes = readPrivate(join(this.directory, name));
    if (!bytes) return structuredClone(fallback);
    try { return JSON.parse(bytes.toString('utf8')); } catch { fail('corrupt_storage', 503); }
  }
  write(name, value) { atomicPrivate(join(this.directory, name), value); }
  close() {
    if (this.closed) return;
    this.closed = true;
    const bytes = readPrivate(this.lockPath, 4096);
    if (bytes && JSON.parse(bytes).nonce === this.owner.nonce) unlinkSync(this.lockPath);
  }
}
