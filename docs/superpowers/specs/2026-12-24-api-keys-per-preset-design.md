# API keys per session preset, in safer storage

Issue: kizuna-ai-lab/sokuji#985.

## 1. Intent

A user with two Google projects (one free, one paid with higher rate limits) has to replace the Gemini key by hand each
time they change presets. Each session preset must remember which key it uses, and switching the preset must switch the
key. On the way, keys leave plain `localStorage` on the desktop.

### Goals

- Several keys for one service; each preset uses one of them.
- The user can see which key is in use, by its first and last characters.
- Desktop: keys encrypted with the operating system's facility (`safeStorage`). Extension: keys stay in
  `chrome.storage.sync` and follow the user's Google account as today (the owner, 2026-12-24), out of reach of content
  scripts.
- Saved keys move by themselves.

### Not goals

- Names for keys. The masked key and the presets that use it tell them apart. Can be added to an entry later.
- Two keys of one service in one session (one per stage).
- An encrypted store in the extension. Tested on Chrome 151: the bytes of a non-extractable `CryptoKey` in IndexedDB are
  on disk in plain form, in the same profile folder, so it adds obfuscation only.
- Protection against code running in the app itself, or (Windows) against other programs of the same user.

### What would make this a failure

- A key is lost by the update.
- A preset silently runs on another key than the one it names: that can bill the wrong project.
- A key, whole or masked, in a log, telemetry, history, or a preset.

## 2. Approaches considered

1. **A reference in the preset, the key in a vault** (chosen; the owner: the key goes with the preset). Presets stay free
   of secrets, and a key used by several presets is stored once.
2. The key itself inside the preset. Presets are plain storage, so every preset would need encrypting, and a later preset
   export would leak keys.
3. A managed list of named keys, chosen per preset. More screens for the same result.
4. A key per stage. The issue offers it as an alternative to per preset; none of its three presets needs it.

## 3. The vault

One document, read once at launch and written whole:

```ts
interface KeyEntry {
  id: string;                             // crypto.randomUUID()
  place: string;                          // credentials.storedAt?.key ?? settings.key: 'gemini', 'openai', 'soniox', …
  values: Record<string, string>;         // by credential field, as `credentials.keys`
  with: Record<string, unknown>;          // the settings that go with it (§4): authMode, region
}
interface VaultDocument { version: 1; migrated: Record<string, string>; keys: KeyEntry[] }
//                                     ^ place -> id of the entry migration made; absent when there was nothing
```

`src/stores/keyStore.ts` owns the document; `src/services/vault/` has one backend per platform (and `localStorage` for a
development page). Changes are read-modify-write under a
Web Lock (`sokuji.secretVault`), as the presets do, because two extension panels share the storage. A document of an
unknown version, or a damaged one, is never written over.

### Desktop

- Main process, `electron/secret-vault.js`: `secrets.bin` in `userData`, mode 0600, written to a temporary file and
  renamed. Channels `secrets-read` and `secrets-write` in `INVOKE_CHANNELS`; both answer only the main window's own page.
- The **async** API (`encryptStringAsync`, `decryptStringAsync`): the sync one is deprecated and goes away in Electron 46.
  `shouldReEncrypt` is honoured by writing the document again.
- `secrets-read` answers `empty`, `ok` or `unreadable`, and the protection: `os`, or `none` when Linux's backend is
  `basic_text`. With `none` the Accounts page says that this computer has no keyring and the keys are not protected.
- `unreadable` (keychain locked or refused, another system account, another version, damaged): the page says so, naming
  the keychain only when the system would not decrypt the file (`secrets-read` answers `cause: 'system'`; a file that
  could not be read at all is `cause: 'file'`), and offers Try again, which also moves the plain keys that waited for the
  vault. When the system refused, it offers to restart the app instead: Chromium asks the keychain once a run, so a
  second ask in the same run gets the first answer. A key row whose place has a key chosen says the saved key cannot be
  read now, not that it needs a key; a link to the key leaves it closed, and opened it does not ask for one. Nothing is
  written over. When the user enters a key anyway, the new file is written first, the unreadable one is
  copied to `secrets.unreadable.bin` (`-2`, `-3`, … when there is one) while it stays in its place, and one rename
  replaces it. One that may not even be copied is moved there instead; if the app stops before the new file takes its
  place, the next read puts the new one there. A write that fails leaves the key shown and in use until the app closes or
  another preset is switched to; the page says it is not stored and offers Try again, which stores it, gives it to the
  preset it was entered for, and then moves the plain keys that waited; a write the system would not encrypt
  (`secrets-write` answers `cause: 'system'`) is said as the keychain's, with the restart. A step after a stored change
  that fails (the preset or the reference to the key) is said the same way until Try again does it; the plain keys are
  moved all the same.

