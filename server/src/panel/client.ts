import type { NativePort, NativeOperation } from '../contract/native.ts';
import type { ClientState, LoginAttempt, LoginStep, Session, BinaryResponse } from '../contract/panel-api.ts';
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
  /** Re-read upstream identity now (after a login attempt succeeded). */
  refresh?(): Promise<void>;
  /** Authenticated but the initial contact/group sync has not finished. */
  syncing?(): boolean;
}
/** Upstream login operation state → panel step. Unknown states keep the previous step. */
const STEP: Record<string, LoginStep> = {
  queued: 'starting', starting: 'starting', submitting: 'starting',
  awaiting_scan: 'awaiting_scan', awaiting_approval: 'awaiting_approval',
  authenticating: 'authenticating', resuming: 'authenticating', running: 'authenticating',
  expired: 'expired', failed: 'expired', rejected: 'expired', cancelled: 'expired', needs_login: 'expired',
};
export interface PanelClientOptions {
  /** Pushes login progress while an attempt is active (state stream `login`/`session`/`account`). */
  publish?: (state: ClientState) => void;
  /** Re-read cadence while an attempt is active; upstream operation events also call poke(). */
  pollMs?: number;
}
export class PanelClient {
  native: NativePort; config: ConfigStore; runtime: ClientRuntime;
  login: LoginAttempt | null = null;
  options: PanelClientOptions;
  #timer: ReturnType<typeof setInterval> | undefined;
  #ticking = false; #published = '';
  constructor(native: NativePort, config: ConfigStore, runtime: ClientRuntime, options: PanelClientOptions = {}) {
    this.native = native; this.config = config; this.runtime = runtime; this.options = options;
  }
  async state(): Promise<ClientState> {
    let state = await this.runtime.state();
    if (state.daemon.kind !== 'ready') return { ...state, login: null };
    if (this.login) {
      const op = await this.native.loginAttempt(this.login.id);
      if (op.state === 'succeeded') {
        // The account is authenticated now; keep the attempt as `syncing` until the initial
        // contact/group sync is done so the panel can show 登录成功 → 正在同步 → online.
        await this.runtime.refresh?.();
        state = await this.runtime.state();
        this.login = this.runtime.syncing?.() ? { ...this.attempt(op), step: 'syncing' } : null;
      } else this.login = this.attempt(op);
      if (this.login && state.session) this.login.session = { ...state.session, ...('step' in state.session ? { step: this.login.step } : {}) };
    }
    return { ...state, login: this.login };
  }
  attempt(op: NativeOperation): LoginAttempt {
    const result = op.result && typeof op.result === 'object' ? op.result as Record<string, unknown> : {};
    const previous = this.login?.id === op.id ? this.login.step : 'starting';
    let step: LoginStep = STEP[op.state] ?? previous;
    if (step === 'awaiting_scan' && result.qrAvailable === false) step = 'starting';
    const generation = typeof result.qrGeneration === 'number' ? result.qrGeneration : 1;
    const expires = result.expiresAt;
    const expiresAt = typeof expires === 'string' ? expires : typeof expires === 'number' ? new Date(expires * 1000).toISOString() : null;
    const reason = step !== 'expired' ? undefined : typeof result.reason === 'string' ? result.reason : typeof result.code === 'string' ? result.code : op.state;
    const session: Session = { kind: 'first_run', step };
    return { id: op.id, generation, expiresAt, step, ...(reason ? { reason } : {}), qrUrl: `/api/client/login/qr?attemptId=${encodeURIComponent(op.id)}&generation=${generation}`, session };
  }
  /** Re-read the attempt now and push it if anything visible changed. */
  async poke() {
    if (this.#ticking || !this.login) return;
    this.#ticking = true;
    try {
      const state = await this.state();
      const key = JSON.stringify([state.login?.id, state.login?.step, state.login?.generation, state.login?.reason, state.session?.kind]);
      if (key !== this.#published) { this.#published = key; this.options.publish?.(state); }
      if (!this.login || this.login.step === 'expired') this.#stop();
    } catch (error) {
      // The attempt is gone upstream (e.g. daemon restarted): drop it so the panel offers a new QR.
      if (error instanceof Error && 'status' in error && error.status === 404) {
        this.login = null; this.#stop();
      }
      /* Otherwise the next tick or upstream event retries. */
    }
    finally { this.#ticking = false; }
  }
  #watch() {
    this.#published = '';
    if (this.#timer || !this.options.publish) return;
    this.#timer = setInterval(() => void this.poke(), this.options.pollMs ?? 1000);
    this.#timer.unref?.();
  }
  #stop() { clearInterval(this.#timer); this.#timer = undefined; }
  close() { this.#stop(); }
  async start(strategy?: 'auto' | 'saved-device' | 'qr') {
    const c = this.config.gatewayConfig().upstream.login;
    this.login = this.attempt(await this.native.login({ strategy: strategy ?? c.strategy, computerName: c.computerName, timeoutSeconds: c.timeoutSeconds,
      qrRefresh: { mode: c.qrRefreshMode, maxRefreshes: c.maxRefreshes } }));
    this.login.session = (await this.runtime.state()).session ?? this.login.session;
    this.#watch();
    return this.login;
  }
  async refresh(id: string) {
    const previous = await this.native.loginAttempt(id);
    if (!['expired', 'failed', 'cancelled', 'rejected', 'needs_login', 'succeeded'].includes(previous.state)) await this.native.cancelLogin(id);
    return this.start('qr');
  }
  async cancel(id: string) { await this.native.cancelLogin(id); this.login = null; this.#stop(); return this.state(); }
  async qr(id: string, generation: number): Promise<BinaryResponse> {
    const current = this.attempt(await this.native.loginAttempt(id));
    if (current.generation !== generation || current.step === 'expired') throw new ConfigError('login_challenge_superseded', 409, '二维码已更新，请刷新');
    const bytes = await this.native.loginQr(id, { generation });
    const after = this.attempt(await this.native.loginAttempt(id));
    if (after.generation !== generation || after.step === 'expired') throw new ConfigError('login_challenge_superseded', 409, '二维码已更新，请刷新');
    return { bytes, contentType: 'image/png' };
  }
}
