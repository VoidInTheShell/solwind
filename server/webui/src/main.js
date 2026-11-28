// 入口：会话引导 → 外壳 → 路由
import { app, loadSession, loadPreferences, startPolling, startClientPolling, stopPolling, stopClientPolling, onAppChange } from './lib/state.js';
import { renderLogin, renderBootstrap, renderBackendDown } from './views/auth.js';
import { renderShell, closeDrawer } from './lib/shell.js';

const root = document.getElementById('app');
let rendered = false;

async function render() {
  if (!app.authenticated) {
    stopIfPolling();
    if (!app.initialized) renderBootstrap(root);
    else renderLogin(root, { reason: app.wasAuthenticated ? 'expired' : undefined });
    rendered = true;
    return;
  }
  if (!app.preferences) {
    await loadPreferences();
  }
  renderShell(root);
  if (!app.pollingStarted) {
    app.pollingStarted = true;
    startPolling();
  }
  if (app.managed && !app.clientPollingStarted) {
    app.clientPollingStarted = true;
    startClientPolling();
  }
  if (!app.managed && app.clientPollingStarted) {
    app.clientPollingStarted = false;
    stopClientPolling();
  }
  rendered = true;
}
function stopIfPolling() {
  if (app.pollingStarted || app.clientPollingStarted) {
    app.wasAuthenticated = true;
    app.pollingStarted = false;
    app.clientPollingStarted = false;
    stopPolling();
    stopClientPolling();
  }
}

onAppChange(() => { void render(); });
window.addEventListener('hashchange', () => {
  closeDrawer();
  if (app.authenticated) renderShell(root);
});

(async () => {
  const s = await loadSession();
  if (s === null) { renderBackendDown(root); return; }
  if (app.authenticated) await loadPreferences();
  await render();
})();