### Extension

- `chrome.storage.sync`, one item per entry, `secrets.key.<id>`: an item holds 8 KB, and two computers that change
  different keys do not overwrite each other. `migrated` is kept per computer, in `local`.
- Presets are per computer and are not synced, so one computer cannot tell whether another's preset uses an entry:
  "unused" means on this computer. The confirmation of a removal says that it goes from the user's other computers too. Replacing an entry's values
  reaches them as well, which is what replacing a revoked key needs.
- `chrome.storage.onChanged` brings another computer's change into the loaded entries; one heard during a session is read
  when the session ends.
- `setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })` on `local` and `sync`, at the service worker's start and before
  the vault's first write. No content script reads either area today; the subtitle overlay iframe must be checked.

## 4. The reference

- `settings.<place>.keyId`, a string, `''` for none. It is a preset key, and in the extension a `LOCAL_AREA_KEYS` one:
  presets differ per computer, so a switch on one must not change the key in use on another. Never set on this computer,
  it takes the place's entry when there is exactly one; with several, the user chooses.
- Settings that only work with their key become preset keys too, out of `OTHER_PAGE_FIELDS`: `authMode` (Volcengine AST2,
  Palabra) and `soniox.region`. An entry records them in `with`, so choosing a key that another preset uses brings them.
- `ProviderEntry.credentials` keeps its shape, filled from the entry the reference names; everything that reads it is
  unchanged. `providerStore.reload()` must stop keeping the old credentials: it resolves the reference again. Readiness is
  already forgotten there, and the Soniox voice is already reconciled after a reload.
- A change belongs to the preset that was current when the user made it, also when another one is current by the time it is
  stored. While a Soniox key's region is being found, a switch drops the save and the text stays.
- The region or `authMode` that goes with a key is stored with the reference, after the vault; until then it is only shown.
- The region can be changed on its own in Session and audio. The key then reads as none, and its line offers the way back
  to its region.
- A reference that names no entry reads as no key: "Needs a key". Never another entry.

| Event | Result |
|---|---|
| New preset | The current references are part of the snapshot |
| The first key of a place is added | It goes into every preset whose reference there is empty or absent |
| Another key is entered | A new entry; the current reference moves to it. The other presets are unchanged; one that named none yet (absent, not `''`) first gets the key in use so far |
| A key is entered over the only one, with no preset | It takes the only one's place: a corrected key leaves no wrong one behind |
| An entry is replaced (Replace, on its row) | Its values change in place: every preset that names it follows. The row says which, before the change. One equal to another entry: the references move to that one and this entry goes |
| The key entered equals an entry of the place | That entry is used; none is added |
| Another preset's key is chosen | The reference and `with` are written; the current preset records them, and only then is the choice said as stored |
| A key is removed | Confirmed, naming the presets that use it; the entry goes, then references to it become `''` |
| A preset is deleted, or a reference moves | Entries stay until the user removes them, on both platforms: a key is saved on its own (the owner, 2026-12-24). One no preset names is listed as unused |
| A session is running | The keys are locked, as now |

## 5. Screens

Mock-ups: the Chinese page linked in the task.

- **Accounts title row**: the session preset control the other two pages have (the owner, 2026-12-24), so the page shows
  and edits the current preset's keys; choosing a key records it there. The rows do not name the preset. The sign-in and
  the local models are not in a preset. The page's description, "each service is filled in once", is reworded.
- **Accounts row**: state, masked key, then the setup guide link, which stays as it is.
- **Accounts row, open**: with one key and no preset, the field as today. Otherwise a radio list of the place's keys, each
  with the presets that use it, Replace and Remove, then a field for another key. A Soniox key's line also says its region.
  The field for one key has a Remove too, which asks first; emptying the field removes nothing.
