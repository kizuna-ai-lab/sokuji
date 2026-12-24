# API keys, part 2: a key per preset. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A service can have several saved keys, each session preset uses the one chosen for it, and the user sees which
by its first and last characters.

**Architecture:** The reference `settings.<place>.keyId` of part 1 becomes a preset key, so the presets record and
switch it with no code of their own. One module, `src/app/apiKeys.ts`, holds the actions on keys (add, choose, replace,
remove) across the vault, the provider settings and the presets; every screen goes through it.

**Tech Stack:** React 18, zustand, TypeScript, Vitest + Testing Library, SCSS, i18next (30 catalogs).

**Spec:** `docs/superpowers/specs/2026-12-24-api-keys-per-preset-design.md` (§4, §5, last part of §6). Needs part 1
(`2026-12-24-api-keys-1-storage.md`) merged or as its base.

## Global Constraints

- All of part 1's constraints. A preset holds an entry's id, never a value, a mask or a part of a key.
- "Used by" is computed from the presets, never stored. The current preset's reference is the live one
  (`useKeyStore.refs`): the recorder writes 300 ms late.
- Keys cannot be changed while a session runs or a preset is being applied.
- Unused entries stay until the user removes them, on both platforms.
- Mask: 16 characters or more, first 4 … last 4; 8 to 15, last 2 only; fewer, dots only.
- Preset names are never joined into a sentence: one chip each, at most two then "+n"; Replace and Remove list every name.
- The setup guide link stays in the row's state line.
- Never hold the vault's lock and the presets' lock together: finish one change, then make the other.

## Review Focus

- A preset names a key that another window or computer removed: "Needs a key", and the others still switch (Tasks 2, 3).
- Pasting a key that is already saved, with spaces or a line break around it: the saved one is used (Task 2).
- A preset name with commas, 60 % wider text or right-to-left script beside the chips: still readable (Task 4).
- Switching to a preset whose Soniox key is of another region: region, key and voice agree (Task 2).
- Leaving the field with a key typed but not validated: nothing is stored, and the text stays while the row is open (Task 4).

## From part 1's review

- An entry's `with` is as it was when the entry was made: changing `authMode` or the Soniox region on its own must update
  the entry in use too (Task 2).
- Clearing a field and pasting makes a new id, so another computer that names the old one shows no key. Saving on
  confirmation (Task 3) ends that; check it.
- Extension: a key typed on a computer that has not updated, after another one migrated, is not taken over when it
  updates. Offer it as a second entry if that can be told apart from an older copy.

---

### Task 1: The reference is part of a preset

**Files:**
- Modify: `src/lib/presets/keys.ts`, `src/lib/presets/store.ts`, `src/stores/providerStore.ts` (`reload`), `src/lib/presets/classified.test.ts`
- Test: `src/lib/presets/store.test.ts`, `src/stores/providerStore.test.ts`

**Interfaces**
- Consumes: part 1's `placeOf`, `keyRef`, `loadRef`, `useKeyStore`, `migrateAll`; `boundSettings`.
- Produces, in `src/lib/presets/store.ts`:

```ts
/** Changes the stored values of the presets, after every write heard so far is recorded. The same values back change nothing. */
export function editPresetValues(change: (values: Readonly<Record<string, unknown>>, presetId: string) => Record<string, unknown>): Promise<PresetResult>;
```

`presetKeys()` gains `keyRef(place)` for each place of an own-key provider, without a fallback (a preset made while no key
was ever chosen names none, which is not "none on purpose"); `authMode` of
`volcengine_ast2` and `palabraai` and `region` of `soniox` leave `OTHER_PAGE_FIELDS`. `providerStore.reload()` reads the
references again and puts settings and credentials of a provider in one step, so no check sees one without the other.
`usePresetStore.load()` does not wait for the vault, because the system may be asking the user about its keychain. Once
`migrateAll(PROVIDERS)` is done, each preset with no `keyRef(place)` value is given the entry `migrated[place]` names and
that entry's `with` (as `settings.<p.settings.key>.<field>`, only where the preset has none; a field the entry lacks is
the provider's default). The current preset gets the key in use. A list that changes nothing
is not written.

- [ ] **Step 1: Write the failing tests**

```ts
it('records and switches the key', async () => {
  // preset A on k1; create B; choose k2; switch to A
  expect(entry('gemini').credentials.apiKey).toBe('one');
  await store.switchTo(b, 'settings');
  expect(entry('gemini').credentials.apiKey).toBe('two');
  expect(entry('gemini_text').credentials.apiKey).toBe('two');
});
it('puts region and key of Soniox in one step');         // no store state in between has one of them only
it('gives presets made before the migrated key and its region');
it('leaves a preset that already names a key, or names none on purpose (\'\')');
it('does not write the list when every preset has its references');
it('a preset with a removed key reads as no key');
// classified.test.ts: isPresetKey(keyRef(place)) true for every place; no preset value of a seeded store contains a seeded key
```

