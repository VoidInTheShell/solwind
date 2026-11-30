import type { ChildProcess } from 'node:child_process';
type ExitResult = { code: number | null; signal: NodeJS.Signals | null; spawnFailed: boolean };
interface BundledOptions { dataRoot?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal; onFatal?: (code: string) => void; log?: (code: string) => void; binary?: string; prefixArgs?: string[]; port?: number; startupMs?: number; stopMs?: number; nativeDataDir?: string }
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ManagerStorage, atomicPrivate, privateDir, readPrivate, fail } from './private-files.ts';


const DEFAULT_PORT = 6174;

// This supervisor never starts login or sends a message. Authenticated management
// owns login intents; the bundled child only owns its existing private native data.
export async function startBundledNative({ dataRoot, env = process.env, signal, onFatal = () => {}, log = () => {},
  binary = '/usr/local/bin/wx', prefixArgs = [], port = DEFAULT_PORT, startupMs = 60000, stopMs = 30000, nativeDataDir }: BundledOptions = {}) {
  if (signal?.aborted) fail('aborted', 503);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail('invalid_configuration', 503);
  const root = privateDir(resolve(dataRoot ?? './data'));
  const lock = new ManagerStorage(join(root, 'native-supervisor'));
  let child: ChildProcess | undefined, exit: Promise<ExitResult> | undefined, exited = false, stopping = false, closing: Promise<void> | undefined, exitResult: ExitResult | undefined;
  const controller = new AbortController();
  const safeLog = (code: string) => { try { log(code); } catch { /* Not lifecycle authority. */ } };
  try {
    const nativeRoot = privateDir(resolve(nativeDataDir ?? join(root, 'native')));
    const store = privateDir(join(nativeRoot, 'store'));
    const scratch = privateDir(join(nativeRoot, 'scratch'));
    const tokenFile = join(nativeRoot, 'api-token');
    let bytes = readPrivate(tokenFile, 1024);
    if (!bytes) {
      atomicPrivate(tokenFile, `${randomBytes(32).toString('hex')}\n`);
      bytes = readPrivate(tokenFile, 1024);
    }
    const token = bytes!.toString('utf8').replace(/\r?\n$/, '');
    if (!/^[a-f0-9]{64}$/.test(token)) fail('invalid_internal_credentials', 503);
    const bindingFile = join(nativeRoot, 'supervisor-binding.json');
    const savedBinding = readPrivate(bindingFile, 4096);
    let binding;
    if (savedBinding) {
      try { binding = JSON.parse(savedBinding.toString('utf8')); } catch { fail('corrupt_storage', 503); }
      if (binding?.version !== 1 || typeof binding.serverId !== 'string' || !binding.serverId) fail('corrupt_storage', 503);
    }
    const configFile = join(nativeRoot, 'server.toml');
    atomicPrivate(configFile, `schemaVersion = 1\nlisten = "127.0.0.1:${port}"\ndataDir = ${JSON.stringify(store)}\ntokenFile = ${JSON.stringify(tokenFile)}\n`);
    const nativeEnv = { PATH: env.PATH ?? '/usr/local/bin:/usr/bin:/bin', HOME: nativeRoot, TMPDIR: scratch, LANG: 'C.UTF-8' };
    child = spawn(binary, [...prefixArgs, 'serve', '--server-config', configFile], {
      env: nativeEnv, stdio: 'ignore', windowsHide: true,
    });
    exit = new Promise<ExitResult>(resolveExit => {
      const settled = (result: ExitResult) => {
        if (exited) return;
        exited = true; exitResult = result;
        controller.abort(); resolveExit(result);
        if (!stopping) {
          safeLog('bundled_native_exited');
          try { onFatal('bundled_native_exited'); } catch { /* Caller closes the manager. */ }
        }
      };
      child!.once('error', () => settled({ code: null, signal: null, spawnFailed: true }));
      child!.once('exit', (code, exitSignal) => settled({ code, signal: exitSignal, spawnFailed: false }));
    });
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;

    const ready = (async () => {
      const deadline = Date.now() + startupMs;
      while (!combined.aborted && Date.now() < deadline) {
        try {
          const value = await fetch(`http://127.0.0.1:${port}/v1/status`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.any([combined, AbortSignal.timeout(1500)]) }).then(response => { if (!response.ok) throw new Error('daemon_unavailable'); return response.json(); }) as { state?: string; version?: { product?: string; backend?: string; apiVersion?: number; capabilities?: string[] }; pid?: number; dataDir?: string; ownershipGeneration?: string; serverId?: string } | null;
          if (value?.state !== 'ready' || value.version?.product !== 'agent-wechat' || value.version?.backend !== 'native' ||
            value.version?.apiVersion !== 1 || !value.version?.capabilities?.includes('native-login') || value.pid !== child!.pid ||
            value.dataDir !== store || typeof value.ownershipGeneration !== 'string' || !value.ownershipGeneration ||
            typeof value.serverId !== 'string' || !value.serverId || (binding && binding.serverId !== value.serverId)) {
            fail('bundled_native_identity_mismatch', 503);
          }
          if (exited || combined.aborted) break;
          if (!binding) {
            binding = { version: 1, serverId: value.serverId };
            atomicPrivate(bindingFile, binding);
          }
          safeLog('bundled_native_ready');
          return;
        } catch (error) {
          if ((error as { code?: string }).code === 'bundled_native_identity_mismatch' || (error as { code?: string }).code === 'unsafe_storage' || (error as { code?: string }).code === 'storage_unavailable') throw error;
          // Read-only readiness; never adopts an unauthenticated service.
        }
        await delay(150, undefined, { signal: combined }).catch(() => {});
      }
      fail(exited ? 'bundled_native_exited' : combined.aborted ? 'aborted' : 'bundled_native_start_timeout', 503);
    })();
    // Caller can await ready after starting the management listener.
    ready.catch(() => {});
    const abort = () => { void close().catch(() => {}); };
    signal?.addEventListener('abort', abort, { once: true });
    async function close() {
      if (closing) return closing;
      stopping = true;
      closing = (async () => {
        signal?.removeEventListener('abort', abort);
        controller.abort();
        if (!exited) {
          child!.kill('SIGTERM');
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const result = await Promise.race([exit, new Promise(resolveTimeout => { timer = setTimeout(() => resolveTimeout(null), stopMs); })]);
            if (result === null && !exited) {
              safeLog('bundled_native_shutdown_timeout');
              child!.kill('SIGKILL');
              await exit;
            }
          } finally { clearTimeout(timer); }
        }
        await ready.catch(() => {});
        lock.close();
        safeLog('bundled_native_stopped');
      })();
      return closing;
    }
    // The only native connection values passed onward are private in-process
    // deployment overrides; they never become Docker environment metadata.
    const managerEnv: NodeJS.ProcessEnv = { ...env, WECHAT_URL: `http://127.0.0.1:${port}`, WECHAT_TOKEN_FILE: tokenFile, WECHAT_ACCOUNT_ID: 'default' };
    delete managerEnv.WECHAT_TOKEN;
    return { env: managerEnv, ready, close,
      inspect: () => ({ pid: child!.pid ?? null, exited, stopping, ...(exited ? { exitCode: exitResult?.code ?? null } : {}) }) };
  } catch (error) {
    stopping = true;
    if (child && !exited) { child!.kill('SIGKILL'); await exit; }
    lock.close();
    throw error;
  }
}