- **Replace** fills in what is not secret (an address, an app id). A secret field is empty with the saved one's mask as its
  placeholder, and what is not typed over stays, so an address can be corrected alone. A service that no longer needs a
  key is removed and added again.
- **Preset names** are user text and can hold any separator, so they are never joined into a sentence: one chip each,
  cut with an ellipsis when long; two chips, then "+n" with all the names in its tooltip and accessible name. Replace
  and Remove show every name.
- A key is stored when the user presses Validate or Enter, no longer on each keystroke: a keystroke must not create
  entries. Until then the row's state speaks of the key in use. Typed text stays while the row is open; it goes when the one field
  becomes the list or the list the field (the first preset is made, say). A refused key is still kept and shown as refused, as now.
- **Session and audio**: the masked key beside the service's name on each own-key stage card.
- `SonioxKeyForm`, `ProviderPicker` and the setup wizard write through the same vault calls.
- **Mask**: 16 characters or more, the first 4 and the last 4; from 8, the last 2 only; shorter, dots only. The
  compatible service shows its address, then its key's mask. Services with several fields show their main secret's.

All new text in the 30 locales.

## 6. Migration

At launch, for each place that still has plain values (in the extension: that is not in `migrated`). A provider's entry
loads after its own place is moved; the launch, the preset list and a preset switch do not wait, because the system may
be asking the user about its keychain:

1. Read the old values as `readProvider` does now, `storedAt.fallbacks` included.
2. Write an entry with them and `migrated[place]`; read the document back and compare.
3. Only when equal: write `settings.<place>.keyId`, unless the user chose, entered or edited a key for the place in this
   launch, before the move or while it ran: that one stays in use, and the moved one is kept beside it. A step that fails
   after another change does not count as this one not stored.
4. Desktop: remove the old plain values, the fallbacks' too. Extension: the entry's id is
   `migrated-<place>`, so two computers that migrate make the same one; the old values stay for this version, so a
   computer that has not updated keeps its key, and the next version removes them. Removing a key in the app removes its
   `sync` copy at once.

Presets made before this (second pull request): once the vault is read, which the preset list does not wait for, one that
has no `keyId` for a place gets the entry `migrated[place]` names, with that entry's `with`; the current preset gets the
key in use. It needs no key of its own version, so it does not matter which
of the two pull requests a development build ran first.

Each step can run again: a launch cut short repeats what is missing. A failed step keeps the old values, reports once,
and this launch uses the old values. An older version of the app does not see migrated keys: a downgrade needs them
entered again.

Left as it is (the owner, 2026-12-24): on the desktop the app no longer reads or keeps the old plain values, but their
bytes can stay in the files under `Local Storage/leveldb` in the profile folder until LevelDB drops them on its own. They
were still there after several restarts on Linux and macOS. Removing the entries, or `localStorage.clear()`, does not
erase them; only having Chromium clear the whole store and writing the settings back does, and that is not worth its
risk: whoever can read those files could read the keys there before. A user who wants to be sure replaces the key at the
service.

## 7. Text to correct

- `docs/privacy-policy.html`: "stored locally" and "the browser's secure storage mechanisms" are not true of the
  extension: the keys sync with the Google account when Chrome sync is on.
- `setup.credentials.ownKeyDesc` ("stored on this device only"): the extension needs wording of its own that names Chrome sync.
- The website's `/privacy` page (kizuna-ai-lab/sokuji-backend) is checked against the new behaviour.

## 8. Delivery

Two pull requests on kizuna-ai-lab/sokuji, in one release:

1. **Storage**: vault, both backends, migration, `keyId` with one entry per place, locked-down areas, texts of §7.
2. **Presets**: references as preset keys, the events of §4, the screens of §5.

The first is complete alone: one key per service, as today.

## 9. Tests

- Unit: vault (both backends faked), migration cut short after every step, each event of §4, mask.
- `classified.test.ts` covers `keyId`; a test asserts that no preset value and no telemetry property holds a credential.
- Electron on Linux: a round trip over a restart, with a keyring and with `--password-store=basic`.
- macOS and Windows: update from the released version with saved keys; on macOS, whether the update asks for the keychain.
- Extension: two panels; content scripts refused; the subtitle overlay works; a second computer sees the synced keys and keeps its own choice.

## 10. Left to the builder

File layout, component split, exact wording, and how the lock is shared with the presets' lock (never take the two in
different orders).