- [ ] **Step 2:** `npx vitest run src/lib/presets src/stores/providerStore.test.ts` → FAIL
- [ ] **Step 3:** Implement; move the three fields to `INCLUDED` in `classified.test.ts`.
- [ ] **Step 4:** Same command → PASS
- [ ] **Step 5:** Commit `feat(presets): a preset remembers which key it uses`

### Task 2: Actions on keys

**Files:**
- Create: `src/app/apiKeys.ts`, `src/app/apiKeys.test.ts`, `src/lib/keys/mask.ts`, `src/lib/keys/mask.test.ts`

**Interfaces — Produces:**

```ts
// src/lib/keys/mask.ts
export function maskKey(value: string): string;               // 'AIza…x7Kp' | '…7K' | '•••'
/** The entry's line: its main secret masked; the compatible service's address first. */
export function entryLabel(p: AnyProvider, entry: KeyEntry): string;
// src/app/apiKeys.ts
export type KeyResult = 'done' | 'locked' | 'declined' | 'failed';   // 'declined': the user kept the Soniox region
export interface KeyInput { values: Record<string, string>; with?: Record<string, unknown> }
export function addKey(p: AnyProvider, input: KeyInput): Promise<KeyResult>;
/** The one field: replaces the only key while there is no preset, else adds another. */
export function saveKey(p: AnyProvider, input: KeyInput): Promise<KeyResult>;
export function isOnlyKey(place: string, presets: readonly unknown[], keys: Pick<KeyStoreState, 'document' | 'refs'>): boolean;
export function chooseKey(p: AnyProvider, id: string): Promise<KeyResult>;
export function replaceKey(p: AnyProvider, id: string, input: KeyInput): Promise<KeyResult>;
export function removeKey(p: AnyProvider, id: string): Promise<KeyResult>;
export function presetsUsing(place: string, id: string, state: Pick<PresetStore, 'presets' | 'current'>, refs: KeyStoreState['refs']): readonly SessionPreset[];
```

The main secret is the first `secret` field that `fields(settings with entry.with)` shows and has a value. Values are
trimmed. `locked` when `currentRunPhase() !== 'idle'`, the preset store is `busy` or the vault is not read yet, asked again
after each await that precedes a write.

