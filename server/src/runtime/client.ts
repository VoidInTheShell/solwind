import type { ManagerLogin } from '../panel/login.ts';
type Account = Awaited<ReturnType<ManagerLogin['managedAccount']>>;
type Snapshot = Awaited<ReturnType<ManagerLogin['get']>>;
import { randomUUID } from 'node:crypto';
import { ManagerError, fail } from './private-files.ts';
import { ManagerNativeError } from '../native/manager-client.ts';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'expired', 'rejected', 'needs_login']);
const STATES = new Set(['starting', 'awaiting_scan', 'awaiting_approval', 'authenticating', 'expired', 'rejected', 'cancelled', 'failed']);
const online = (account: Account | null) => !!(account?.authenticated && account.connection === 'online' && account.ownUsername);

// Bundled mode owns one canonical account and one durable login intent. Reads
// may reconcile local receipts, but never create an account or POST a login.
export class ManagerClient {
  login: ManagerLogin;
  constructor(login: ManagerLogin) { this.login = login; }
  async summary() {
    let account: Account | null = null, snapshot: Snapshot | null = null;
    const result = (state: string, code: string | null = null, canStart = false) => ({ managed: true, state, account, login: snapshot, code, canStart });
    try {
      account = await this.login.managedAccount();
      if (!account) {
        const receipt = this.login.record.managedAccount;
        if (receipt?.submitted || receipt?.observed) return result(receipt.unknownAcceptance ? 'unknown_acceptance' : 'failed', receipt.code ?? 'managed_account_missing');
        return result('setup', null, true);
      }
      snapshot = await this.login.get();
      account = snapshot.account;
      if (snapshot.intent?.unknownAcceptance) return result('unknown_acceptance', 'login_acceptance_unknown');
      if (snapshot.confirmedOnline || (!snapshot.intent && online(account))) return result('online');
      if (!snapshot.intent) return result('login_required', null, true);
      const attempt = snapshot.attempt;
      if (!attempt) return result('failed', this.login.active()?.failureCode ?? 'login_not_accepted');
      if (attempt.state === 'succeeded' || attempt.state === 'needs_login') return result('login_required', attempt.reason ?? 'auth_required');
      if (attempt.state === 'resuming') return result('starting');
      if (!STATES.has(attempt.state)) return result('unsupported', 'unsupported_login_state');
      if (attempt.state === 'awaiting_scan' && attempt.expiresAt !== null && attempt.expiresAt <= Math.floor(this.login.now() / 1000)) return result('expired', 'attempt_deadline');
      return result(attempt.state, attempt.code ?? attempt.reason);
    } catch (error) {
      if (!(error instanceof ManagerError)) throw error;
      return result('unavailable', error.code);
    }
  }
  async refresh() {
    const current = await this.summary();
    if (['online', 'unavailable', 'unknown_acceptance'].includes(current.state)) return current;
    const receipt = this.login.active();
    if (!receipt) return this.start();
    const attempt = receipt.attempt, previous = this.login.record.managedRefresh;
    // A retry/double click/reload cannot immediately replace the replacement it
    // just received. A terminal/expired replacement can be deliberately retried.
    if (previous?.requestId === receipt.requestId && attempt && !TERMINAL.has(attempt.state) && current.state !== 'expired') return current;
    if (attempt && attempt.state !== 'awaiting_scan' && !TERMINAL.has(attempt.state)) fail('refresh_not_permitted', 409);
    let replacement = previous?.sourceRequestId === receipt.requestId ? previous : null;
    if (!replacement) {
      replacement = { sourceRequestId: receipt.requestId, requestId: `managed-${randomUUID()}`,
        attemptId: attempt?.id ?? null, generation: attempt?.qrGeneration ?? 1 };
      this.login.record.managedRefresh = replacement; this.login.save();
    }
    try {
      if (!attempt || (TERMINAL.has(attempt.state) && current.account?.authenticated)) {
        await this.login.start({ requestId: replacement.requestId, strategy: 'auto' });
      } else {
        await this.login.refresh({ requestId: replacement.requestId, attemptId: replacement.attemptId!, generation: replacement.generation });
      }
    } catch (error) {
      if (!(error instanceof ManagerNativeError)) throw error;
      // Unknown cancellation/login acceptance retains this exact replacement
      // key. A subsequent intentional action reconciles, never invents a key.
    }
    return this.summary();
  }
  async start() {
    try {
      const account = await this.login.managedAccount(true);
      if (!account || this.login.active() || online(account)) return this.summary();
      await this.login.start({ requestId: `managed-${randomUUID()}`, strategy: 'auto' });
    } catch (error) {
      if (!(error instanceof ManagerError)) throw error;
      // A failed/ambiguous mutation is reconciled read-first. In particular a
      // response loss must never manufacture another creation or request ID.
    }
    return this.summary();
  }
}
