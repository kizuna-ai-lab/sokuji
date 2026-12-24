/**
 * The saved API keys (spec 2026-12-24 §3–4): the vault's document in memory, and which entry each place uses. The
 * provider store fills its credentials from here; nothing else reads a key.
 *
 * A change shows at once and is stored behind it: read, change, write, one at a time, under a lock the other open copies
 * of the app take too. What did not land stays for this launch and goes with the next change.
 */
import { create } from 'zustand';
import { describeCause, reportWarning } from '../lib/diagnostics/report';
import { EMPTY_VAULT, keyRef, type KeyEntry, type VaultDocument } from '../lib/keys/types';
import { persistSetting } from '../services/persistSetting';
import { ServiceFactory } from '../services/ServiceFactory';
import { RefusedBySystem, vaultBackend, type VaultBackend, type VaultProtection } from '../services/vault/backend';

export interface KeyStoreState {
  /** Unreadable: keys are stored that could not be read (a locked keychain); none is shown. */
  state: 'loading' | 'ok' | 'unreadable';
  /**
   * The system refused to decrypt the keys or to encrypt a change (its keychain locked or refused): it is asked again
   * only when the app starts again. Cleared by a change it encrypts.
   */
  refusedBySystem: boolean;
  protection: VaultProtection | null;
  document: VaultDocument;
  /** A change of the user's, or what follows it, could not be stored: it is lost when the app closes, unless a later try stores it. */
  unsaved: boolean;
  /** By place, the id of the entry in use, '' for none; absent until read. One that names no entry is no key, never another. */
  refs: Readonly<Record<string, string>>;
}

const INITIAL: KeyStoreState = { state: 'loading', refusedBySystem: false, protection: null, document: EMPTY_VAULT, unsaved: false, refs: {} };

export const useKeyStore = create<KeyStoreState>()(() => INITIAL);

type Change = (document: VaultDocument) => VaultDocument;
interface ChangeOptions {
  /** What has to follow once the change is stored, whichever try stored it; answers whether it did. Tried again with the next change. */
  after?(): Promise<boolean>;
  /** Nothing is lost when it is not stored: what it was made from is still kept elsewhere. */
  safe?: boolean;
}

/** The Web Locks name every open copy of the app takes to change the vault. Never held together with the presets' lock. */
const VAULT_LOCK = 'sokuji.secretVault';

const report = (what: string, error: unknown) =>
  reportWarning('KeyVault', `${what}: ${describeCause(error)}`, { dedupeKey: `vault:${what}` });

/** What belongs to one backend: another one (a test's) starts anew. */
let backend: VaultBackend | null = null;
let loading: Promise<void> | null = null;
/** The document as last read or written. */
let stored = EMPTY_VAULT;
/** Changes that have not landed, in order: shown, and written together. */
let pending: Array<ChangeOptions & { change: Change }> = [];
/** What still has to follow changes that were stored; of a safe one, nothing is lost when it does not. */
let following: Array<{ step: () => Promise<boolean>; safe: boolean }> = [];
let queue: Promise<unknown> = Promise.resolve();
const refLoads = new Map<string, Promise<string>>();
/** The places whose key was never chosen on this computer: the only entry there is, when there is one, is taken. */
const unchosen = new Set<string>();
/** A run keeps its keys: a change made elsewhere waits for its end. */
let locked = false;
let heardWhileLocked = false;
/** By place, the user's changes of its key (`refVersion`). */
const refChanges = new Map<string, number>();

function ownBackend(): VaultBackend {
  const now = vaultBackend();
  if (now !== backend) {
    backend = now;
    loading = null;
    stored = EMPTY_VAULT;
    pending = [];
    following = [];
    queue = Promise.resolve();
    refLoads.clear();
    unchosen.clear();
    refChanges.clear();
    heardWhileLocked = false;
    useKeyStore.setState(INITIAL);
    now.onChange?.(heardChange);
  }
  return now;
}

function serially<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

const show = () => useKeyStore.setState({ document: pending.reduce((document, { change }) => change(document), stored) });

