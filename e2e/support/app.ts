import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FEATURE_BATCH } from '../../src/lib/prompts/batch';

export const REPO = path.resolve(__dirname, '../..');

export interface Sokuji {
  app: ElectronApplication;
  page: Page;
  /** The app's whole state: settings (localStorage), history/history.db, history/records/. */
  userData: string;
  /** Console errors and uncaught page errors seen so far. */
  errors: string[];
  /** Quits the app. The user-data directory stays, for a relaunch or for reading the history. */
  close(): Promise<void>;
  /** Ends the process at once, as a crash or a power cut would: nothing in the app gets to clean up. Relaunch on `userData` to see what it recovers. */
  kill(): Promise<void>;
  /** What the system's Save dialog answers from now on: the chosen path, or null for Cancel. Playwright cannot click a native dialog. */
  answerSaveDialog(filePath: string | null): Promise<void>;
  /** What the system's Open dialog answers from now on: the chosen paths, or null for Cancel. */
  answerOpenDialog(filePaths: string[] | null): Promise<void>;
}

/** What the first-run wizard would have stored, plus the choices every test wants: the wizard and the tour are done, the interface is English. */
export interface Seed {
  /** localStorage entries written before the app's own code runs. */
  storage?: Record<string, string>;
}

const now = () => new Date().toISOString();

/**
 * Every feature prompt as ended, the way the app stores it: the card's batch seen, each prompt dismissed, the saved row
 * shown five times, History visited, the beta dismissed for both platforms, the engine reminder closed. A spec about the
 * prompts seeds without it.
 */
export const PROMPTS_SEEN: Record<string, string> = {
  'prompts.firstSeenVersion': '0.0.0',
  'prompts.batchSeen': FEATURE_BATCH,
  'prompts.liveNotesIdleDismissed': 'true',
  'prompts.savedRowCount': '5',
  'prompts.savedRowDismissed': 'true',
  'prompts.historyVisited': 'true',
  'prompts.historyTipDismissed': 'true',
  'prompts.betaPlatformsDismissed': '["android","ios"]',
  'prompts.recordHintDismissed': 'true',
  'prompts.localEngineDismissed': 'true',
};

/** `prompts: 'new'` leaves the feature prompts as a user who never saw one has them; by default they are all seen. */
export function baseStorage(provider = 'fake', o: { prompts?: 'seen' | 'new' } = {}): Record<string, string> {
  return {
    ...(o.prompts === 'new' ? {} : PROMPTS_SEEN),
    'settings.setup': JSON.stringify({ version: 1, scenario: 'subtitle-myself', providerPath: 'own-key', provider, completedAt: now() }),
    'settings.tour': JSON.stringify({ version: 1, completedChapters: ['basics'], completedAt: now(), method: 'skipped' }),
    'settings.common.provider': provider,
    // The stored form of a line-up: the provider on every stage. The app runs what the line-up says; the provider
    // beside it is what an older version of the app would open.
    'settings.lineup': JSON.stringify({ version: 2, stages: { transcription: provider, translation: provider, speech: provider, summarisation: null } }),
    // The interface language: the app reads it from `i18nextLng` (the setting beside it is what Settings shows).
    // Without it the app follows the machine's language, and specs that find elements by their English names fail.
    i18nextLng: 'en',
    'settings.common.uiLanguage': 'en',
    // Noise suppression off: the recording keeps what is sent for recognition, after noise suppression, and the
    // enhanced mode (the app's default) now and then takes the injected microphone's steady tone for noise and
    // removes seconds of it. A spec about noise suppression sets its own mode.
    'audio.noiseSuppressionMode': 'off',
  };
}

/**
 * What a test's user-data directory is named by: nothing is deleted from a directory not named so. A directory a
 * caller names itself (`launch`'s `userData`, for a profile that is kept between runs) must not start with this.
 */
const USER_DATA_PREFIX = 'sokuji-e2e-';
const isTestUserData = (userData: string) => path.basename(userData).startsWith(USER_DATA_PREFIX);

export function newUserData(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), USER_DATA_PREFIX));
}

