import type { ManagerStorage } from '../runtime/private-files.ts';
import type { ManagerNative, ManagerNativeError, safeAccount, safeOperation } from '../native/manager-client.ts';
import type { validateSettings } from '../config/legacy.ts';
type Settings = ReturnType<typeof validateSettings>;
type ClientFactory = (settings: Settings) => ManagerNative;
type Account = ReturnType<typeof safeAccount>;
type Operation = ReturnType<typeof safeOperation>;
type Receipt = { requestId: string; accountId: string; authority: string; serverId: string; body: ReturnType<ManagerLogin['normalize']>; unknownAcceptance: boolean; attempt: Operation | null; failureCode?: string };
type ManagedAccount = { id: string; authority: string; serverId: string; submitted: boolean; observed?: boolean; unknownAcceptance: boolean; ownUsername?: string | null; code: string | null };
type LoginRecord = { version: number; active: string | null; receipts: Receipt[]; creations: { alias: string; id: string; authority: string }[]; refresh: { requestId: string; attemptId: string; generation: number; cancelSubmitted: boolean } | null; managedRefresh?: { sourceRequestId: string; requestId: string; attemptId: string | null; generation: number }; managedAccount?: ManagedAccount };
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { fail, safeInteger, safeText, shape } from '../runtime/private-files.ts';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'expired', 'rejected', 'needs_login']);
const ACTIVE = new Set(['starting', 'resuming', 'awaiting_scan', 'awaiting_approval', 'authenticating']);
const fingerprint = (settings: Settings) => createHash('sha256').update(JSON.stringify([
  settings.native.url, settings.native.token, settings.native.accountId,
])).digest('hex');
function requestId(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{15,127}$/.test(value)) fail('invalid_request', 400, ['requestId']);
  return value;
}
export class ManagerLogin {
  storage: ManagerStorage; settings: () => Settings; client: ClientFactory; now: () => number; managed: boolean; record: LoginRecord;
  constructor(storage: ManagerStorage, { settings, client, now = Date.now, managed: managedMode = false }: { settings: () => Settings; client: ClientFactory; now?: () => number; managed?: boolean }) {
    this.storage = storage; this.settings = settings; this.client = client; this.now = now; this.managed = managedMode;
    this.record = storage.read('login.json', { version: 1, active: null, receipts: [], creations: [], refresh: null });
    if (this.record.version !== 1 || !Array.isArray(this.record.receipts) || this.record.receipts.length > 128 ||
      !Array.isArray(this.record.creations) || this.record.creations.length > 128) fail('corrupt_storage', 503);
    const replacement = this.record.managedRefresh;
    if (replacement && (typeof replacement.sourceRequestId !== 'string' || typeof replacement.requestId !== 'string' ||
      !(replacement.attemptId === null || typeof replacement.attemptId === 'string') ||
      !Number.isSafeInteger(replacement.generation) || replacement.generation < 1 || replacement.generation > 4)) fail('corrupt_storage', 503);
    const managed = this.record.managedAccount;
    if (managed && (managed.id !== 'default' || typeof managed.authority !== 'string' || typeof managed.serverId !== 'string' ||
      typeof managed.submitted !== 'boolean' || typeof managed.unknownAcceptance !== 'boolean' ||
      (managed.observed !== undefined && typeof managed.observed !== 'boolean') ||
      !(managed.ownUsername === undefined || managed.ownUsername === null || (typeof managed.ownUsername === 'string' && managed.ownUsername.length <= 512)) ||
      !(managed.code === null || (typeof managed.code === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(managed.code))))) fail('corrupt_storage', 503);
    for (const receipt of this.record.receipts) {
      if (!receipt || typeof receipt.requestId !== 'string' || typeof receipt.authority !== 'string' || typeof receipt.serverId !== 'string' ||
        typeof receipt.accountId !== 'string' || typeof receipt.unknownAcceptance !== 'boolean') fail('corrupt_storage', 503);
    }
  }
  save() { this.storage.write('login.json', this.record); }
  active() { return this.record.receipts.find(receipt => receipt.requestId === this.record.active) ?? null; }
  blocking() {
    const receipt = this.active();
    return !!(receipt && (receipt.unknownAcceptance || (receipt.attempt && !TERMINAL.has(receipt.attempt.state)) ||
      (!receipt.attempt && !receipt.failureCode && this.record.refresh?.requestId === receipt.requestId)));
  }
  configured() {
    const settings = this.settings();
    if (!settings.native.token || !settings.native.accountId) fail('native_unconfigured', 503);
    return settings;
  }
  async context(receipt?: { authority: string; serverId: string } | null) {
    const settings = this.configured(), authority = fingerprint(settings), client = this.client(settings);
    if (receipt && receipt.authority !== authority) fail('login_authority_changed', 409);
    const status = await client.status();
    if (receipt && receipt.serverId !== status.serverId) fail('backend_identity_mismatch', 409);
    return { settings, client, status, authority };
  }
  normalize(input: unknown, defaults: Settings["native"]["login"]) {
    const body = shape(input, ['requestId', 'strategy', 'timeoutSeconds', 'computerName', 'qrRefreshMode', 'maxRefreshes']);
    requestId(body.requestId);
    if (!['auto', 'saved-device', 'qr'].includes(body.strategy as string)) fail('invalid_request', 400, ['strategy']);
    const timeoutSeconds = safeInteger(body.timeoutSeconds ?? defaults.timeoutSeconds, 30, 900);
    const computerName = safeText(body.computerName ?? defaults.computerName, 100);
    const mode = body.qrRefreshMode ?? defaults.qrRefreshMode;
    if (!['auto', 'manual'].includes(mode as string)) fail('invalid_request', 400, ['qrRefreshMode']);
    return { strategy: body.strategy, qrRefresh: { mode, maxRefreshes: safeInteger(body.maxRefreshes ?? defaults.maxRefreshes, 0, 3) },
      allowQr: body.strategy !== 'saved-device', forceQr: false, timeoutSeconds, computerName };
  }
  snapshot(receipt: Receipt | null, account: Account | null = null) {
    const attempt = receipt?.attempt ? structuredClone(receipt.attempt) : null;
    if (attempt && attempt.expiresAt !== null && attempt.expiresAt <= Math.floor(this.now() / 1000)) attempt.qrAvailable = false;
    return { serverTime: new Date(this.now()).toISOString(),
      intent: receipt ? { requestId: receipt.requestId, accountId: receipt.accountId, unknownAcceptance: receipt.unknownAcceptance } : null,
      attempt, account,
      confirmedOnline: !!(attempt?.state === 'succeeded' && account?.authenticated === true && account.connection === 'online' && account.ownUsername),
      canRefresh: !!(attempt && !receipt!.unknownAcceptance && !account?.authenticated &&
        (attempt.state === 'awaiting_scan' || TERMINAL.has(attempt.state))),
      canCancel: !!(attempt && ACTIVE.has(attempt.state)) };
  }
  async get() {
    const receipt = this.active();
    if (!receipt) {
      const settings = this.settings();
      if (!settings.native.token || !settings.native.accountId) return this.snapshot(null);
      const { client } = await this.context();
      return this.snapshot(null, await client.account(settings.native.accountId));
    }
    const { client } = await this.context(receipt);
    if (receipt.attempt) {
      const next = await client.operation(receipt.accountId, receipt.attempt.id);
      // A terminal cancellation cannot be resurrected by late or inconsistent updates.
      if (!(receipt.attempt.state === 'cancelled' && next.state !== 'cancelled')) receipt.attempt = next;
      this.save();
    }
    const account = await client.account(receipt.accountId);
    return this.snapshot(receipt, account);
  }
  async submit(receipt: Receipt, client: ManagerNative) {
    receipt.unknownAcceptance = true; this.save();
    try {
      receipt.attempt = await client.login(receipt.accountId, receipt.body, receipt.requestId);
      receipt.unknownAcceptance = false; delete receipt.failureCode; this.save();
    } catch (error) {
      // A well-formed native rejection proves nonacceptance. Timeout, redirects,
      // bad success DTOs and disconnected responses do not.
      if ((error as ManagerNativeError).nativeStatus >= 400 && (error as ManagerNativeError).nativeStatus < 500) receipt.unknownAcceptance = false;
      receipt.failureCode = (error as ManagerNativeError).code; this.save();
      throw error;
    }
    return this.snapshot(receipt, await client.account(receipt.accountId));
  }
  async start(body: Record<string, unknown>) {
    const settings = this.configured(), normalized = this.normalize(body, settings.native.login);
    const existing = this.record.receipts.find(receipt => receipt.requestId === body.requestId);
    if (this.active()?.requestId !== body.requestId && this.blocking()) fail('operation_in_progress', 409);
    const context = await this.context(existing);
    if (existing) {
      if (!isDeepStrictEqual(existing.body, normalized)) fail('idempotency_conflict', 409);
      this.record.active = existing.requestId; this.save();
      if (existing.attempt || this.managed) return this.get();
      return this.submit(existing, context.client);
    }
    if (this.blocking()) fail('operation_in_progress', 409);
    if (this.record.receipts.length >= 128) fail('receipt_limit', 409);
    const receipt: Receipt = { requestId: body.requestId as string, accountId: settings.native.accountId, authority: context.authority,
      serverId: context.status.serverId, body: normalized, unknownAcceptance: false, attempt: null };
    this.record.receipts.push(receipt); this.record.active = receipt.requestId; this.save();
    return this.submit(receipt, context.client);
  }
  async cancel(body: Record<string, unknown>) {
    shape(body, ['attemptId']); safeText(body.attemptId);
    const receipt = this.active();
    if (!receipt?.attempt || receipt.attempt.id !== body.attemptId) fail('attempt_conflict', 409);
    const { client } = await this.context(receipt);
    receipt.attempt = await client.cancel(receipt.accountId, body.attemptId as string); this.save();
    return this.snapshot(receipt, await client.account(receipt.accountId));
  }
  async qr(attemptId: string, generation: number) {
    safeText(attemptId); safeInteger(generation, 1, 4);
    const receipt = this.active();
    if (!receipt?.attempt || receipt.attempt.id !== attemptId) fail('attempt_conflict', 409);
    const { client } = await this.context(receipt);
    receipt.attempt = await client.operation(receipt.accountId, attemptId); this.save();
    const permitted = () => {
      const op = receipt.attempt!;
      return ['awaiting_scan', 'awaiting_approval'].includes(op.state) && op.qrAvailable &&
        op.qrGeneration === generation && op.expiresAt! > Math.floor(this.now() / 1000);
    };
    if (!permitted()) fail('login_challenge_superseded', 409);
    let bytes;
    try { bytes = await client.qr(receipt.accountId, attemptId, generation); }
    catch (error) {
      if ((error as ManagerNativeError).nativeStatus === 404 || (error as ManagerNativeError).nativeStatus === 409) {
        receipt.attempt = await client.operation(receipt.accountId, attemptId); this.save();
      }
      throw error;
    }
    receipt.attempt = await client.operation(receipt.accountId, attemptId); this.save();
    if (!permitted()) fail('login_challenge_superseded', 409);
    return bytes;
  }
  async refresh(body: { requestId: string; attemptId: string; generation: number }) {
    shape(body, ['requestId', 'attemptId', 'generation']); requestId(body.requestId); safeText(body.attemptId); safeInteger(body.generation, 1, 4);
    const existingReplacement = this.record.receipts.find(receipt => receipt.requestId === body.requestId);
    if (existingReplacement) {
      if (this.record.refresh?.requestId !== body.requestId || this.record.refresh.attemptId !== body.attemptId || this.record.refresh.generation !== body.generation) fail('idempotency_conflict', 409);
      return this.start({ requestId: body.requestId, strategy: 'qr', timeoutSeconds: existingReplacement.body.timeoutSeconds,
        computerName: existingReplacement.body.computerName, qrRefreshMode: existingReplacement.body.qrRefresh.mode,
        maxRefreshes: existingReplacement.body.qrRefresh.maxRefreshes });
    }
    const receipt = this.active();
    if (!receipt?.attempt || receipt.attempt.id !== body.attemptId) fail('attempt_conflict', 409);
    const { client } = await this.context(receipt);
    receipt.attempt = await client.operation(receipt.accountId, receipt.attempt.id); this.save();
    if (receipt.attempt.qrGeneration !== body.generation && !TERMINAL.has(receipt.attempt.state)) fail('login_challenge_superseded', 409);
    if (receipt.attempt.state !== 'awaiting_scan' && !TERMINAL.has(receipt.attempt.state)) fail('refresh_not_permitted', 409);
    if (this.record.refresh && this.record.refresh.attemptId === body.attemptId && this.record.refresh.requestId !== body.requestId) fail('replacement_pending', 409);
    this.record.refresh ??= { ...body, cancelSubmitted: false };
    if (this.record.refresh.attemptId !== body.attemptId) this.record.refresh = { ...body, cancelSubmitted: false };
    this.save();
    if (!TERMINAL.has(receipt.attempt.state)) {
      if (this.record.refresh.cancelSubmitted) fail('cancellation_uncertain', 409);
      this.record.refresh.cancelSubmitted = true; this.save();
      receipt.attempt = await client.cancel(receipt.accountId, body.attemptId as string); this.save();
      if (!TERMINAL.has(receipt.attempt.state)) fail('operation_in_progress', 409);
    }
    const account = await client.account(receipt.accountId);
    if (account.authenticated) fail('account_already_authenticated', 409);
    return this.start({ requestId: body.requestId, strategy: 'qr' });
  }
  async managedAccount(create = false) {
    const receipt = this.record.managedAccount;
    const { settings, client, status, authority } = await this.context(receipt ?? this.active());
    if (settings.native.accountId !== 'default') fail('managed_client_only', 409);
    let account;
    try { account = await client.account('default'); }
    catch (error) {
      if ((error as ManagerNativeError).nativeStatus !== 404 || (error as ManagerNativeError).code !== 'account_not_found') throw error;
      if (!create || receipt?.submitted || receipt?.observed) return null;
    }
    if (account) {
      if (receipt?.ownUsername && account.ownUsername && receipt.ownUsername !== account.ownUsername) fail('account_identity_mismatch', 409);
      if (receipt && (receipt.unknownAcceptance || !receipt.observed || (!receipt.ownUsername && account.ownUsername))) {
        receipt.unknownAcceptance = false; receipt.observed = true; receipt.code = null;
        receipt.ownUsername ??= account.ownUsername; this.save();
      }
      if (!receipt) {
        this.record.managedAccount = { id: 'default', authority, serverId: status.serverId, submitted: false, observed: true, unknownAcceptance: false, ownUsername: account.ownUsername, code: null };
        this.save();
      }
      return account;
    }
    const pending: ManagedAccount = { id: 'default', authority, serverId: status.serverId, submitted: true, unknownAcceptance: true, ownUsername: null, code: null };
    // Fixed identity and uncertainty are durable BEFORE the unkeyed native create.
    // Once submitted, a missing account can only be read/reconciled, never retried.
    this.record.managedAccount = pending; this.save();
    try {
      account = await client.create('default', 'default');
      pending.unknownAcceptance = false; pending.observed = true; pending.ownUsername = account.ownUsername; this.save();
      return account;
    } catch (error) {
      if ((error as ManagerNativeError).nativeStatus >= 400 && (error as ManagerNativeError).nativeStatus < 500) pending.unknownAcceptance = false;
      pending.code = (error as ManagerNativeError).code; this.save(); throw error;
    }
  }
  async createAccount(body: Record<string, unknown>) {
    shape(body, ['alias']);
    if (typeof body.alias !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(body.alias)) fail('invalid_request', 400, ['alias']);
    const settings = this.settings(), client = this.client(settings), status = await client.status();
    const authority = createHash('sha256').update(JSON.stringify([settings.native.url, settings.native.token, status.serverId])).digest('hex');
    let receipt = this.record.creations.find(value => value.alias === body.alias && value.authority === authority);
    if (receipt) return client.account(receipt.id); // Lost creation response is reconciled with GET only.
    if (this.record.creations.length >= 128) fail('receipt_limit', 409);
    receipt = { alias: body.alias, id: `account-${randomUUID()}`, authority };
    this.record.creations.push(receipt); this.save();
    return client.create(receipt.id, receipt.alias);
  }
}
