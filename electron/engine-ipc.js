/**
 * The main process's side of the local engine: the EngineHost, and the IPC the renderer already uses. The renderer
 * does not change, so `sidecar-bundle:*` keeps answering in its old shapes; the native files ship inside the app, so
 * the engine is "ready" where the platform is supported and the runtime in place is the version package.json names.
 */
const fs = require('fs');
const path = require('path');
const { EngineHost } = require('./engine-host');
const { resolveNativeDir } = require('./native-dir');

const DEV_ORIGIN = 'http://localhost:5173';
// What a packaged page's WebSocket really sends: Electron's loadFile() page has the origin `file://` (measured on
// Electron 44.11.5). Not Better Auth's `file://sokuji` marker, and never `null`.
const PACKAGED_PAGE_ORIGIN = 'file://';

/** The model cache the engine will use when none is configured: userData/hf-cache. */
function defaultHfHome(env, userData) {
  return env.HF_HOME || path.join(userData, 'hf-cache');
}

function engineEnv({ env, userData, nativeDir, origins }) {
  return {
    ...env,
    SOKUJI_NATIVE_DIR: nativeDir,
    SOKUJI_ENGINE_ORIGINS: origins.join(','),
    // A pre-set HF_HOME is respected (a shared model cache for manual testing); otherwise the cache lives in userData.
    HF_HOME: defaultHfHome(env, userData),
  };
}

function readContractFile(nativeDir) {
  return JSON.parse(fs.readFileSync(path.join(nativeDir, 'contract.json'), 'utf8'));
}

function registerEngineIpc({ ipcMain, app, detectSku, nativeVersion, repoRoot, enginePath, env = process.env, resourcesPath = process.resourcesPath, platform = process.platform, arch = process.arch, log = () => {}, fork, exists = fs.existsSync, readContract = readContractFile }) {
  const sku = detectSku(platform, { arch });
  const nativeDir = resolveNativeDir({ isPackaged: app.isPackaged, resourcesPath, env, repoRoot });
  // The step that puts the right runtime in nativeDir: `npm run fetch:native` writes only a checkout's
  // resources/native, so a directory SOKUJI_NATIVE_DIR selects needs its own build staged there (or the variable
  // unset, which brings back the checkout's or the packaged app's own runtime).
  const ownRuntimeFix = app.isPackaged ? 'restart Sokuji' : 'run `npm run fetch:native`';
  const fix = env.SOKUJI_NATIVE_DIR
    ? `SOKUJI_NATIVE_DIR selects it: stage a ${nativeVersion} build there, or unset SOKUJI_NATIVE_DIR and ${ownRuntimeFix}`
    : app.isPackaged ? 'reinstall Sokuji' : 'run `npm run fetch:native`';

  /**
   * Why the native runtime in nativeDir cannot serve this app, or null. A dev checkout keeps whatever
   * `npm run fetch:native` last unpacked, so after package.json's nativeVersion moves, the old library is still
   * there: started anyway, it crashes on calls it does not know. Neither state is fixed by the in-app install.
   */
  function runtimeProblem() {
    if (!exists(path.join(nativeDir, 'sokuji_native_node.node'))) {
      return { state: 'absent', staged: null, message: `The native runtime is missing from ${nativeDir}; ${fix}.` };
    }
    let staged = null;
    try { staged = readContract(nativeDir)?.version ?? null; } catch { /* unreadable: a mismatch below */ }
    if (staged !== nativeVersion) {
      return { state: 'mismatch', staged, message: `The native runtime in ${nativeDir} is version ${staged ?? 'unknown'}, and this app needs ${nativeVersion}; ${fix}.` };
    }
    return null;
  }

  const host = new EngineHost({
    fork,
    enginePath,
    log,
    env: engineEnv({ env, userData: app.getPath('userData'), nativeDir, origins: app.isPackaged ? [PACKAGED_PAGE_ORIGIN] : [DEV_ORIGIN, PACKAGED_PAGE_ORIGIN] }),
  });

  ipcMain.handle('native-host:start', async () => {
    if (sku === null) return { ok: false, error: 'The local engine is not available on this platform' };
    const problem = runtimeProblem();
    if (problem) return { ok: false, error: problem.message };
    try { return { ok: true, ...(await host.start()) }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  // Only the person's Retry clears the crash limit; the renderer's own reconnects go through start() and stay refused.
  ipcMain.handle('native-host:retry', () => { host.clearCrashLimit(); return { ok: true }; });
  ipcMain.handle('native-host:stop', async () => { await host.stop(); return { ok: true }; });
  ipcMain.handle('native-host:status', () => ({ ok: true, ...host.status() }));

  ipcMain.handle('sidecar-bundle:status', () => {
    if (sku === null) {
      return { ok: true, sku: null, state: 'unsupported', installed: false, installedVersion: null, requiredVersion: null, stagedBytes: 0, devVenvPresent: false };
    }
    // The native files ship inside the app; a checkout that has not run `npm run fetch:native` has none or an older
    // one, and "ready" would only move the failure to the next start.
    const problem = runtimeProblem();
    if (problem) {
      return { ok: true, sku, state: problem.state, installed: false, installedVersion: problem.staged, requiredVersion: nativeVersion, stagedBytes: 0, devVenvPresent: false, hint: problem.message };
    }
    return { ok: true, sku, state: 'ready', installed: true, installedVersion: nativeVersion, requiredVersion: nativeVersion, stagedBytes: 0, devVenvPresent: false };
  });
  ipcMain.handle('sidecar-bundle:manifest', () => ({ ok: true, manifest: null }));
  ipcMain.handle('sidecar-bundle:install', () => {
    const problem = sku === null ? null : runtimeProblem();
    return problem ? { ok: false, error: problem.message } : { ok: true, sku };
  });
  ipcMain.handle('sidecar-bundle:cancel', () => ({ ok: true }));
  ipcMain.handle('sidecar-bundle:usage', () => ({ ok: true, bytes: 0 }));
  ipcMain.handle('sidecar-bundle:remove', () => ({ ok: true }));
  return host;
}

module.exports = { registerEngineIpc, engineEnv, defaultHfHome, DEV_ORIGIN };