/** Deletes a user-data directory. For the end of a test that passed: a failed test leaves its directory behind to be looked at. */
export function removeUserData(userData: string): void {
  if (isTestUserData(userData)) fs.rmSync(userData, { recursive: true, force: true });
}

/**
 * Starts the E2E build (`npm run e2e:build`) on `userData`. A new directory is a first run;
 * passing the directory of an app that was closed (or killed) is a restart on the same state.
 */
export async function launch(options: {
  /**
   * A directory to start on. One whose name does not start with `sokuji-e2e-` is the caller's own (a profile kept
   * between runs, such as one holding downloaded models): this suite never deletes it, whatever happens.
   */
  userData?: string;
  seed?: Seed;
  /** The services the main process calls are answered by the test's fakes (e2e/support/main/fake-services.cjs). */
  fakeServices?: boolean;
  /** More environment for the app, over the runner's (`HF_HUB_OFFLINE: '1'` keeps the local engine off the network). */
  env?: Record<string, string>;
  /** Everything the app plays is dropped before the computer's audio devices, its virtual microphone among them. Inside the app nothing changes. */
  muted?: boolean;
} = {}): Promise<Sokuji> {
  const main = path.join(REPO, 'dist-electron/main.js');
  if (!fs.existsSync(path.join(REPO, 'build/index.html')) || !fs.existsSync(main)) {
    throw new Error('No E2E build found. Run `npm run e2e:build` first.');
  }
  // `npm run build` leaves the same two files. That build must never be started from here: it cleans and
  // recreates the system's virtual audio devices, whichever user-data directory it runs on.
  if (!fs.readFileSync(main, 'utf8').includes('SOKUJI_E2E_BUILD')) {
    throw new Error('build/ and dist-electron/ hold another build, not the E2E build. Run `npm run e2e:build`.');
  }
  const userData = options.userData ?? newUserData();
  // On Linux the app is drawn on a virtual screen (Chromium's headless display backend): a run shows no window on the
  // desktop and never takes the keyboard from whoever is using it. SOKUJI_E2E_HEADED=1 shows the windows, to watch a
  // spec or debug one.
  const offScreen = process.platform === 'linux' && process.env.SOKUJI_E2E_HEADED !== '1';
  const app = await electron.launch({
    cwd: REPO,
    args: [
      // Loaded into the main process before the app's own code, so that the app takes the fakes' `fetch`.
      ...(options.fakeServices ? ['-r', path.join(__dirname, 'main', 'fake-services.cjs')] : []),
      '.',
      `--user-data-dir=${userData}`,
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      ...(options.muted ? ['--mute-audio'] : []),
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
      // The keys are kept as on a computer without a keyring: a run neither waits for this machine's keyring to be
      // unlocked nor writes to it. SOKUJI_E2E_KEYRING=1 uses the machine's own.
      ...(process.platform === 'linux' && process.env.SOKUJI_E2E_KEYRING !== '1' ? ['--password-store=basic'] : []),
      // The virtual screen's size is set: left to itself it is too small to hold the main window.
      ...(offScreen ? ['--ozone-platform=headless', '--ozone-override-screen-size=1920,1080'] : []),
    ],
    env: { ...process.env, ...(process.platform === 'linux' && !process.env.DISPLAY ? { DISPLAY: ':1' } : {}), ...options.env },
  });
  // Ends the app at once, with its renderer, GPU and utility processes: left alone they outlive the main process,
  // keep the user-data directory busy and hold the test runner open. Every process of this app carries the
  // user-data directory on its command line, and no other process does, so that is how they are found.
  // Taken now: once the app has closed, Playwright no longer hands its process out.
  const child = app.process();
  let ended = false;
  const kill = async () => {
    if (ended) return;
    ended = true;
    const gone = new Promise<void>((resolve) => { if (child.exitCode !== null || child.signalCode !== null) resolve(); else child.once('exit', () => resolve()); });
    // Playwright starts the app as the leader of its own process group: the group goes first, all at once.
    // (Killing the main process alone leaves the runner waiting two minutes at teardown.)
    try { if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); } catch { /* no such group */ }
    // Windows (not exercised yet: the tests have only run on Linux and macOS): the child is the launcher shell,
    // so the tree is ended by its pid while the shell still lives.
    if (child.pid && process.platform === 'win32') {
      try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ }
    }
    child.kill('SIGKILL');
    await gone;
    // Whatever left the group is found by its command line.
    if (process.platform !== 'win32') {
      const rows = execFileSync('ps', ['-axo', 'pid=,args='], { encoding: 'utf8' }).split('\n');
      for (const row of rows) {
        if (!row.includes(`--user-data-dir=${userData}`)) continue;
        const pid = Number(row.trim().split(/\s+/, 1)[0]);
        if (pid && pid !== process.pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
      }
    }
    await Promise.race([app.close().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 3_000))]);
  };
  const errors: string[] = [];
  let page: Page;
  try {
    const isMain = (candidate: Page) => candidate.url().endsWith('/build/index.html');
    page = app.windows().find(isMain) ?? await app.waitForEvent('window', { predicate: isMain });
    page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
    await page.waitForLoadState('domcontentloaded');
    // Registered once the window is known: an init script added before Playwright has attached to the
    // window is not applied to it (seen with Electron 44 and Playwright 1.65).
    await app.context().addInitScript({ path: path.join(__dirname, 'page/mic.js') });
    // The window began loading before this process could reach it, so its first document ran without the
    // microphone and without the seed. Write the seed into the page that is there, then load once more.
    // Only where nothing was seeded yet: a restart must find what the app itself wrote.
    const storage = options.seed?.storage;
    if (storage) {
      await page.evaluate((entries) => {
        if (localStorage.getItem('e2e.seeded')) return;
        localStorage.clear();
        for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
        localStorage.setItem('e2e.seeded', '1');
      }, storage);
    }
    // Always, seed or not, restart or not: only a document loaded after the init script was registered has the microphone.
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    // Chromium writes a page's storage to disk in batches. A user's settings are long on disk when the app crashes;
    // a test's were seeded a moment ago, and a kill() soon after would lose them and restart into the setup wizard.
    // So what was seeded is written out now. Settings a test changes later through the app are not: a crash right
    // after such a change is the app's own behaviour to test.
    if (storage) await app.evaluate(({ session }) => session.defaultSession.flushStorageData());
    if (!(await page.evaluate(() => Boolean((navigator.mediaDevices as MediaDevices & { __e2eMic?: boolean }).__e2eMic)))) {
      throw new Error('The E2E microphone was not installed in the page.');
    }
  } catch (error) {
    // A half-started app would keep its user-data directory and its processes; the next test must not meet it.
    await kill();
    throw error;
  }
  return {
    app, page, userData, errors,
    // A clean quit; whatever is still there afterwards is swept by kill(), which is then a no-op for the rest.
    close: async () => { await app.close().catch(() => undefined); await kill(); },
    kill,
    answerSaveDialog: (filePath) => app.evaluate(({ dialog }, chosen) => {
      dialog.showSaveDialog = (async () => (chosen === null ? { canceled: true, filePath: '' } : { canceled: false, filePath: chosen })) as typeof dialog.showSaveDialog;
    }, filePath),
    answerOpenDialog: (filePaths) => app.evaluate(({ dialog }, chosen) => {
      dialog.showOpenDialog = (async () => (chosen === null ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: chosen })) as typeof dialog.showOpenDialog;
    }, filePaths),
  };
}

/**
 * Deletes what a profile keeps of a key or a sign-in: the page's storage (where the app keeps a key) and the
 * session's cookies. For the end of a spec that typed a real key or signed in, passed or failed. The history and
 * the recordings stay, to be looked at after a failure.
 */
export function forgetSecrets(userData: string): void {
  if (!isTestUserData(userData)) return;
  // The vault, its temporary file (a later launch would put it in place) and every file set aside.
  const vault = fs.existsSync(userData) ? fs.readdirSync(userData).filter((name) => name.startsWith('secrets.')) : [];
  for (const name of ['Local Storage', 'Session Storage', 'IndexedDB', 'Cookies', 'Cookies-journal', 'Network', ...vault]) {
    fs.rmSync(path.join(userData, name), { recursive: true, force: true });
  }
}

/** The Start / End session button. */
export const mainAction = (page: Page) => page.locator('[data-tour="main-action"]');