Every action shows its result at once and stores it in one order: the vault, then the presets, then the reference (as the
vault change's `after`). A key that could not be stored is in use until the app closes and is named nowhere that lasts;
the action answers `failed`. The settings that go with a key are stored with the reference (`providerStore.storeSettings`).
A change belongs to the preset it was made in: that one gets it once stored, whichever is current by then, unless a newer
choice was made there. A key that is shown but not stored yet is stored before anything names it. Before the reference moves, presets that name no key yet get the one in use so far.

- `chooseKey`: writes the reference and the entry's `with` (through `providerStore.changeWithKey`), shown in one step; the recorder does the rest.
- `addKey`: an equal entry of the place (`sameValues`) is chosen; else a new one is made and chosen. When the place had no
  entry before, `editPresetValues` gives it to every preset whose reference is empty or absent.
- `replaceKey`: values and `with` change in place, and `with` is written to the settings and to every preset that names
  the entry. When equal to another entry, every reference moves to that one, then this entry goes.
- `removeKey`: the entry goes, then the live reference and the presets' become `''`. A reference to an entry that is gone reads as none meanwhile.
- A change of the Soniox region here goes through `requestRegionChange`, so the voice is asked about as today; declined,
  nothing is stored. Its `apply` step puts the region and the key in effect together, and only then is the voice checked.

- [ ] **Step 1: Write the failing tests:** one per row of the spec's §4 table, by name, and:

```ts
expect(maskKey('AIzaSyA-1234567x7Kp')).toBe('AIza…x7Kp');
expect(maskKey('12345678')).toBe('…78');
expect(maskKey('1234567')).toBe('•••');
it('uses the saved key when the same is pasted with spaces around it');
it('gives a second key to the current preset only');
it('gives the first key to a preset with none, and not to one that names a removed key'); // '' yes; an id, no
it('replacing with another saved key joins the two');
it('does nothing once a session started while it waited');
it('a failed vault write leaves the stored references and presets as they were');
```

- [ ] **Step 2:** `npx vitest run src/app/apiKeys.test.ts src/lib/keys` → FAIL
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command → PASS
- [ ] **Step 5:** Commit `feat(keys): add, choose, replace and remove keys`

### Task 3: Every form saves through them

**Files:**
- Modify: `src/components/providers/CredentialForm.tsx`, `src/components/providers/ProviderPicker.tsx`, `src/components/SettingsPage/SonioxKeyForm.tsx`, `src/components/SetupWizard/useApplySetup.ts`, `src/stores/providerStore.ts` (drop `setCredential`)
- Test: their existing test files

**Interfaces — Produces:** `CredentialForm` keeps its own draft and calls
`onSave(input: KeyInput): Promise<KeyResult>` on Validate or Enter, instead of `onChange` per keystroke and `onCheck`;
its choice (`authMode`) is part of the draft. `SonioxKeyForm` takes `onSave` too, with `values` of one region's field and
`with: { region }`; its rule for which region accepts the key stays.

After `done` the form checks readiness and reports `api_key_validated` as today. A refused key is kept and shown as
refused; a declined region question stores nothing and keeps the text. The wizard and `ProviderPicker` (the development preview's) call
`saveKey` with the shown fields, the draft over the saved values, and Finish fails with
`SetupPersistError` unless it answers `done`; no field filled in means no call.

- [ ] **Step 1: Write the failing tests:** typing stores nothing; Enter and Validate store once; a refused key is kept; the authentication choice is stored with the key and not before; Soniox's key found in another region stores key and region together; the wizard's second run with an unchanged key adds no entry; Finish fails when the vault does.
- [ ] **Step 2:** `npx vitest run src/components/providers src/components/SettingsPage src/components/SetupWizard` → FAIL
- [ ] **Step 3:** Implement; replace `setCredential` in tests by `saveTestKey` (`src/stores/keyStore.testing.ts`) or a seeded vault.
- [ ] **Step 4:** Same command, `npx tsc --noEmit` → PASS
- [ ] **Step 5:** Commit `feat(keys): store a key when it is confirmed`

### Task 4: The Accounts page

**Files:**
- Create: `src/components/SettingsPage/KeyList.tsx`, `KeyList.scss`, `KeyList.test.tsx`, `PresetChips.tsx` (same folder)
- Modify: `src/components/SettingsPage/SettingsPage.tsx` (title row, `INTROS.accounts`), `AccountsCategory.tsx`, `src/locales/*/translation.json`

**Interfaces**
- Consumes: Task 2's actions, `entriesOf`, `entryLabel`, `presetsUsing`.
- Produces: `KeyList({ provider, name, disabled, detail?, switchTo?, renderForm, formRemoves?, onCheck })`, where
  `renderForm(form: KeyForm): ReactNode` and `KeyForm = { kind: 'inUse' | 'another' | 'replace'; entry?; disabled; onSave; onRemove?; onCheck }`;
  `detail(entry)` is what else tells a key apart (a Soniox key's region); `switchTo(entry)` names the way back to it; `PresetChips({ names, max }: { names: readonly string[]; max?: number })`, `max` absent: all.

- `PresetTitleControl` shows in the title row of Accounts too.
- Row: state, mask of the key in use, setup guide link.
- Open, with one key and no preset: the form as today, with a Remove that asks first. Else a radio group of the place's keys, each with its chips
  (or "Not used"), Replace and Remove, then the form titled "Another key".
- Replace opens the form in that key's row, under the names of every preset that uses it, with what is not secret (an address, an app id) filled in and the secret empty, its mask as the placeholder; what is not typed over stays. Remove confirms with the same
  names; in the extension it adds that the key also goes from the user's other computers.

Copy (en), keys under `settingsPage.accounts.keys`:
`unused` "Not used" · `replace` "Replace" · `remove` "Remove" · `another` "Another key" · `usedBy` "Used by" ·
`replaceNote` "These presets will use the new key:" · `removeNote` "These presets will need a key:" ·
`removeSynced` "It is also removed from your other computers." · `more` "+{{count}}" ·
`replaceFor` "Replace {{key}}" · `removeFor` "Remove {{key}}" (accessible names).
`settingsPage.intro.accounts`: "The keys and accounts of each service. With session presets, each preset uses the key chosen here; what a service does is chosen in \"Session and audio\"."

- [ ] **Step 1: Write the failing tests**

```tsx
it('shows the plain form with one key and no preset');
it('lists the keys as radios and choosing one calls chooseKey');
it('shows two chips, then +2 with every name in its accessible name', () => {
  render(<PresetChips names={['a、b', 'c', 'd', 'e']} max={2} />);
  expect(screen.getByLabelText('a、b, c, d, e')).toHaveTextContent('+2');
});
it('names every preset before replacing and removing');
it('marks a key no preset uses');
it('keeps the setup guide link beside the mask');
it('keeps typed text while the row is open, and stores nothing on leaving');
it('locks everything during a session and while a preset is applied');
it('never renders a whole key');
```

- [ ] **Step 2:** `npx vitest run src/components/SettingsPage src/locales` → FAIL
- [ ] **Step 3:** Implement, after the mock-ups linked in the task; all 30 catalogs.
- [ ] **Step 4:** Same command → PASS
- [ ] **Step 5:** Commit `feat(settings): choose, replace and remove keys per preset`

### Task 5: Session and audio

**Files:** Modify `src/components/SettingsPage/LineUpCategory.tsx`, its SCSS and its test.

`ProviderOptionModel.usedKey` carries the label; `LineUpCategory` shows it in the select, for every service with a key in use.

- [ ] **Step 1: Failing tests:** an own-key stage card, and the Notes card, show `entryLabel` of the key in use beside the
  service's name; a hosted, local or online service, and one without a key, show none; switching presets changes it.
- [ ] **Step 2:** `npx vitest run src/components/SettingsPage/LineUpCategory` → FAIL
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command → PASS
- [ ] **Step 5:** Commit `feat(lineup): show which key a stage uses`

### Task 6: Checks in the real app

**Files:** Create `e2e/specs/key-presets.spec.ts` and `e2e/support/keys.ts` (shared with `key-vault.spec.ts`, which presses Enter now).

- [ ] **Step 1:** e2e with the OpenAI stand-in: two presets on two keys, switch, and the request carries the right key each
  time; relaunch keeps the choice; removing one key makes its preset ask for a key, and the other still works.
- [ ] **Step 2:** `npm run e2e:build`, then `npm run e2e -- key-vault key-presets text-model-line-up` → PASS
- [ ] **Step 3:** Screenshots of the page in Chinese, English, German and Arabic, light and dark, at the narrow width of the side panel; compare with the mock-ups.
- [ ] **Step 4:** Extension: two computers' profiles share the keys and keep their own choice; removing one removes it from both.
- [ ] **Step 5:** `npx tsc --noEmit`, four test shards at once, commit `test(e2e): a key per preset`

---

## As built

The tasks above are kept in step with the code. What changed on the way, and why:

- The preset list does not wait for the vault: the system may be asking the user about its keychain. Older presets get
  their keys once it is read.
- The vault is written before any reference or preset, on removal too: a change that was not stored then leaves everything
  as it was at the next launch, the region and the authentication choice too.
- One field, one key, no preset: a key entered there replaces the one before. Otherwise a corrected typing error would
  have left the wrong key in the list.
- An authentication choice changed on its own goes through the same actions with the same key, which keeps the entry's
  `with` true (from part 1's review). The region drop-down in Session and audio changes the setting alone: a Soniox key
  works in one region only, so the entry keeps its own and its line offers the way back. Emptying a field no longer removes a key or makes a new id (from the same).
- While another key is typed, the row's state stays that of the key in use; before, every keystroke was stored and made it
  "not verified".
- The texts that spoke of "these two pages" with session presets no longer count them.
- After the review of the whole branch: a change stays with the preset it was made in; a key that was not stored is stored
  before anything names it or its plain copy goes; region and authentication are stored after the vault; the way back to
  a key's region; Replace keeps a secret that is not typed over.
- Left as they are: a long right-to-left preset name is cut at its beginning in a left-to-right window; typed text goes when
  the row changes between the one field and the list; in the extension, a key typed on a computer that has not updated, after another one migrated, is not
  taken over when it updates; an older Soniox entry whose key is in another region's field has to be replaced to be used
  from the list; when the vault is first read by Try again, older presets get their keys at the next launch and use the
  key in use until then.
- From part 1's reviews: a key the user names, adds, chooses or replaces in use (`take`), and a preset switched to that
  names another key (`showRefs`), count as the user's choice (`noteKeyChange`, `refVersion`), so a key that Try again
  moves later in the launch is stored but not put in use over it. One saved while the move still reads the old values
  lands before the move's own change, so its being stored first does not keep it in use.
- From the review of the presets' part: when the presets cannot be written, the key in use is not stored either, so a
  preset that names no key keeps the one it used; a step after a choice that fails, with no change of the vault too, is
  said as not stored and done by Try again; Find models asks with the address and key typed, which are not stored for
  that; a Soniox key put in place of another keeps that one's region when Soniox cannot be asked.
- From its second review: a choice is done once the current preset has recorded it too; until then it is said as not
  stored. After a save that was not stored, the form's button stores again before it checks. The region a replaced Soniox
  key keeps is that of the field the key is in, as a moved key may have no region of its own.
- From part 1's check on macOS: while the saved keys cannot be read, a row whose key is chosen says it can't be read now
  and its button is View; a link to the key leaves it closed, and opened by the user it shows the one empty field, as a
  row with no keys does, without asking for a key, until the keys are read.
- Checked in the real app on Linux: the three e2e specs, the pages in Chinese, English, German and Arabic, light and dark,
  1200 and 380 px wide. The built extension in Chromium, two profiles, the synced items carried over by hand: both have the
  keys, each keeps its own choice, a key removed on one is gone on the other, which then needs a key.