/** Reads the vault and shows it, then takes the only entry of each place nothing was chosen for. */
async function readVault(): Promise<void> {
  const own = ownBackend();
  const read = await own.read();
  if (own !== backend) return;
  stored = read.state === 'ok' ? read.document : EMPTY_VAULT;
  // A file read that needed no decryption (none there) says nothing of a refusal.
  const refused = (read.state === 'unreadable' && read.bySystem === true) || (read.state === 'ok' && useKeyStore.getState().refusedBySystem);
  useKeyStore.setState({ state: read.state, refusedBySystem: refused, ...(read.state === 'ok' ? { protection: read.protection } : {}) });
  show();
  for (const place of [...unchosen]) await takeOnlyEntry(place);
}

/** The vault is read, once; a later call waits for the first. */
export function loadVault(): Promise<void> {
  ownBackend();
  loading ??= serially(readVault);
  return loading;
}

/** Reads again a vault that could not be read. */
export function retryVault(): Promise<void> {
  ownBackend();
  loading = serially(readVault);
  return loading;
}

function heardChange(): void {
  if (locked) { heardWhileLocked = true; return; }
  // Not read yet: the first read has it.
  if (loading) void serially(readVault);
}

/** A run is on (true) or over: what another computer changed meanwhile is read at its end. */
export function setKeysLocked(now: boolean): void {
  locked = now;
  if (!locked && heardWhileLocked) {
    heardWhileLocked = false;
    heardChange();
  }
}

export function entriesOf(place: string, document = useKeyStore.getState().document): readonly KeyEntry[] {
  return document.keys.filter((k) => k.place === place);
}

/** The entry a place uses: the one its reference names, or none. */
export function entryOf(place: string, state: Pick<KeyStoreState, 'document' | 'refs'> = useKeyStore.getState()): KeyEntry | null {
  const id = state.refs[place];
  return (id && entriesOf(place, state.document).find((k) => k.id === id)) || null;
}

/**
 * By place, how often the user chose, entered or edited its key in this launch (`noteKeyChange`): a step that waited
 * tells by it that the user acted. A key read, taken as the only one there is, or moved from the plain settings is not
 * counted.
 */
export const refVersion = (place: string): number => {
  ownBackend();
  return refChanges.get(place) ?? 0;
};
/** The user changed the key of a place (`refVersion`), its entry in use the same or not. */
export const noteKeyChange = (place: string): void => { refChanges.set(place, refVersion(place) + 1); };

/** Shows an entry in use without storing the choice: one that did not reach the vault yet. */
export const showRef = (place: string, id: string): void => {
  useKeyStore.setState((s) => ({ refs: { ...s.refs, [place]: id } }));
};

async function takeOnlyEntry(place: string): Promise<string> {
  const entries = useKeyStore.getState().state === 'ok' ? entriesOf(place) : [];
  // Chosen since it was found unchosen (`readVault` takes one place after another): that stays.
  if (!unchosen.has(place) || entries.length !== 1) return '';
  await setRef(place, entries[0].id);
  return entries[0].id;
}

/** Which entry a place uses, read once: as chosen; never chosen here, the only one there is, which is then the choice. Call after `loadVault`. */
export function loadRef(place: string): Promise<string> {
  ownBackend();
  let load = refLoads.get(place);
  if (!load) {
    load = (async () => {
      let raw: unknown;
      try {
        raw = await ServiceFactory.getSettingsService().getSetting<unknown>(keyRef(place), undefined, { strict: true });
      } catch (error) {
        // Not known which one: none, rather than one the user may not have chosen.
        report('Could not read which key is in use', error);
        raw = '';
      }
      // Chosen meanwhile: that is newer.
      const chosen = useKeyStore.getState().refs[place];
      if (chosen !== undefined) return chosen;
      if (raw !== undefined && raw !== null) {
        showRef(place, String(raw));
        return String(raw);
      }
      unchosen.add(place);
      showRef(place, '');
      return takeOnlyEntry(place);
    })();
    refLoads.set(place, load);
  }
  return load;
}

/**
 * A session preset was applied: the reference of every place read so far is read again. Strict: a read that fails
 * rejects. Answers what to call for the references as read, without those chosen meanwhile, which are newer; nothing is
 * shown before `showRefs`.
 */
