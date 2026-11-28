import { loadConfig } from '../src/config/environment.ts';
import { NativeClient } from '../src/native/client.ts';
try {
  const config = loadConfig();
  const client = new NativeClient({ url: config.nativeUrl, token: config.nativeToken,
    accountId: config.accountId, timeoutMs: config.requestTimeoutMs });
  const [daemon, account, cursor] = await Promise.all([client.status(), client.account(), client.snapshotCursor()]);
  console.log(JSON.stringify({ server_id: daemon.serverId, account_id: account.id, own_username: account.ownUsername,
    authenticated: account.authenticated, connection: account.connection, as_of_event_cursor: cursor }, null, 2));
} catch {
  console.error('Native inspection failed. Check URL, read permission, account ID and API version.');
  process.exitCode = 1;
}
