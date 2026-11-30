import type { NativePort, NativeOperation } from '../contract/native.ts';
import type { ClientState, LoginAttempt, Session, BinaryResponse } from '../contract/panel-api.ts';
import type { ConfigStore } from '../config/store.ts';
import { ConfigError } from '../config/store.ts';

export interface ClientRuntime {
  /** Runtime owns cursor fencing, stream health, daemon supervision and logout reason. */
  state(): Promise<ClientState>;
  restart(): Promise<void>;
  skipToLatest(): Promise<void>;
  avatar(native?: string): Promise<BinaryResponse>;
  /** Asks upstream to fetch a contact's latest avatar; `roomId` is the group context for a member. */
  refreshAvatar?(native: string, roomId?: string): Promise<unknown>;
}
export class PanelClient {
  native: NativePort; config: ConfigStore; runtime: ClientRuntime;
  login: LoginAttempt | null = null;
  constructor(native: NativePort, config: ConfigStore, runtime: ClientRuntime) {
    this.native = native; this.config = config; this.runtime = runtime;
  }
  async state(): Promise<ClientState> {
    const state = await this.runtime.state();
    if (state.daemon.kind !== 'ready') return { ...state, login: null };
    if (this.login) {
      const op = await this.native.loginAttempt(this.login.id);
      this.login = op.state === 'succeeded' || op.state === 'cancelled' ? null : this.attempt(op);
      if (this.login && state.session) this.login.session = { ...state.session, ...('step' in state.session ? { step: this.login.step } : {}) };
    }
    return { ...state, login: this.login };
  }
  attempt(op: NativeOperation): LoginAttempt {
    const result = op.result && typeof op.result === 'object' ? op.result as Record<string, unknown> : {};
    const step = op.state === 'awaiting_approval' ? 'awaiting_approval' : ['expired', 'failed', 'cancelled', 'rejected', 'needs_login'].includes(op.state) ? 'expired' : 'awaiting_scan';
    const generation = typeof result.qrGeneration === 'number' ? result.qrGeneration : 1;
    const expires = result.expiresAt;
    const expiresAt = typeof expires === 'string' ? expires : typeof expires === 'number' ? new Date(expires * 1000).toISOString() : null;
    const session: Session = { kind: 'first_run', step };
    return { id: op.id, generation, expiresAt, step, qrUrl: `/api/client/login/qr?attemptId=${encodeURIComponent(op.id)}&generation=${generation}`, session };
  }
  async start(strategy: 'auto' | 'saved-device' | 'qr' = 'auto') {
    const c = this.config.gatewayConfig().upstream.login;
    this.login = this.attempt(await this.native.login({ strategy, computerName: c.computerName, timeoutSeconds: c.timeoutSeconds,
      qrRefresh: { mode: c.qrRefreshMode, maxRefreshes: c.maxRefreshes } }));
    this.login.session = (await this.runtime.state()).session ?? this.login.session;
    return this.login;
  }
  async refresh(id: string) {
    const previous = await this.native.loginAttempt(id);
    if (!['expired', 'failed', 'cancelled', 'rejected', 'needs_login', 'succeeded'].includes(previous.state)) await this.native.cancelLogin(id);
    return this.start('qr');
  }
  async cancel(id: string) { await this.native.cancelLogin(id); this.login = null; return this.state(); }
  async qr(id: string, generation: number): Promise<BinaryResponse> {
    const current = this.attempt(await this.native.loginAttempt(id));
    if (current.generation !== generation || current.step === 'expired') throw new ConfigError('login_challenge_superseded', 409, '二维码已更新，请刷新');
    const bytes = await this.native.loginQr(id, { generation });
    const after = this.attempt(await this.native.loginAttempt(id));
    if (after.generation !== generation || after.step === 'expired') throw new ConfigError('login_challenge_superseded', 409, '二维码已更新，请刷新');
    return { bytes, contentType: 'image/png' };
  }
}