export async function readRefsAgain(): Promise<() => Record<string, string>> {
  ownBackend();
  const places = [...refLoads.keys()];
  await Promise.all(refLoads.values());
  const before = useKeyStore.getState().refs;
  const service = ServiceFactory.getSettingsService();
  const raw = await Promise.all(places.map((place) => service.getSetting<unknown>(keyRef(place), undefined, { strict: true })));
  return () => {
    const now = useKeyStore.getState().refs;
    return Object.fromEntries(places.flatMap((place, i) =>
      (raw[i] === undefined || raw[i] === null || now[place] !== before[place] ? [] : [[place, String(raw[i])]])));
  };
}

/** Shows references read from storage. */
export function showRefs(refs: Readonly<Record<string, string>>): void {
  const shown = useKeyStore.getState().refs;
  for (const [place, id] of Object.entries(refs)) {
    unchosen.delete(place);
    // Another key named by the preset switched to: the user's choice, made through it.
    if (shown[place] !== id) noteKeyChange(place);
  }
  useKeyStore.setState((s) => ({ refs: { ...s.refs, ...refs } }));
}

/** Has a place use another entry ('' for none), at once; answers whether that was stored. */
export function setRef(place: string, id: string): Promise<boolean> {
  ownBackend();
  unchosen.delete(place);
  showRef(place, id);
  return persistSetting(keyRef(place), id);
}

/** Every change that has not landed, written over what is stored now. */
async function land(): Promise<boolean> {
  if (pending.length === 0) return follow();
  const own = ownBackend();
  const batch = [...pending];
  try {
    const write = async () => {
      const read = await own.read();
      const unreadable = read.state === 'unreadable';
      // Only what the page shows as unreadable is replaced: the user entered a key all the same.
      if (unreadable && useKeyStore.getState().state !== 'unreadable') throw new Error('the stored keys could not be read');
      const before = unreadable ? EMPTY_VAULT : read.document;
      const next = batch.reduce((document, { change }) => change(document), before);
      await own.write(next, before, unreadable ? { replaceUnreadable: true } : undefined);
      if (own === backend) stored = next;
    };
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    await (locks ? locks.request(VAULT_LOCK, write) : write());
  } catch (error) {
    report('Could not store the keys', error);
    if (own === backend) {
      useKeyStore.setState((s) => ({ unsaved: [...pending, ...following].some((p) => !p.safe), refusedBySystem: s.refusedBySystem || error instanceof RefusedBySystem }));
    }
    return false;
  }
  if (own !== backend) return true;
  pending = pending.slice(batch.length);
  following.push(...batch.flatMap((p) => (p.after ? [{ step: p.after, safe: p.safe === true }] : [])));
  useKeyStore.setState({ unsaved: false, refusedBySystem: false });
  if (useKeyStore.getState().state !== 'ok') await readVault();
  else show();
  return follow();
}

/**
 * Does what has to follow the changes stored so far. What fails is tried again with the next change or Try again, and
 * until then the change is told as not stored: its reference may be what is lost.
 */
async function follow(): Promise<boolean> {
  const steps = following;
  following = [];
  const failed: typeof steps = [];
  for (const step of steps) if (!await step.step()) failed.push(step);
  following = [...failed, ...following];
  useKeyStore.setState({ unsaved: [...pending, ...following].some((p) => !p.safe) });
  return failed.length === 0;
}

/** Changes the vault: shown at once; answers whether it was stored. */
export function changeVault(change: Change, options: ChangeOptions = {}): Promise<boolean> {
  ownBackend();
  pending.push({ ...options, change });
  show();
  return serially(land);
}

/** Does what follows no change of the vault as what follows one: told until it is done, and tried again. */
export function followUp(step: () => Promise<boolean>): Promise<boolean> {
  ownBackend();
  return serially(() => { following.push({ step, safe: false }); return follow(); });
}

/** Whether a change has not landed: then what is shown is not all stored. */
export const hasUnlanded = (): boolean => { ownBackend(); return pending.length > 0; };

/** Writes again what did not land; answers whether nothing is left. */
export function landVault(): Promise<boolean> {
  ownBackend();
  return serially(land);
}
