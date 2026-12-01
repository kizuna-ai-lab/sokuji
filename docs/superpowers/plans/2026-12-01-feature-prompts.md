# Feature Prompts in the Desktop App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put live notes, importing a recording, notes in History and the mobile beta in front of the desktop users who can use them, through one launch-limited set of prompts, plus the three fixes that make the prompts' buttons work.

**Architecture:** Pure rules in `src/lib/prompts/` (the version-file reader, the per-feature "can use" rules, the coordinator) feed one Zustand store, `useFeaturePrompts`, which holds the persisted flags, this launch's one proactive slot and the facts every surface reads. `PromptHost` (mounted in `MainLayout`) gathers the app's state into the store; each surface (card, idle hint, saved row, History dot and tip, record hint, beta dialog) only reads the store and calls its actions.

**Tech Stack:** Electron + React 19 + TypeScript, Zustand, i18next (30 catalogs), Vitest + Testing Library, Playwright (Electron) e2e.

**Spec:** `docs/superpowers/specs/2026-12-01-feature-prompts-design.md` (binding; the Chinese copy below is the owner's translation of its strings).

## Global Constraints

- Desktop only: every prompt renders only when `isElectron()`; nothing under `extension/` changes.
- Kizuna AI content (the beta row, ⑤, ⑥, a "Sign In" for Kizuna AI notes) only when `isKizunaAIEnabled()`.
- One proactive prompt per launch, in the order ① → ② → ⑥ → ④-dot; the first one shown keeps the slot after it is dismissed or used. ③ and ⑦ are not proactive and never take the slot.
- No prompt that draws on the screen (①, ②, ⑥) is taken or shown during a session (`currentRunPhase() !== 'idle'`); ① waits for the next idle moment instead of giving the slot away. The ④ dot only marks a button and needs no idle moment. Nothing covers or scrolls the conversation.
- Nothing turns a feature on without the existing explanation and confirmation (`NotesConsent`, Task 3) on its first use.
- A button works for the user who sees it, or is not shown: labels and items follow the can-use rules (Task 1).
- Every prompt ends on use or on dismissal and its end persists.
- Storage: exactly these `SettingsService` keys, read with `ServiceFactory.getSettingsService().getSetting`, written with `persistSetting`, never `localStorage`: `prompts.firstSeenVersion`, `prompts.batchSeen`, `prompts.liveNotesIdleDismissed`, `prompts.savedRowCount`, `prompts.savedRowDismissed`, `prompts.historyVisited`, `prompts.historyTipDismissed`, `prompts.betaPlatformsDismissed` (a sorted list such as `['android','ios']`), `prompts.recordHintDismissed`.
- The batch id is the constant `FEATURE_BATCH = 'try-features-1'` (not valid JSON on purpose, so the store reads it back as a string); patch releases keep it.
- Version file: `${getBackendUrl()}/mobile/version.json`, fetched once per launch and only when `isKizunaAIEnabled()`, 5 s timeout; any failure counts as "none open". iOS is open when `ios.testflight.join` is an https URL on `testflight.apple.com`; Android when `android.playTest.group` (https, `groups.google.com`) and `android.playTest.join` (https, `play.google.com`) are both present. No tester counts anywhere.
- The join page and its QR code: `https://sokuji.kizuna.ai/download#mobile`.
- "See all updates": `https://github.com/kizuna-ai-lab/sokuji/releases/tag/v<version>`, through `openExternalUrl`.
- Analytics: only the typed `AnalyticsEvents` of Task 2, sent with `appTrack`; never text, record ids or links.
- i18n: every user-facing string through `t()` with its English as `defaultValue`. A task that adds a key adds it to all 30 catalogs in the same commit: `en` and `zh_CN` exactly as in the Copy table below, the other 28 translated by the implementer with the same meaning. Chinese addresses the user as 你, never 您 (`chineseInformalYou.test.ts`). `npx vitest run src/locales` passes after every task.
- No internal machine or agent names in any repository text (code, comments, commits).
- Failures are recorded with `reportWarning` / `reportError`, never `console.warn` / `console.error`.

### Copy (keys, English, 简体中文)

Reused keys, unchanged: `common.signIn`, `common.close`, `common.dismiss`, `history.file.import`, `history.gotIt`, `history.notesFailure.sign-in`, `settingsPage.lineup.notes{Kizuna,OpenAi,Gemini,Compatible}Line`.

| Key | English | 简体中文 |
|---|---|---|
| `notices.saved_to_history` | Saved to History: you can view the transcript and write notes. | 已保存到历史：可查看转写并写纪要。 |
| `notices.saved_to_history_audio` | Saved to History: you can play it back, view the transcript and write notes. | 已保存到历史：可回放、查看转写并写纪要。 |
| `prompts.savedRow.open` | Open this record | 打开这条记录 |
| `prompts.historyDot` | History — open it to write notes or import a recording | 历史 — 打开即可写纪要或导入录音 |
| `prompts.historyTip` | Open a record to write notes, or import a recording you already have. | 打开一条记录即可写纪要，也可以导入已有的录音。 |
| `prompts.recordHint` | Misheard a word? Select it to fix it everywhere and add it to the word list; speakers can be merged from the side panel. | 听错了某个词？选中它即可全局修正，并加入词表；说话人可以在侧边栏合并。 |
| `prompts.liveNotesIdle.text` | About to meet? Turn on live notes and the key points, decisions and to-dos are noted as you talk. | 马上要开会？打开实时纪要，你说话时就会自动记下要点、决定和待办事项。 |
| `prompts.liveNotesIdle.turnOn` | Turn on live notes | 打开实时纪要 |
| `prompts.card.title` | Try these features | 试试这些功能 |
| `prompts.card.subtitle` | Reopen any time in Settings → General · Sokuji {{version}} | 随时可在 设置 → 通用 中重新打开 · Sokuji {{version}} |
| `prompts.card.liveNotes` | Live notes. While you meet, the right side notes the key points, decisions and to-dos; they're saved to History afterwards. | 实时纪要。开会时，右侧会记下要点、决定和待办事项；会后保存到历史。 |
| `prompts.card.setUpLiveNotes` | Set up live notes | 设置实时纪要 |
| `prompts.card.import` | Import a recording. Turn a recording or video you already have into text, then write notes. | 导入录音。把你已有的录音或视频转成文字，再写纪要。 |
| `prompts.importNeeds` | What import needs | 导入需要什么 |
| `prompts.card.seeAll` | See all updates | 查看全部更新 |
| `prompts.reopen.name` | Feature introductions | 功能介绍 |
| `prompts.reopen.line` | See the “Try these features” card again. | 再看一次“试试这些功能”卡片。 |
| `prompts.reopen.show` | Show | 查看 |
| `prompts.card.beta` | Sokuji on your phone (beta). Open on {{platforms}}. Kizuna AI hosted service only. | 手机上的 Sokuji（测试版）。已开放：{{platforms}}。仅限 Kizuna AI 托管服务。 |
| `prompts.beta.howToJoin` | How to join | 如何加入 |
| `prompts.beta.title` | Sokuji on your phone (beta) | 手机上的 Sokuji（测试版） |
| `prompts.beta.line` | Scan with your phone to open the join page. Kizuna AI hosted service only; sign in with the same account. | 用手机扫码打开加入页面。仅限 Kizuna AI 托管服务；请使用同一个账号登录。 |
| `prompts.beta.qr` | QR code of the join page | 加入页面的二维码 |
| `prompts.beta.iosSteps` | 1. Install TestFlight from the App Store. 2. Open the invite link and follow the prompts. | 1. 在 App Store 安装 TestFlight。2. 打开邀请链接，按提示操作。 |
| `prompts.beta.androidSteps` | 1. Join the testers' Google group. 2. Open the testing link, follow the page to become a tester, then install from Google Play. | 1. 加入测试人员的 Google 群组。2. 打开测试链接，按页面提示成为测试者，然后从 Google Play 安装。 |
| `prompts.beta.androidNeeds` | Needs a Google account | 需要 Google 账号 |
| `prompts.beta.copy` | Copy link | 复制链接 |
| `prompts.beta.copied` | Copied | 已复制 |
| `prompts.betaHint` | Sokuji for {{platforms}} is open for testing (Kizuna AI hosted service only). | Sokuji 的 {{platforms}} 版已开放测试（仅限 Kizuna AI 托管服务）。 |
| `prompts.platforms.ios` | iPhone | iPhone |
| `prompts.platforms.android` | Android | Android |
| `prompts.platforms.both` | iPhone and Android | iPhone 和 Android |

## Review Focus

1. A session started by another route while ① is open (a shortcut, the subtitle window) — the card must close at once and count as closed. Test: Task 8 Step 1, `closes when a session starts`.
2. ② on screen when a session starts — it must vanish while the session runs and come back at idle until dismissed. Test: Task 7 Step 1, `hides during a session and returns at idle`.
3. The sign-in changing while ② is on screen — signed out with Kizuna AI notes it says "Sign In"; after signing in it says "Turn on live notes"; never a button that fails. Test: Task 7 Step 1, `follows the sign-in`.
4. Clear, or the next Start, before ③'s record lookup returns — no row, and the showing is not counted. Test: Task 5 Step 1, `drops the row, uncounted`.
5. A settings write that fails, or a read that fails — the prompt still ends for this launch, and unreadable flags show nothing (fail closed). Test: Task 2 Step 1, `fails closed`.

---

### Task 1: Version-file reader and the can-use rules

**Files:**
- Create: `src/lib/prompts/mobileBeta.ts`, `src/lib/prompts/mobileBeta.test.ts`
- Create: `src/lib/prompts/access.ts`, `src/lib/prompts/access.test.ts`
- Modify: `src/lib/notes/appNotes.ts:86-129` (extract `notesAccess`), `src/lib/notes/appNotes.test.ts`

**Interfaces:**
- Produces (`mobileBeta.ts`): `type MobilePlatform = 'android' | 'ios'`; `MOBILE_JOIN_PAGE`; `MOBILE_VERSION_TIMEOUT_MS = 5_000`; `openPlatforms(file: unknown): MobilePlatform[]` (sorted); `fetchMobileBeta(send?: typeof fetch): Promise<MobilePlatform[]>` (never rejects); `mobileBetaOnce(): Promise<MobilePlatform[]>` (one shared request per launch); `forgetMobileBeta(): void` (tests).
- Produces (`appNotes.ts`): `type NotesAccess = { service: string; ready: true } | { service: string; ready: false; missing: 'sign-in' | 'set-up' }`; `notesAccess(): Promise<NotesAccess>`.
- Produces (`access.ts`): `type LiveNotesAccess = 'ready' | 'sign-in' | 'none'`; `liveNotesAccess(): Promise<LiveNotesAccess>`; `type ImportAccess = { ready: true } | { ready: false; missing: 'no-file-service' | 'no-key' | 'sign-in' | 'unchecked' }`; `importAccess(): Promise<ImportAccess>`; `hasImportedRecord(port?: Pick<HistoryPort, 'listRecords'>): Promise<boolean>`; `betaOffered(transcription: string | null): boolean`.

- [ ] **Step 1: Write the failing tests**

```ts
// mobileBeta.test.ts
const ios = { ios: { testflight: { join: 'https://testflight.apple.com/join/AbC' } } };
const android = { android: { playTest: { group: 'https://groups.google.com/g/sokuji-testers', join: 'https://play.google.com/apps/testing/ai.kizunaai.sokuji' } } };
it('reads open platforms, sorted', () => {
  expect(openPlatforms({ schema: 1 })).toEqual([]);
  expect(openPlatforms({ ...ios, ...android })).toEqual(['android', 'ios']);
  expect(openPlatforms(ios)).toEqual(['ios']);
});
it('treats a wrong host, http, a look-alike or half of Android as closed', () => {
  expect(openPlatforms({ ios: { testflight: { join: 'http://testflight.apple.com/join/x' } } })).toEqual([]);
  expect(openPlatforms({ ios: { testflight: { join: 'https://testflight.apple.com.evil.example/x' } } })).toEqual([]);
  expect(openPlatforms({ android: { playTest: { group: android.android.playTest.group } } })).toEqual([]);
  expect(openPlatforms({ android: { playTest: { group: 'https://play.google.com/x', join: android.android.playTest.join } } })).toEqual([]);
  expect(openPlatforms('nonsense')).toEqual([]);
});
it('fetches the file at the backend, and any failure is none open', async () => {
  const send = vi.fn(async () => new Response(JSON.stringify(ios)));
  expect(await fetchMobileBeta(send)).toEqual(['ios']);
  expect(send.mock.calls[0][0]).toBe(`${getBackendUrl()}/mobile/version.json`);
  expect(await fetchMobileBeta(async () => new Response('', { status: 500 }))).toEqual([]);
  expect(await fetchMobileBeta(async () => { throw new TypeError('offline'); })).toEqual([]);
});
it('gives up after 5 s', async () => { /* fake timers; a send that never settles resolves [] after MOBILE_VERSION_TIMEOUT_MS */ });

// access.test.ts (stores set as service.test.ts and appNotes.test.ts set them)
it('live notes: ready with a usable service, sign-in for Kizuna AI signed out, none otherwise', async () => {
  // openai_text with a key → 'ready'; summarisation 'kizunaai_openai' + signed out + isKizunaAIEnabled → 'sign-in';
  // same with isKizunaAIEnabled() false (a community build) → 'none'; openai without a key → 'none'
});
it('import: ready for Soniox with a key and Kizuna AI’s Soniox signed in; otherwise what is missing', async () => {
  // soniox + key → { ready: true }; openai → { ready: false, missing: 'no-file-service' }; soniox without key → 'no-key';
  // kizunaai_soniox signed out → 'sign-in'; a lookup that throws → 'unchecked'
});
it('finds an imported record among the newest 200', async () => {
  const port = { listRecords: vi.fn(async () => [{ mode: 'both' }, { mode: 'import' }]) };
  expect(await hasImportedRecord(port as never)).toBe(true);
  expect(port.listRecords).toHaveBeenCalledWith({ limit: 200 });
  expect(await hasImportedRecord({ listRecords: async () => { throw new Error('x'); } } as never)).toBe(false);
});
it('offers the beta only on Kizuna AI’s hosted transcription in a Kizuna AI build', () => {
  expect(betaOffered('kizunaai_soniox')).toBe(true);   // with isKizunaAIEnabled() true
  expect(betaOffered('soniox')).toBe(false);
  expect(betaOffered(null)).toBe(false);                // and 'kizunaai_soniox' with isKizunaAIEnabled() false → false
});

// appNotes.test.ts, new describe
it('notesAccess says ready exactly when notesChatFromStores gives a service', async () => {
  // OpenAI with key: { service: 'openai', ready: true } and notesChatFromStores() not null;
  // OpenAI without key: { service: 'openai', ready: false, missing: 'set-up' } and null;
  // Kizuna AI chosen, signed out: { service: 'kizunaai_openai', ready: false, missing: 'sign-in' } and null
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/lib/prompts src/lib/notes/appNotes.test.ts`
Expected: FAIL — modules `./mobileBeta` and `./access` not found; `notesAccess` is not exported.

- [ ] **Step 3: Implement**

- `mobileBeta.ts`: hosts compared with `new URL(s).hostname === host` and `protocol === 'https:'`; the request carries an `AbortController` signal aborted after `MOBILE_VERSION_TIMEOUT_MS`; `mobileBetaOnce` keeps one promise per launch, as `useNotesPricing`'s `asked` does (`notesPricing.ts:54-66`).
- `appNotes.ts`: `notesAccess()` holds the part of `notesChatFromStores` before the model is chosen (the key loading, `notesServiceOf`, the Kizuna AI sign-in, the own-key entry and `readCredentials`); `notesChatFromStores` calls it first and returns `null` unless `ready`. No behaviour change: the existing `appNotes*.test.ts` pass unchanged.
- `access.ts`: `liveNotesAccess` maps `notesAccess()` (`'sign-in'` only when `isKizunaAIEnabled()`); `importAccess` wraps `fileRecognitionFromStores()` (a rejection is `'unchecked'`); `hasImportedRecord` defaults to `historyPort()` and asks `listRecords({ limit: 200 })` for `mode === 'import'`; `betaOffered` is `isKizunaAIEnabled() && getProvider(id)?.kind === 'managed'`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/lib/prompts src/lib/notes src/lib/history/file`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/prompts src/lib/notes/appNotes.ts src/lib/notes/appNotes.test.ts
git commit -m "feat(prompts): read the mobile version file and who can use live notes and import"
```

---

### Task 2: The coordinator, the prompt store and its host

**Files:**
- Create: `src/lib/prompts/names.ts`, `src/lib/prompts/batch.ts`, `src/lib/prompts/coordinator.ts`, `src/lib/prompts/coordinator.test.ts`, `src/lib/prompts/testing.ts`
- Create: `src/stores/featurePromptsStore.ts`, `src/stores/featurePromptsStore.test.ts`
- Create: `src/components/FeaturePrompts/PromptHost.tsx`, `src/components/FeaturePrompts/PromptHost.test.tsx`
- Modify: `src/lib/analytics.ts` (six events), `src/routes/Home.tsx:40-49` (load after hydration), `src/stores/vbCableStore.ts` + `src/components/VbCable/VbCableIntro.tsx` (report the intro on screen), `src/components/MainLayout/MainLayout.tsx:262` (mount the host), the eight `src/components/MainLayout/MainLayout.*.test.tsx` that mock `VbCableIntro` (mock the host the same way), `e2e/support/app.ts:34` (seed the prompts as seen)

**Interfaces:**
- Consumes: Task 1's `MobilePlatform`, `mobileBetaOnce`, `LiveNotesAccess`, `liveNotesAccess`, `ImportAccess`, `importAccess`, `hasImportedRecord`, `betaOffered`.
- Produces (`names.ts`, types only): `PromptName = 'try_features' | 'live_notes_idle' | 'saved_to_history' | 'history_dot' | 'history_tip' | 'mobile_beta' | 'mobile_beta_hint' | 'record_hint'`; `PromptAction = 'live_notes' | 'sign_in' | 'import' | 'import_needs' | 'mobile_beta' | 'see_all' | 'turn_on' | 'open_record' | 'how_to_join' | 'copy_link'`; `HistoryOpenSource = 'title_bar' | 'saved_row' | 'try_features' | 'live_notes_panel'`; `NotesToggleSource = 'settings' | 'try_features' | 'idle_prompt'`.
- Produces (`batch.ts`, no imports, so e2e can import it): `FEATURE_BATCH = 'try-features-1'`.
- Produces (`analytics.ts` `AnalyticsEvents`): `prompt_shown { prompt: PromptName }`, `prompt_clicked { prompt: PromptName; action: PromptAction }`, `prompt_dismissed { prompt: PromptName }`, `history_opened { source: HistoryOpenSource }`, `live_notes_toggled { on: boolean; source: NotesToggleSource }`, `notes_after_session_toggled { on: boolean; source: NotesToggleSource }`.
- Produces (`coordinator.ts`, pure): `SAVED_ROW_LIMIT = 5`; `SAVED_ROW_MIN_MS = 60_000`; `PromptFlags { firstSeenVersion: string | null; batchSeen: string | null; liveNotesIdleDismissed: boolean; savedRowCount: number; savedRowDismissed: boolean; historyVisited: boolean; historyTipDismissed: boolean; betaPlatformsDismissed: MobilePlatform[] | null; recordHintDismissed: boolean }`; `DEFAULT_FLAGS`; `SEEN_FLAGS` (every prompt ended: the fail-closed value); `PromptEnv { ready: boolean; idle: boolean; mainScreen: boolean; covered: boolean; liveNotes: { on: boolean; explained: boolean; access: LiveNotesAccess }; importAccess: ImportAccess; imported: boolean; betaOffered: boolean }`; `PromptFacts extends PromptEnv { cardLaunch: boolean; flags: PromptFlags; platforms: readonly MobilePlatform[] }`; `ProactivePrompt = 'try_features' | 'live_notes_idle' | 'mobile_beta_hint' | 'history_dot'`; `PROACTIVE_ORDER`; `CardItem = { kind: 'live-notes'; action: 'set-up' | 'sign-in' } | { kind: 'import'; action: 'import' | 'needs' } | { kind: 'beta'; platforms: readonly MobilePlatform[] }`; `cardItems(f: PromptFacts, reopened: boolean): CardItem[]`; `wants(p: ProactivePrompt, f: PromptFacts): boolean`; `takeSlot(slot: ProactivePrompt | null, f: PromptFacts): ProactivePrompt | null`; `showing(p: Exclude<ProactivePrompt, 'try_features'>, slot: ProactivePrompt | null, f: PromptFacts): boolean`; `upgradedBefore(setup: unknown, tour: { method?: string } | null): boolean`.
- Produces (`testing.ts`): `testEnv(over?: Partial<PromptEnv>): PromptEnv` (ready, idle, main screen, nothing covering, live notes off and `'ready'`, import ready, nothing imported, beta not offered); `testFacts(over?: Partial<PromptFacts>, flags?: Partial<PromptFlags>): PromptFacts` (`testEnv()` plus `cardLaunch: true`, `DEFAULT_FLAGS`, no platforms).
- Produces (`featurePromptsStore.ts`): `PROMPT_KEYS` (the nine keys); `useFeaturePrompts` with state `{ loaded; version: string; cardLaunch; flags: PromptFlags; platforms: readonly MobilePlatform[]; platformsKnown; env: PromptEnv | null; facts: PromptFacts | null; slot: ProactivePrompt | null; card: 'proactive' | 'reopened' | null; betaDialog: boolean; shown: ReadonlySet<PromptName> }` and actions `load(o: { version: string; upgraded: boolean }): Promise<void>`, `evaluate(env: PromptEnv): void`, `closeCard(): void`, `reopenCard(): void`, `openBetaDialog(): void`, `closeBetaDialog(): void`, `dismissLiveNotesIdle(): void`, `markHistoryVisited(): void`, `dismissHistoryTip(): void`, `dismissBetaHint(platforms: readonly MobilePlatform[]): void`, `dismissRecordHint(): void`, `takeSavedRow(): boolean`, `endSavedRow(): void`, `markShown(prompt: PromptName): void`.
- Produces (`vbCableStore.ts`): `introShowing: boolean`, `setIntroShowing(showing: boolean): void`.
- Produces (`PromptHost.tsx`): default export `PromptHost: React.FC` (renders nothing in this task; Tasks 8 and 9 add the card and the beta dialog to it).
- Produces (`e2e/support/app.ts`): `PROMPTS_SEEN: Record<string, string>`; `baseStorage(provider = 'fake', o: { prompts?: 'seen' | 'new' } = {})`, `'seen'` by default.

- [ ] **Step 1: Write the failing tests**

```ts
// coordinator.test.ts
it('takes the first wanted prompt in order ① → ② → ⑥ → ④-dot', () => {
  const f = testFacts({ betaOffered: true, platforms: ['ios'] });
  expect(takeSlot(null, f)).toBe('try_features');
  expect(takeSlot(null, testFacts({}, { batchSeen: FEATURE_BATCH }))).toBe('live_notes_idle');
  expect(takeSlot(null, testFacts({ betaOffered: true, platforms: ['ios'], liveNotes: { on: false, explained: true, access: 'ready' } }, { batchSeen: FEATURE_BATCH }))).toBe('mobile_beta_hint');
  expect(takeSlot(null, testFacts({ liveNotes: { on: true, explained: true, access: 'ready' } }, { batchSeen: FEATURE_BATCH }))).toBe('history_dot');
});
it('keeps the slot once taken, even when its prompt no longer wants to show', () => {
  expect(takeSlot('live_notes_idle', testFacts({}, { liveNotesIdleDismissed: true }))).toBe('live_notes_idle');
});
it('① waits for a quiet moment and gives nothing else the slot meanwhile', () => {
  for (const busy of [{ idle: false }, { mainScreen: false }, { covered: true }]) expect(takeSlot(null, testFacts(busy))).toBeNull();
  expect(takeSlot(null, testFacts({ idle: false }, { batchSeen: FEATURE_BATCH, liveNotesIdleDismissed: true }))).toBe('history_dot'); // a dot needs no quiet
});
it('a fresh install’s first launch has no card; a later launch has', () => {
  expect(wants('try_features', testFacts({ cardLaunch: false }))).toBe(false);
});
it('lists the card’s items by the can-use rules, adopted ones only when reopened', () => {
  expect(cardItems(testFacts(), false)).toEqual([{ kind: 'live-notes', action: 'set-up' }, { kind: 'import', action: 'import' }]);
  expect(cardItems(testFacts({ liveNotes: { on: false, explained: false, access: 'sign-in' } }), false)[0]).toEqual({ kind: 'live-notes', action: 'sign-in' });
  expect(cardItems(testFacts({ liveNotes: { on: false, explained: false, access: 'none' }, importAccess: { ready: false, missing: 'no-file-service' } }), false)).toEqual([{ kind: 'import', action: 'needs' }]);
  const adopted = testFacts({ liveNotes: { on: true, explained: true, access: 'ready' }, imported: true });
  expect(cardItems(adopted, false)).toEqual([]);
  expect(wants('try_features', adopted)).toBe(false);
  expect(cardItems(adopted, true)).toEqual([{ kind: 'live-notes', action: 'set-up' }, { kind: 'import', action: 'import' }]);
  expect(cardItems(testFacts({ betaOffered: true, platforms: ['android', 'ios'] }), false).at(-1)).toEqual({ kind: 'beta', platforms: ['android', 'ios'] });
  expect(cardItems(testFacts({ betaOffered: false, platforms: ['ios'] }), false).some((i) => i.kind === 'beta')).toBe(false);
});
it('⑥ wants a set of platforms other than the one dismissed, after this batch’s card', () => {
  const f = (dismissed: MobilePlatform[] | null, batchSeen: string | null = FEATURE_BATCH) =>
    testFacts({ betaOffered: true, platforms: ['android', 'ios'] }, { batchSeen, betaPlatformsDismissed: dismissed });
  expect(wants('mobile_beta_hint', f(['ios']))).toBe(true);
  expect(wants('mobile_beta_hint', f(['android', 'ios']))).toBe(false);
  expect(wants('mobile_beta_hint', f(null, null))).toBe(false);
});
it('shows ② and ⑥ only while idle, and the dot until History is visited', () => {
  expect(showing('live_notes_idle', 'live_notes_idle', testFacts({ idle: false }))).toBe(false);
  expect(showing('live_notes_idle', 'try_features', testFacts())).toBe(false);
  expect(showing('history_dot', 'history_dot', testFacts({ idle: false }))).toBe(true);
  expect(showing('history_dot', 'history_dot', testFacts({}, { historyVisited: true }))).toBe(false);
});
it('an upgrader had a setup record, or a migrated tour', () => {
  expect(upgradedBefore(null, null)).toBe(false);
  expect(upgradedBefore({ version: 1 }, null)).toBe(true);
  expect(upgradedBefore(null, { method: 'migrated' })).toBe(true);
});

// featurePromptsStore.test.ts — ServiceFactory mocked over a Map (as HistoryCategory.liveNotes.test.tsx mocks it), appTrack mocked,
// isKizunaAIEnabled() true and mobileBetaOnce() → ['ios'] mocked. Local helpers: state = () => useFeaturePrompts.getState();
// stored(key) reads the Map; reset() puts the store back to its initial state, keeping the Map.
it('a fresh install stores its version and keeps the card for the next launch', async () => {
  await load({ version: '0.53.0', upgraded: false });
  expect(state().cardLaunch).toBe(false);
  expect(stored('prompts.firstSeenVersion')).toBe('0.53.0');
  reset(); await load({ version: '0.53.0', upgraded: false });
  expect(state().cardLaunch).toBe(true);
});
it('an upgrader may see the card on this launch', async () => {
  await load({ version: '0.53.0', upgraded: true });
  expect(state().cardLaunch).toBe(true);
});
it('opens the card when the slot is taken, and closing it stores the batch (and a beta row’s platforms)', async () => {
  await load({ version: '0.53.0', upgraded: true });
  act(() => state().evaluate(testEnv({ betaOffered: true })));
  expect(state()).toMatchObject({ slot: 'try_features', card: 'proactive' });
  state().closeCard();
  expect(stored('prompts.batchSeen')).toBe(FEATURE_BATCH);
  expect(stored('prompts.betaPlatformsDismissed')).toEqual(['ios']);
  expect(state().slot).toBe('try_features');
});
it('takes nothing before it is loaded or before the host says ready', () => {
  state().evaluate(testEnv({ ready: false }));
  expect(state().slot).toBeNull();
});
it('counts ③ up to five and ends it when used; ③ and ⑦ never take the slot', async () => {
  await load({ version: '0.53.0', upgraded: true });
  expect([1, 2, 3, 4, 5, 6].map(() => state().takeSavedRow())).toEqual([true, true, true, true, true, false]);
  expect(stored('prompts.savedRowCount')).toBe(5);
  state().dismissRecordHint();
  expect(state().slot).toBeNull();
});
it('sends prompt_shown once per launch per prompt', () => {
  state().markShown('history_dot'); state().markShown('history_dot');
  expect(appTrack).toHaveBeenCalledTimes(1);
  expect(appTrack).toHaveBeenCalledWith('prompt_shown', { prompt: 'history_dot' });
});
it('fails closed', async () => {
  // a write answering { success: false }: dismissLiveNotesIdle() still makes wants('live_notes_idle', facts) false this launch;
  // a read that rejects: load() sets flags to SEEN_FLAGS, and evaluate() then takes no slot
});

// PromptHost.test.tsx (mocks: ../../lib/prompts/access, ../../app/useRun useRunPhase, ../Tour/TourProvider useTour, ../../lib/auth/hooks useAuth)
it('hands the store the app’s state, and the card takes the slot only once idle', async () => {
  run.phase = 'running'; render(<PromptHost />); await settle();
  expect(useFeaturePrompts.getState().slot).toBeNull();
  run.phase = 'idle'; rerender(<PromptHost />); await settle();
  expect(useFeaturePrompts.getState()).toMatchObject({ slot: 'try_features', card: 'proactive' });
});
it('counts the tour, the wizard, the sign-in, the update dialog and the VB-CABLE intro as covering the screen', () => { /* each → env.covered true */ });
it('marks History visited when History opens by any route', () => {
  act(() => useLayoutStore.getState().setHistoryOpen(true));
  expect(useFeaturePrompts.getState().flags.historyVisited).toBe(true);
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/lib/prompts/coordinator.test.ts src/stores/featurePromptsStore.test.ts src/components/FeaturePrompts`
Expected: FAIL — modules not found.

- [ ] **Step 3: Implement**

- `coordinator.ts`: `wants` — ① `cardLaunch && flags.batchSeen !== FEATURE_BATCH && cardItems(f, false).length > 0`; ② `!on && !explained && access !== 'none' && !flags.liveNotesIdleDismissed`; ⑥ `betaOffered && platforms.length > 0 && flags.batchSeen === FEATURE_BATCH && sorted platforms ≠ flags.betaPlatformsDismissed`; ④ `!flags.historyVisited`. `takeSlot` keeps a taken slot, else takes the first in `PROACTIVE_ORDER` that `wants`, only when it is the dot or `idle && mainScreen && !covered`. `showing` is `slot === p && wants(p, f) && (p === 'history_dot' || f.idle)`. `cardItems` (proactive) leaves out live notes when on or explained, import when `imported`; reopened leaves out only what the user cannot use (live notes `'none'`).
- `featurePromptsStore.ts`: `load` reads the nine keys (strings with `''` as default so the service returns them raw; booleans `=== true`; the count an integer ≥ 0; the platform list filtered to known names), sets `flags`, decides `cardLaunch` (`firstSeenVersion` absent → store `version`, `cardLaunch = upgraded`; present → `true`), then starts `mobileBetaOnce()` when `isKizunaAIEnabled()` (else `platforms: [], platformsKnown: true`). Any rejected read: `reportWarning` and `flags = SEEN_FLAGS`. Every action updates memory first, then `persistSetting`, and recomputes `facts` (non-null once `loaded && env?.ready && (platformsKnown || !env.betaOffered)`) and `slot = takeSlot(slot, facts)`; the slot turning into `'try_features'` sets `card: 'proactive'`. `closeCard` stores `FEATURE_BATCH`, and the sorted platforms when the closing card listed a beta row. `markShown` sends `appTrack('prompt_shown', { prompt })` once per launch per prompt.
- `PromptHost.tsx`: builds `PromptEnv` — `idle` from `useRunPhase()`; `mainScreen` = no Settings page, no History, not `subtitleModeActive`; `covered` = `useTour().active || useSetupWizardOpen() || authOverlay !== null || useUpdateDialogOpen() || vbCable introShowing`; `liveNotes.on/explained` from `settingsStore`; the three async rules re-read when the line-up, the provider entries or the sign-in (`useAuth()`) change, `imported` again each time History closes; `betaOffered(useStageProviderId('transcription'))`; `ready` = `settingsLoaded && auth.isLoaded` and every async rule answered. Calls `evaluate(env)` on every change and `markHistoryVisited()` when `historyOpen` turns true.
- `Home.tsx`: after the hydration `Promise.all` resolves, on the desktop: `useFeaturePrompts.getState().load({ version: __APP_VERSION__, upgraded: upgradedBefore(setup, tour) })` with `useSetupStore.getState()`'s `setup` and `tour` (read right after hydration, before any wizard can finish).
- `VbCableIntro.tsx`: `useEffect(() => { setIntroShowing(open); return () => setIntroShowing(false); }, [open])`.
- `MainLayout.tsx`: `{isElectron() && !electronSubtitleTakeover && <PromptHost />}` next to `VbCableIntro`; each existing `MainLayout.*.test.tsx` gains `vi.mock('../FeaturePrompts/PromptHost', () => ({ default: () => null }))`.
- `e2e/support/app.ts`: `PROMPTS_SEEN` holds every prompt key as ended (`prompts.batchSeen: FEATURE_BATCH` imported from `../../src/lib/prompts/batch`, booleans `'true'`, the platform list `'["android","ios"]'`, `prompts.firstSeenVersion: '0.0.0'`); `baseStorage` spreads it unless `prompts: 'new'`, so no existing spec meets a prompt.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/lib/prompts src/stores src/components/FeaturePrompts src/components/MainLayout src/components/VbCable`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/prompts src/lib/analytics.ts src/stores/featurePromptsStore.ts src/stores/featurePromptsStore.test.ts src/stores/vbCableStore.ts src/components/FeaturePrompts src/components/VbCable src/components/MainLayout src/routes/Home.tsx e2e/support/app.ts
git commit -m "feat(prompts): one proactive prompt per launch, chosen by a coordinator store"
```

---

### Task 3: Notes — the jump targets, the signed-out failure and one consent step

**Files:**
- Create: `src/components/History/NotesConsent.tsx`, `src/lib/notes/notesSwitches.ts`, `src/lib/notes/notesSwitches.test.ts`
- Modify: `src/components/SettingsPage/categories.ts:53-96` + `categories.test.ts`; `src/components/SettingsPage/HistoryCategory.tsx` + `HistoryCategory.liveNotes.test.tsx`; `src/components/SettingsPage/LineUpCategory.tsx:721` (the transcription card's id); `src/lib/notes/runner.ts` + `runner.test.ts`; `src/lib/notes/appNotes.ts:140-150` (wire the runner); `src/lib/analytics.ts` (`notes_finished.failure` gains `'sign_in'`); `src/components/History/RecordNotes.tsx:57-110` + `RecordNotes.test.tsx`

**Interfaces:**
- Consumes: Task 1's `notesAccess`; Task 2's `NotesToggleSource` and the two toggle events.
- Produces: Settings targets `history`, `liveNotes`, `notesAfterSession`, `lineup-transcription` (anchors `#live-notes-section`, `#notes-after-session-section`, `#lineup-transcription-section`); `NotesConsent: React.FC<{ which: 'after' | 'live'; onCancel(): void; onConfirm(): void }>` (reads the line-up's notes service itself, draws today's explanation block with its class names, `role="group"` named by the title); `setNotesSwitch(which: 'after' | 'live', on: boolean, source: NotesToggleSource): Promise<void>`; `NOTES_SIGN_IN = 'notes:sign-in'`; `NotesRunnerDeps.missingService?(): Promise<'sign-in' | null>`.

- [ ] **Step 1: Write the failing tests**

```ts
// categories.test.ts
it('jumps to the notes switches and to the transcription card', () => {
  expect(targetToCategory('history')).toEqual({ category: 'history', anchor: null });
  expect(targetToCategory('liveNotes')).toEqual({ category: 'history', anchor: 'live-notes' });
  expect(targetToCategory('notesAfterSession')).toEqual({ category: 'history', anchor: 'notes-after-session' });
  expect(targetToCategory('lineup-transcription')).toEqual({ category: 'lineup', anchor: 'lineup-transcription' });
});
// HistoryCategory.liveNotes.test.tsx
it('gives each notes switch an id the jump targets find', async () => {
  render(<HistoryCategory locked={false} />); await settle();
  expect(document.getElementById('live-notes-section')).toContainElement(within(row('Live notes during a session')).getByRole('switch'));
  expect(document.getElementById('notes-after-session-section')).toContainElement(within(row('Write notes after each session')).getByRole('switch'));
});
it('counts the switches by where they were flipped', async () => {
  // Turn on through the explanation → appTrack('live_notes_toggled', { on: true, source: 'settings' }); off again → { on: false, source: 'settings' };
  // the after-session switch → 'notes_after_session_toggled' the same way
});
// notesSwitches.test.ts
it('turning on marks the explanation given, then switches; turning off only switches', async () => {
  await setNotesSwitch('live', true, 'idle_prompt');
  expect(useSettingsStore.getState()).toMatchObject({ liveNotes: true, liveNotesExplained: true });
  expect(appTrack).toHaveBeenCalledWith('live_notes_toggled', { on: true, source: 'idle_prompt' });
  await setNotesSwitch('after', false, 'settings');
  expect(useSettingsStore.getState().notesAfterSession).toBe(false);
  expect(appTrack).toHaveBeenLastCalledWith('notes_after_session_toggled', { on: false, source: 'settings' });
});
// runner.test.ts
it('records a sign-in, not "no service", when Kizuna AI writes the notes and the user is signed out', async () => {
  const { runner, saved } = setup({ chat: null, missingService: async () => 'sign-in', track: ev.track });   // setup() gains this option
  runner.start(ID);
  await vi.waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toMatchObject({ state: 'failed', failure: 'notes:sign-in' });
  expect(ev.seen[1]).toEqual(['notes_finished', expect.objectContaining({ failure: 'sign_in' })]);
});
// RecordNotes.test.tsx
it('offers Sign In under a sign-in failure while signed out', () => {
  // latest failure 'notes:sign-in', currentAuth() signed out: the text is history.notesFailure.sign-in and the button
  // "Sign In" calls setAuthOverlay('sign-in'); signed in, the button stays "Open Accounts and keys"
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/components/SettingsPage/categories.test.ts src/components/SettingsPage/HistoryCategory.liveNotes.test.tsx src/lib/notes/notesSwitches.test.ts src/lib/notes/runner.test.ts src/components/History/RecordNotes.test.tsx`
Expected: FAIL — unknown targets fall back to General; no `#live-notes-section`; `notesSwitches` not found; failure is `notes:no-service`; no Sign In button.

- [ ] **Step 3: Implement**

- `categories.ts`: the four rows above in `TARGETS`. `HistoryCategory.tsx`: `Row` takes an `id`; the two switch rows get `notes-after-session-section` and `live-notes-section`; the explanation block becomes `<NotesConsent which={explaining} … />`; `flipNotes`, `flipLive` and `turnOn` call `setNotesSwitch(…, 'settings')`. `LineUpCategory.tsx`: the card holding the transcription stage gets `id="lineup-transcription-section"`.
- `runner.ts`: with no service, `failure = (await d.missingService?.()) === 'sign-in' ? NOTES_SIGN_IN : NO_NOTES_SERVICE`, counted as `'sign_in'` or `'no_service'`. `appNotesRunner` passes `missingService` from `notesAccess()`. The existing words of `history.notesFailure.sign-in` are the text (no new key).
- `RecordNotes.tsx`: for `notes:sign-in` while `currentAuth()?.signedIn !== true`, the link is `t('common.signIn', 'Sign In')` calling `useSettingsStore.getState().setAuthOverlay('sign-in')` (what the account popover's Sign In calls); otherwise today's account link.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/components/SettingsPage src/lib/notes src/components/History`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/components/SettingsPage src/components/History/NotesConsent.tsx src/components/History/RecordNotes.tsx src/components/History/RecordNotes.test.tsx src/lib/notes src/lib/analytics.ts
git commit -m "fix(notes): jump to the notes switches, say sign in when signed out, one consent step"
```

---

### Task 4: Opening History by source, and explaining import before the picker

**Files:**
- Modify: `src/stores/layoutStore.ts` + `layoutStore.test.ts`; `src/components/MainLayout/MainLayout.tsx:43-46,208,221`; `src/components/TitleBar/HistoryButton.tsx` + `HistoryButton.test.tsx`; `src/lib/history/historyPageStore.ts:218,1054-1090` + `historyPageStore.test.ts`; `src/components/History/FileJobs.tsx` (export `ImportBlocked`, `fileBlockWords`); `src/components/History/HistoryList.tsx:76-79,342-361,381` + `HistoryList.test.tsx`

**Interfaces:**
- Consumes: Task 2's `HistoryOpenSource` and `history_opened`.
- Produces (`layoutStore`): `historyRecord: string | null`; `historyImport: boolean`; `openHistory(source: HistoryOpenSource, at?: { recordId?: string; importFile?: boolean }): void` (opens History, closes Settings, sends `history_opened`); `takeHistoryImport(): boolean` (true once per request). `setHistoryOpen(false)` and `setShowSettings(true)` clear both.
- Produces (`historyPageStore`): `importPreCheck(): Promise<FileJobBlock | null>` — the line-up's service, its key or sign-in, a running job, a running session; no network.
- Produces (`FileJobs.tsx`): `ImportBlocked: React.FC<{ blocked: FileJobBlock; onClose(): void }>` (today's reason words and fix link, with a close button); `fileBlockWords(t: TFunction, block: 'no-file-service' | 'no-key' | 'sign-in' | 'unchecked'): string` (`useFileTexts` uses it for those four).
- Produces (`HistoryList.tsx`): one `startImport()` behind the Import button and behind an import request.

- [ ] **Step 1: Write the failing tests**

```ts
// layoutStore.test.ts
it('opens History at a record and counts where from', () => {
  useLayoutStore.getState().openHistory('saved_row', { recordId: 'rec1' });
  expect(useLayoutStore.getState()).toMatchObject({ historyOpen: true, showSettings: false, historyRecord: 'rec1' });
  expect(appTrack).toHaveBeenCalledWith('history_opened', { source: 'saved_row' });
  useLayoutStore.getState().setHistoryOpen(false);
  expect(useLayoutStore.getState().historyRecord).toBeNull();
});
it('hands an import request over once', () => {
  useLayoutStore.getState().openHistory('try_features', { importFile: true });
  expect(useLayoutStore.getState().takeHistoryImport()).toBe(true);
  expect(useLayoutStore.getState().takeHistoryImport()).toBe(false);
});
// HistoryButton.test.tsx
it('opens History as the title bar', () => { /* click → historyOpen true, appTrack('history_opened', { source: 'title_bar' }) */ });
// MainLayout.historyRecord.test.tsx keeps passing unchanged; add: the live notes' Open History counts source 'live_notes_panel'.
// HistoryList.test.tsx ('importing from the list')
it('explains, instead of opening the picker, when the line-up cannot import', async () => {
  store = createHistoryPageStore(port, clock, () => 'x', null, { ...jobs(), service: async () => ({ missing: 'no-file-service' }) } as never);
  await renderList();
  const chooser = vi.spyOn(document.querySelector('input[type="file"]') as HTMLInputElement, 'click');
  fireEvent.click(screen.getByRole('button', { name: 'Import a file' })); await settle();
  expect(chooser).not.toHaveBeenCalled();
  expect(screen.getByText('Files are transcribed only by Soniox. Choose it for transcription in the line-up.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open Languages and line-up' }));
  expect(useSettingsStore.getState().settingsNavigationTarget).toBe('lineup');
});
it('runs an import asked for from outside History', async () => { /* openHistory('try_features', { importFile: true }) then renderList → chooser clicked once */ });
// The existing 'offers an import when files can be imported' case gains `await settle()` before `expect(chooser)`.
// historyPageStore.test.ts
it('pre-checks an import without asking Kizuna AI for its terms', async () => {
  // missing service/key/sign-in → that reason; a job running → 'busy'; a session running → 'session'; a lookup that throws → 'unchecked';
  // a hosted service with nothing else in the way → null, and hostedTerms was not called
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/stores/layoutStore.test.ts src/components/TitleBar/HistoryButton.test.tsx src/components/History/HistoryList.test.tsx src/lib/history/historyPageStore.test.ts src/components/MainLayout`
Expected: FAIL — `openHistory`, `takeHistoryImport`, `importPreCheck` missing; the picker opens for a user who cannot import.

- [ ] **Step 3: Implement**

- `layoutStore.ts`: as in Interfaces; `appTrack` for the event. `MainLayout.tsx`: the local `historyRecord` state and its effect go; `HistoryPage` gets `recordId={useLayoutStore((s) => s.historyRecord)}`; the live notes' button calls `openHistory('live_notes_panel', { recordId })`. `HistoryButton.tsx`: `open ? setOpen(false) : openHistory('title_bar')`.
- `historyPageStore.ts`: `importPreCheck` and `fileJobCheck` share the first part of today's check (`files.service()`, `missing`, `busy`, `session`); `importPreCheck` stops there.
- `HistoryList.tsx`: `startImport = async () => { const blocked = await actions.importPreCheck(); if (blocked) setImportBlocked(blocked); else chooserRef.current?.click(); }` — the check reads local stores only, so the click's user activation (5 s in Chromium) still holds for the picker. `<ImportBlocked>` renders where `ImportPanel` does. An effect calls `startImport()` when `status?.available && filesOffered && useLayoutStore.getState().takeHistoryImport()`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/stores src/components/TitleBar src/components/History src/lib/history src/components/MainLayout`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/stores/layoutStore.ts src/stores/layoutStore.test.ts src/components/MainLayout src/components/TitleBar src/lib/history/historyPageStore.ts src/lib/history/historyPageStore.test.ts src/components/History
git commit -m "fix(history): explain what import needs before the file picker; count how History is opened"
```

---

### Task 5: ③ Saved to History

**Files:**
- Create: `src/app/savedRow.ts`, `src/app/savedRow.test.ts`, `src/locales/featurePrompts.copy.test.ts`
- Modify: `src/lib/view/noticeActions.ts` + `noticeActions.test.ts`; `src/stores/panelNotesStore.ts`; `src/lib/view/panelNotes.ts`; `src/components/Conversation/SystemRow.tsx` (+ its scss); `src/components/MainPanel/MainPanel.tsx:241-285` + `MainPanel.test.tsx`; `src/app/session.ts:491-497`; `src/lib/view/noticeText.ts:47` (`NOTICE_WORDS`); 30 × `src/locales/*/translation.json` (Copy rows `notices.saved_to_history`, `notices.saved_to_history_audio`, `prompts.savedRow.open`)

**Interfaces:**
- Consumes: Task 2's `useFeaturePrompts` (`takeSavedRow`, `endSavedRow`), `SAVED_ROW_MIN_MS`; Task 4's `openHistory`.
- Produces: `NoticeActionSpec` member `{ kind: 'open-history'; recordId: string }` (label `prompts.savedRow.open`); `PanelNote.prompt?: 'saved_to_history'` (such a note draws a dismiss ×); `usePanelNotesStore` action `remove(id: string): void`; `panelNoteOf(notice: NoticeEntry, notes: readonly PanelNote[]): PanelNote | undefined`; `NoticeAction.dismiss?: { label: string; run(): void }`; `savedRowWriter(d: { port: Pick<HistoryPort, 'getRecord'>; shownRecord(): string | undefined }): (recordId: string) => Promise<void>`.

- [ ] **Step 1: Write the failing tests**

```ts
// savedRow.test.ts (useFeaturePrompts set loaded with DEFAULT_FLAGS; appTrack mocked)
const record = (o: Partial<HistoryRecord>) => ({ id: 'rec1', startedAt: 0, endedAt: 61_000, hasRecording: false, ...o });
it('writes the row after a minute or more, naming playback only when the audio was kept', async () => {
  await savedRowWriter({ port: { getRecord: async () => record({}) } as never, shownRecord: () => 'rec1' })('rec1');
  expect(usePanelNotesStore.getState().notes.at(-1)).toMatchObject({ severity: 'info', code: 'saved_to_history', prompt: 'saved_to_history', action: { kind: 'open-history', recordId: 'rec1' } });
  await savedRowWriter({ port: { getRecord: async () => record({ hasRecording: true }) } as never, shownRecord: () => 'rec1' })('rec1');
  expect(usePanelNotesStore.getState().notes.at(-1)?.code).toBe('saved_to_history_audio');
  expect(appTrack).toHaveBeenCalledWith('prompt_shown', { prompt: 'saved_to_history' });
});
it('writes nothing under a minute, after the fifth, once ended, or for a record no longer on screen', async () => { /* endedAt 59_000; savedRowCount 5; savedRowDismissed; shownRecord() 'rec2' → no note, count unchanged */ });
it('drops the row, uncounted, when Clear or the next start comes before the record is read', async () => {
  let answer!: (r: unknown) => void;
  const pending = savedRowWriter({ port: { getRecord: () => new Promise((r) => { answer = r; }) } as never, shownRecord: () => 'rec1' })('rec1');
  usePanelNotesStore.getState().clear();
  answer(record({})); await pending;
  expect(usePanelNotesStore.getState().notes).toEqual([]);
  expect(useFeaturePrompts.getState().flags.savedRowCount).toBe(0);
});
// MainPanel.test.tsx (its t returns keys)
it('opens History at the record from the saved row, and ends the row', async () => {
  usePanelNotesStore.getState().add({ severity: 'info', code: 'saved_to_history', message: 'Saved to History.', prompt: 'saved_to_history', action: { kind: 'open-history', recordId: 'rec1' } });
  const { container } = await renderPanel();
  fireEvent.click(container.querySelector('.sys-row__action')!);
  expect(useLayoutStore.getState()).toMatchObject({ historyOpen: true, historyRecord: 'rec1' });
  expect(useFeaturePrompts.getState().flags.savedRowDismissed).toBe(true);
});
it('takes the saved row away with its ×', async () => { /* click button named 'common.dismiss' → note gone, savedRowDismissed, appTrack('prompt_dismissed', { prompt: 'saved_to_history' }) */ });
// featurePrompts.copy.test.ts
const COPY: Record<string, [string, string]> = { /* this task's three Copy rows; later tasks add theirs */ };
it.each(Object.entries(COPY))('%s says what the spec says, in English and Chinese', (key, [english, chinese]) => {
  expect(at(en, key)).toBe(english); expect(at(zhCN, key)).toBe(chinese);
});
it.each(OTHER_28)('%s has its own words for every prompt string', (lang, catalog) => {
  for (const key of Object.keys(COPY).filter((k) => !BRAND_ONLY.has(k))) expect(at(catalog, key), `${lang} ${key}`).not.toBe(at(en, key));
});   // BRAND_ONLY = prompts.platforms.ios, prompts.platforms.android
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/app/savedRow.test.ts src/components/MainPanel/MainPanel.test.tsx src/lib/view src/locales`
Expected: FAIL — `savedRow` not found; `open-history` is not a `NoticeActionSpec`; the copy keys are missing.

- [ ] **Step 3: Implement**

- `savedRow.ts`: take `panelNoteWriter()` before the first await; return unless the record exists, `endedAt - startedAt >= SAVED_ROW_MIN_MS`, `shownRecord() === recordId`, then `takeSavedRow()`; write the note (`message: 'Saved to History.'`) and send `prompt_shown`. `session.ts`: build it once from `historyPortOrNull` and `shownRecord`; in `onClosed`, `void savedRow(recordId)` unless `closedByApp.has(recordId)`.
- `noticeActions.ts` (`actionLabel` case), `panelNotesStore.ts` (`prompt`, `remove`), `panelNotes.ts` (`panelNoteOf`), `SystemRow.tsx` (an × button named `dismiss.label`, after the action), `MainPanel.tsx`: `case 'open-history'` → `openHistory('saved_row', { recordId })`, `endSavedRow()`, `prompt_clicked { prompt: 'saved_to_history', action: 'open_record' }`; `noticeAction` adds `dismiss` for a note with `prompt` (`t('common.dismiss', 'Dismiss')`; run: `remove`, `endSavedRow()`, `prompt_dismissed`). `SubtitleTakeover` already drops kinds it does not honour.
- `noticeText.ts`: both codes in `NOTICE_WORDS`, word for word with `en`'s `notices`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/app src/lib/view src/components/MainPanel src/components/Conversation src/stores src/locales`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/app/savedRow.ts src/app/savedRow.test.ts src/app/session.ts src/lib/view src/stores/panelNotesStore.ts src/components/Conversation src/components/MainPanel src/locales
git commit -m "feat(prompts): say a session was saved to History, with a way into the record"
```

---

### Task 6: ④ the History dot and tip, ⑦ the record-page hint

**Files:**
- Modify: `src/components/TitleBar/HistoryButton.tsx` + `HistoryButton.test.tsx` + `TitleBar.scss` (the dot, styled as `AccountButton.scss:52-65`); `src/components/History/HistoryList.tsx` + `HistoryList.test.tsx`; `src/components/History/RecordPage.tsx` (after `TranscribePanel`, line ~928) + `RecordPage.test.tsx`; `src/components/History/History.scss`; 30 catalogs (Copy rows `prompts.historyDot`, `prompts.historyTip`, `prompts.recordHint`); `src/locales/featurePrompts.copy.test.ts` (their rows)

**Interfaces:**
- Consumes: Task 2's `useFeaturePrompts` (`facts`, `slot`, `dismissHistoryTip`, `dismissRecordHint`, `markShown`), `showing`; Task 4's `startImport()` in `HistoryList`, the `lineup-transcription` target (Task 3).

- [ ] **Step 1: Write the failing tests**

```ts
// HistoryButton.test.tsx (isElectron mocked true; HistoryList and RecordPage tests already mock it)
it('wears a dot until History is visited, with the reason as its name', () => {
  useFeaturePrompts.setState({ slot: 'history_dot', facts: testFacts() });
  render(<HistoryButton />);
  const button = screen.getByRole('button', { name: 'History — open it to write notes or import a recording' });
  expect(button.querySelector('.history-button__dot')).not.toBeNull();
  act(() => useFeaturePrompts.setState({ facts: testFacts({}, { historyVisited: true }) }));
  expect(screen.getByRole('button', { name: 'History' }).querySelector('.history-button__dot')).toBeNull();
});
it('has no dot when another prompt holds the launch', () => { /* slot 'try_features' → no dot */ });
// HistoryList.test.tsx
it('shows the tip with Import a file for a user who can import, and ends it on use', async () => {
  useFeaturePrompts.setState({ facts: testFacts() });
  await renderList();
  const tip = screen.getByText('Open a record to write notes, or import a recording you already have.').closest('.history-notice')!;
  fireEvent.click(within(tip as HTMLElement).getByRole('button', { name: 'Import a file' })); await settle();
  expect(useFeaturePrompts.getState().flags.historyTipDismissed).toBe(true);
});
it('offers What import needs instead, with no file picker, to a user who cannot import', async () => {
  useFeaturePrompts.setState({ facts: testFacts({ importAccess: { ready: false, missing: 'no-key' } }) });
  // click 'What import needs' → navigateToSettings('lineup-transcription'); the file input's click never called
});
it('the tip’s × ends it', async () => { /* 'Dismiss' → historyTipDismissed, prompt_dismissed { prompt: 'history_tip' } */ });
// RecordPage.test.tsx
it('hints at fixing words and merging speakers until × or an edit', async () => {
  // facts with recordHintDismissed false and an editable record → the hint text shows;
  // an edit (store canUndo → true) ends it: flags.recordHintDismissed true; × does the same and sends prompt_dismissed { prompt: 'record_hint' }
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/components/TitleBar/HistoryButton.test.tsx src/components/History/HistoryList.test.tsx src/components/History/RecordPage.test.tsx`
Expected: FAIL — no dot, no tip, no hint.

- [ ] **Step 3: Implement**

- `HistoryButton.tsx`: `dot = facts !== null && showing('history_dot', slot, facts)`; the button's `title` and `aria-label` are `prompts.historyDot` while the dot shows; the dot is an `aria-hidden` span; `markShown('history_dot')` in an effect while it shows.
- `HistoryList.tsx`: the tip in the `history-notice` frame of the space notice, above the list on "All records" when not searching, while `facts && !facts.flags.historyTipDismissed`; its action is `history.file.import` → `startImport()` when `facts.importAccess.ready`, else `prompts.importNeeds` → `navigateToSettings('lineup-transcription')`; × named `common.dismiss`. Every `startImport()` (the nav button too) ends the tip; clicks send `prompt_clicked { prompt: 'history_tip', action: 'import' | 'import_needs' }`.
- `RecordPage.tsx`: the hint while `facts && !facts.flags.recordHintDismissed && canFix && editable`; an effect ends it when the page store's `canUndo` turns true; × only.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/components/TitleBar src/components/History src/locales`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/components/TitleBar src/components/History src/locales
git commit -m "feat(prompts): introduce History with a title-bar dot, a list tip and a record-page hint"
```

---

### Task 7: ② Live notes, before a meeting

**Files:**
- Create: `src/components/FeaturePrompts/IdleHint.tsx`, `src/components/FeaturePrompts/IdleHint.scss`, `src/components/FeaturePrompts/IdleHint.test.tsx`
- Modify: `src/components/MainPanel/MainPanel.tsx:426` (mount above the status line); 30 catalogs (Copy rows `prompts.liveNotesIdle.*`); `src/locales/featurePrompts.copy.test.ts`

**Interfaces:**
- Consumes: Task 2's store (`facts`, `slot`, `dismissLiveNotesIdle`, `markShown`) and `showing`; Task 3's `NotesConsent`, `setNotesSwitch`.
- Produces: default export `IdleHint: React.FC` (renders null off the desktop); Task 9 adds the ⑥ variant to it.

- [ ] **Step 1: Write the failing tests**

```ts
// isElectron mocked true, appTrack mocked, ServiceFactory mocked over a Map, the real en catalog loaded.
const on = (over = {}) => act(() => useFeaturePrompts.setState({ slot: 'live_notes_idle', facts: testFacts(over) }));
it('asks before a meeting and turns live notes on through the explanation', async () => {
  on(); render(<IdleHint />);
  expect(screen.getByText('About to meet? Turn on live notes and the key points, decisions and to-dos are noted as you talk.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Turn on live notes' }));
  fireEvent.click(within(screen.getByRole('group', { name: 'Before live notes are written' })).getByRole('button', { name: 'Turn on' })); await settle();
  expect(useSettingsStore.getState()).toMatchObject({ liveNotes: true, liveNotesExplained: true });
  expect(appTrack).toHaveBeenCalledWith('live_notes_toggled', { on: true, source: 'idle_prompt' });
  on({ liveNotes: { on: true, explained: true, access: 'ready' } });
  expect(screen.queryByText(/About to meet/)).toBeNull();
});
it('follows the sign-in', () => {
  on({ liveNotes: { on: false, explained: false, access: 'sign-in' } }); render(<IdleHint />);
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
  expect(useSettingsStore.getState().authOverlay).toBe('sign-in');
  on({ liveNotes: { on: false, explained: false, access: 'ready' } });
  expect(screen.getByRole('button', { name: 'Turn on live notes' })).toBeTruthy();
  on({ liveNotes: { on: false, explained: false, access: 'none' } });
  expect(screen.queryByText(/About to meet/)).toBeNull();
});
it('hides during a session and returns at idle', () => {
  on(); render(<IdleHint />); on({ idle: false });
  expect(screen.queryByText(/About to meet/)).toBeNull();
  on(); expect(screen.getByText(/About to meet/)).toBeTruthy();
});
it('× ends it for good', () => { /* 'Dismiss' → flags.liveNotesIdleDismissed true, prompt_dismissed { prompt: 'live_notes_idle' } */ });
it('draws nothing when another prompt holds the launch', () => { /* slot 'history_dot' → empty */ });
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/components/FeaturePrompts/IdleHint.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

A slim row (`.prompt-hint`, in the footer's flow above the status line, never over the list) while `showing('live_notes_idle', slot, facts)`: the text, one action — `common.signIn` → `setAuthOverlay('sign-in')` when access is `'sign-in'`, else `prompts.liveNotesIdle.turnOn`, which swaps the row for `<NotesConsent which="live">` (confirm → `setNotesSwitch('live', true, 'idle_prompt')`) — and an × named `common.dismiss`. `markShown('live_notes_idle')` while shown; clicks send `prompt_clicked { prompt: 'live_notes_idle', action: 'turn_on' | 'sign_in' }`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/components/FeaturePrompts src/components/MainPanel src/locales`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/components/FeaturePrompts src/components/MainPanel/MainPanel.tsx src/locales
git commit -m "feat(prompts): suggest live notes on the idle screen before a meeting"
```

---

### Task 8: ① Try these features, and reopening it from Settings

**Files:**
- Create: `src/components/FeaturePrompts/TryFeaturesCard.tsx`, `TryFeaturesCard.scss`, `TryFeaturesCard.test.tsx`
- Modify: `src/components/FeaturePrompts/PromptHost.tsx` (render the card); `src/components/History/notesExplain.ts` (`notesServiceLine`); `src/components/SettingsPage/GeneralCategory.tsx` + `GeneralCategory.test.tsx`; 30 catalogs (Copy rows `prompts.card.*` except `prompts.card.beta`, `prompts.importNeeds`, `prompts.reopen.*`); `src/locales/featurePrompts.copy.test.ts`

**Interfaces:**
- Consumes: Task 2's store (`card`, `facts`, `version`, `closeCard`, `reopenCard`, `markShown`) and `cardItems`; Task 3's `NotesConsent`, `setNotesSwitch`; Task 4's `openHistory`, `fileBlockWords`; `useRunPhase()`.
- Produces: default export `TryFeaturesCard: React.FC`; `notesServiceLine(t: TFunction, service: string): string` (the Notes card's line for that service: `settingsPage.lineup.notes{Kizuna,OpenAi,Gemini,Compatible}Line`). Task 9 adds the beta row to the card.

- [ ] **Step 1: Write the failing tests**

```ts
// As IdleHint.test.tsx, plus useRunPhase mocked ('idle' unless a case changes it), openExternalUrl mocked, and the
// line-up's notes service 'openai' with a key (useLineUpStore / useProviderStore set as appNotes.test.ts sets them).
const open = (over = {}, flags = {}, card: 'proactive' | 'reopened' = 'proactive') =>
  act(() => useFeaturePrompts.setState({ loaded: true, version: '0.53.0', card, facts: testFacts(over, flags) }));
it('shows each item the user can use, with one action each', () => {
  open(); render(<TryFeaturesCard />);
  const card = screen.getByRole('dialog', { name: 'Try these features' });
  expect(within(card).getByText('Reopen any time in Settings → General · Sokuji 0.53.0')).toBeTruthy();
  expect(within(card).getByRole('button', { name: 'Set up live notes' })).toBeTruthy();
  expect(within(card).getByRole('button', { name: 'Import a file' })).toBeTruthy();
  expect(within(card).getByText('Writes the notes with your own OpenAI key.')).toBeTruthy();
});
it('leaves out live notes the user cannot use, and says what import needs', () => {
  open({ liveNotes: { on: false, explained: false, access: 'none' }, importAccess: { ready: false, missing: 'no-file-service' } }); render(<TryFeaturesCard />);
  expect(screen.queryByText(/^Live notes\./)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'What import needs' }));
  expect(useSettingsStore.getState().settingsNavigationTarget).toBe('lineup-transcription');
  expect(useLayoutStore.getState().historyOpen).toBe(false);
  expect(stored('prompts.batchSeen')).toBe(FEATURE_BATCH);
});
it('turns live notes on only after the explanation, and nothing when cancelled', async () => {
  open(); render(<TryFeaturesCard />);
  fireEvent.click(screen.getByRole('button', { name: 'Set up live notes' }));
  fireEvent.click(within(screen.getByRole('group', { name: 'Before live notes are written' })).getByRole('button', { name: 'Cancel' }));
  expect(useSettingsStore.getState().liveNotes).toBe(false);
  expect(screen.getByRole('dialog', { name: 'Try these features' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Set up live notes' }));
  fireEvent.click(within(screen.getByRole('group', { name: 'Before live notes are written' })).getByRole('button', { name: 'Turn on' })); await settle();
  expect(useSettingsStore.getState()).toMatchObject({ liveNotes: true, liveNotesExplained: true });
  expect(appTrack).toHaveBeenCalledWith('live_notes_toggled', { on: true, source: 'try_features' });
  expect(screen.queryByRole('dialog', { name: 'Try these features' })).toBeNull();
});
it('signs in, or imports through History, and closes', () => {
  // access 'sign-in' → 'Sign In' → authOverlay 'sign-in', card closed;
  // 'Import a file' → historyOpen, historyImport true, appTrack('history_opened', { source: 'try_features' })
});
it('Got it, ×, or See all updates', () => {
  // Got it → closed, batchSeen stored, prompt_dismissed { prompt: 'try_features' };
  // See all updates → openExternalUrl('https://github.com/kizuna-ai-lab/sokuji/releases/tag/v0.53.0'), card stays
});
it('closes when a session starts', () => { /* run phase → 'running' while open → card null, batchSeen stored */ });
it('reopened from Settings, lists adopted items too', () => {
  open({ liveNotes: { on: true, explained: true, access: 'ready' }, imported: true }, {}, 'reopened'); render(<TryFeaturesCard />);
  expect(screen.getByRole('button', { name: 'Set up live notes' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Import a file' })).toBeTruthy();
});
// GeneralCategory.test.tsx
it('reopens the card from Feature introductions, never during a session', () => {
  // desktop: row 'Feature introductions', button 'Show' → useFeaturePrompts card 'reopened'; locked → disabled
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/components/FeaturePrompts/TryFeaturesCard.test.tsx src/components/SettingsPage/GeneralCategory.test.tsx`
Expected: FAIL — module not found; no "Feature introductions" row.

- [ ] **Step 3: Implement**

- `TryFeaturesCard.tsx`: a `Modal` titled `prompts.card.title`, in the VB-CABLE intro's manner; the subtitle line with `version`; one block per `cardItems(facts, card === 'reopened')`: live notes (text, `notesServiceLine` of `notesServiceOf(lineUp)`, action `prompts.card.setUpLiveNotes` or `common.signIn`), import (text, `fileBlockWords` of the missing reason when not ready, action `history.file.import` or `prompts.importNeeds`); footer `prompts.card.seeAll` and `history.gotIt`. "Set up live notes": already on → close; explained → `setNotesSwitch('live', true, 'try_features')` and close; else `NotesConsent` in the block. Any item's action ends with `closeCard()` and `prompt_clicked { prompt: 'try_features', action }`; Got it, × and the backdrop send `prompt_dismissed`. An effect closes the card when `useRunPhase() !== 'idle'`; `markShown('try_features')` while open.
- `PromptHost.tsx`: renders `<TryFeaturesCard />`.
- `GeneralCategory.tsx`: on the desktop, a `Row` "Feature introductions" with `prompts.reopen.line` and a `prompts.reopen.show` button → `reopenCard()`, disabled when `locked` or `facts === null`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/components/FeaturePrompts src/components/SettingsPage src/components/History src/locales`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/components/FeaturePrompts src/components/History/notesExplain.ts src/components/SettingsPage/GeneralCategory.tsx src/components/SettingsPage/GeneralCategory.test.tsx src/locales
git commit -m "feat(prompts): a Try these features card after an upgrade, reopened from Settings"
```

---

### Task 9: ⑤⑥ The mobile beta

**Files:**
- Create: `src/components/FeaturePrompts/MobileBetaDialog.tsx`, `MobileBetaDialog.test.tsx`, `src/components/FeaturePrompts/platformsText.ts`
- Modify: `TryFeaturesCard.tsx` + test (the beta row); `IdleHint.tsx` + test (⑥); `PromptHost.tsx` (render the dialog); 30 catalogs (Copy rows `prompts.card.beta`, `prompts.beta.*`, `prompts.betaHint`, `prompts.platforms.*`); `src/locales/featurePrompts.copy.test.ts`

**Interfaces:**
- Consumes: Task 1's `MOBILE_JOIN_PAGE`, `MobilePlatform`; Task 2's store (`betaDialog`, `openBetaDialog`, `closeBetaDialog`, `dismissBetaHint`, `closeCard`, `markShown`); `QrCode` (`src/components/CaptionShare/QrCode.tsx`).
- Produces: default export `MobileBetaDialog: React.FC`; `platformsText(t: TFunction, platforms: readonly MobilePlatform[]): string` (`prompts.platforms.ios | android | both`).

- [ ] **Step 1: Write the failing tests**

```ts
// MobileBetaDialog.test.tsx (mocks as TryFeaturesCard.test.tsx; navigator.clipboard.writeText stubbed)
it('lists only the open platforms, with a QR code of the join page', () => {
  act(() => useFeaturePrompts.setState({ betaDialog: true, platforms: ['ios'], facts: testFacts({ betaOffered: true, platforms: ['ios'] }) }));
  render(<MobileBetaDialog />);
  const dialog = screen.getByRole('dialog', { name: 'Sokuji on your phone (beta)' });
  expect(within(dialog).getByRole('img', { name: 'QR code of the join page' })).toBeTruthy();
  expect(within(dialog).getByText('1. Install TestFlight from the App Store. 2. Open the invite link and follow the prompts.')).toBeTruthy();
  expect(within(dialog).queryByText(/Google group/)).toBeNull();
  expect(dialog.textContent).not.toMatch(/\d+ tester/);
});
it('shows Android’s steps and its Google account line when Android is open', () => { /* platforms ['android'] */ });
it('copies the join page link and closes', async () => {
  // 'Copy link' → navigator.clipboard.writeText(MOBILE_JOIN_PAGE), label becomes 'Copied', prompt_clicked { prompt: 'mobile_beta', action: 'copy_link' };
  // 'Close' → betaDialog false, prompt_dismissed { prompt: 'mobile_beta' }
});
// TryFeaturesCard.test.tsx
it('has a beta row only on the hosted service with a platform open', () => {
  // facts betaOffered + ['android','ios'] → 'Sokuji on your phone (beta). Open on iPhone and Android. Kizuna AI hosted service only.';
  // 'How to join' → card closed, betaDialog true, betaPlatformsDismissed ['android','ios'] stored; betaOffered false → no row
});
// IdleHint.test.tsx
it('⑥ announces a newly opened platform once', () => {
  act(() => useFeaturePrompts.setState({ slot: 'mobile_beta_hint', facts: testFacts({ betaOffered: true, platforms: ['android', 'ios'] }, { batchSeen: FEATURE_BATCH, betaPlatformsDismissed: ['ios'] }) }));
  render(<IdleHint />);
  expect(screen.getByText('Sokuji for iPhone and Android is open for testing (Kizuna AI hosted service only).')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'How to join' }));
  expect(useFeaturePrompts.getState().betaDialog).toBe(true);
  expect(stored('prompts.betaPlatformsDismissed')).toEqual(['android', 'ios']);
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/components/FeaturePrompts`
Expected: FAIL — `MobileBetaDialog` not found; no beta row; no ⑥.

- [ ] **Step 3: Implement**

- `MobileBetaDialog.tsx`: a `Modal` titled `prompts.beta.title` while `betaDialog && facts?.betaOffered`; `prompts.beta.line`; `<QrCode value={MOBILE_JOIN_PAGE} label={t('prompts.beta.qr', …)} />`; one block per open platform (`prompts.platforms.ios` + `prompts.beta.iosSteps`; `prompts.platforms.android` + `prompts.beta.androidSteps` + `prompts.beta.androidNeeds`); footer `prompts.beta.copy` (clipboard; `prompts.beta.copied` after) and `common.close`; `markShown('mobile_beta')` while open.
- Card row: `prompts.card.beta` with `platformsText`, action `prompts.beta.howToJoin` → `closeCard()` then `openBetaDialog()` (`prompt_clicked { action: 'mobile_beta' }`).
- `IdleHint.tsx`: while `showing('mobile_beta_hint', slot, facts)`, `prompts.betaHint` with `platformsText`, `prompts.beta.howToJoin` → `dismissBetaHint(platforms)` + `openBetaDialog()` (`action: 'how_to_join'`), and × → `dismissBetaHint(platforms)` + `prompt_dismissed`.
- `PromptHost.tsx`: renders `<MobileBetaDialog />`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/components/FeaturePrompts src/locales`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/components/FeaturePrompts src/locales
git commit -m "feat(prompts): invite hosted users to the mobile beta when a platform opens"
```

---

### Task 10: End to end

**Files:**
- Create: `e2e/specs/feature-prompts.spec.ts`
- Modify: `e2e/README.md` (one line on `baseStorage(…, { prompts: 'new' })`)

**Interfaces:**
- Consumes: Task 2's `baseStorage(provider, { prompts: 'new' })`; `mainAction` (`e2e/support/app.ts`).

- [ ] **Step 1: Write the spec**

```ts
// An upgraded user (a setup record, no prompt keys) meets the card once; a session afterwards brings no other prompt,
// and a session of a minute or more ends with the saved row.
test('the card once, then only the saved row', async ({ launchApp }) => {
  test.setTimeout(240_000);
  const sokuji = await launchApp({ seed: { storage: baseStorage('fake', { prompts: 'new' }) } });
  const { page, userData } = sokuji;
  const card = page.getByRole('dialog', { name: 'Try these features' });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole('button', { name: 'Got it' }).click();
  await expect(card).toHaveCount(0);
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await mainAction(page).click();
  await page.waitForTimeout(62_000);
  await mainAction(page).click();
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByText('Saved to History: you can play it back, view the transcript and write notes.')).toBeVisible({ timeout: 15_000 });
  await expect(card).toHaveCount(0);
  await expect(page.locator('.prompt-hint')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'History', exact: true })).toBeVisible();   // no dot: its name would carry the reason
  await page.getByRole('button', { name: 'Open this record' }).click();
  await expect(page.locator('.record-page')).toBeVisible();
  expect(sokuji.errors).toEqual([]);
  await sokuji.close();
  const again = await launchApp({ userData });
  await expect(mainAction(again.page)).toBeEnabled({ timeout: 30_000 });
  await again.page.waitForTimeout(3_000);
  await expect(again.page.getByRole('dialog', { name: 'Try these features' })).toHaveCount(0);
  await again.close();
});
```

- [ ] **Step 2: Build and run it**

Run: `npm run e2e:build && npm run e2e -- feature-prompts`
Expected: 1 passed. (If the fake session keeps no recording on this machine, the row reads "Saved to History: you can view the transcript and write notes." — assert whichever `readHistory(userData)[0].tracks.length` implies.)

- [ ] **Step 3: Run the whole suites**

Run: `npx vitest run` then `npm run e2e`
Expected: all pass; no existing spec meets a prompt (they seed `PROMPTS_SEEN`).

- [ ] **Step 4: Commit**

```bash
git add e2e/specs/feature-prompts.spec.ts e2e/README.md
git commit -m "test(e2e): an upgraded user sees the card once and the saved row after a session"
```

Manual check before release (spec, Testing): every prompt at the smallest window and the largest text setting, in English, Chinese and Arabic (RTL).
