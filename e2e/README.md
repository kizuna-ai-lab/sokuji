# End-to-end tests (desktop)

Playwright drives the real Electron app. Each test starts its own app on its own
user-data directory, so nothing here touches your settings, your history or a
Sokuji you have open.

```bash
npm run e2e:build   # the E2E build: build/ and dist-electron/
npm run e2e         # every spec in e2e/specs
npm run e2e -- session-to-history   # one spec
npm run e2e:long    # the meeting-length session (15 minutes; E2E_LONG_MINUTES=3 for a shorter one)
E2E_SONIOX_KEY=... npm run e2e:real   # every spec against real services (each skipped without what it needs)
E2E_SONIOX_KEY=... npm run e2e:real -- real-soniox.spec          # the meeting-length Soniox session alone
E2E_SONIOX_KEY=... npm run e2e:real -- real-mixed-line-up -g "own key"   # Soniox with an own key, read by Edge
E2E_ACCOUNT_EMAIL=... E2E_ACCOUNT_PASSWORD=... npm run e2e:real -- real-mixed-line-up -g "Kizuna AI"   # needs the hosted build, below
```

Node 22.20 or newer (the history reader uses `node:sqlite`; 22.19's has a bug).

Rebuild after changing anything under `src/` or `electron/`. A failed test keeps
its trace and a screenshot in `e2e/test-results/` (`npx playwright show-trace <trace.zip>`)
and leaves its user-data directory in the system temp directory (`sokuji-e2e-*`).

Linux: the app is started with `--no-sandbox`, and drawn on a virtual 1920×1080
screen (`--ozone-platform=headless`): a run shows no window and leaves the keyboard
and mouse alone, so the machine stays usable while it runs. To watch the windows,
set `SOKUJI_E2E_HEADED=1`; they open on `DISPLAY` (`:1` when it is not set).

Linux: saved keys are kept as on a computer without a keyring, so a run never asks to unlock this machine's.
`SOKUJI_E2E_KEYRING=1 npm run e2e -- key-vault` checks them with the machine's own keyring.

```bash
SOKUJI_E2E_HEADED=1 npm run e2e -- session-to-history   # one spec, with its windows on the desktop
```

A spec whose title carries `@long` is left out of `npm run e2e` and run by `npm run e2e:long`. The long session
plays the fake service's long script for fifteen minutes and checks what only shows with time: every sentence kept,
a recording as long as the meeting that plays to its end, and the page's memory (as the system counts it) not
running away. Its readings are attached to the report as annotations.

A spec whose title carries `@real` talks to a real service and is run by `npm run e2e:real` only; each is skipped
without what it needs from the environment.

`real-soniox.spec.ts` types a Soniox key (`E2E_SONIOX_KEY`) into Settings as a user would, then holds a fifteen-minute Japanese-to-English
session: the repository's eight recorded sentences are played into the microphone in rounds, with over a minute of
silence in the middle, and the record must carry the words heard and translated before and after it, nothing made up
during it, and a whole recording. It costs fifteen minutes of Soniox usage a run. The test leaves the key nowhere: that spec records no trace, and the app's settings
(where the app keeps the key) are deleted from its user-data directory when it ends, passed or failed.

`real-mixed-line-up.spec.ts` runs a line-up of two services: Soniox transcribes and translates, Edge reads the
translations aloud. The eight sentences are said twice (about two minutes of usage a test). Each test checks that
the sentences are heard and translated, that History holds one record whose stages name both services, and that no
connection to Soniox's own voice is opened. Two tests:

- Soniox with an own key (`E2E_SONIOX_KEY`), on the ordinary E2E build.
- Kizuna AI's Soniox, signed in through the title bar as a user signs in (`E2E_ACCOUNT_EMAIL`,
  `E2E_ACCOUNT_PASSWORD`: a test account with a balance). It needs an E2E build that offers the hosted service and
  knows its address:

  ```bash
  VITE_ENABLE_KIZUNA_AI=true VITE_BACKEND_URL=<the backend's address> npm run e2e:build
  ```

  On the ordinary E2E build this test is skipped: that build shows no sign-in. Build the ordinary one again
  afterwards (`npm run e2e:build`) before running the rest of the suite.

Neither records a trace or a screenshot, and both delete the page's storage and the session's cookies from the
user-data directory when they end (`forgetSecrets`), passed or failed. Credentials are read from the environment
only; never put them in a file of the repository.

`real-moss.spec.ts` types a MOSS key (`E2E_MOSS_KEY`) into Settings, a wrong one first, has MOSS read the fake service's
translations aloud in a session, then lists its voices, searches them and plays one's sample. All of it goes through the app's own
scheme from the built `file://` page, which only this spec exercises. It costs a few sentences of speech a run.

`real-local-turns.spec.ts` is an opt-in before/after measurement of the local recognizers (Whisper base and Voxtral 4B on
WebGPU, SenseVoice Nano on WASM) on the eight Japanese sentences, run with the same models, settings and clips on two builds.
Each run writes how many sentences were heard and translated, each segment's start and end, and the delay from the end of the
clip to its text; `node scripts/dev/turn-fixtures/compare-runs.mjs <before> <after>` judges the two folders against the before
side's own run-to-run spread. It runs on a profile you name (`E2E_LOCAL_PROFILE`, never deleted) that holds the downloaded
models, needs a hardware WebGPU adapter for the WebGPU recognizers, and downloads models in its prepare step. It builds,
opens windows and downloads, so it is run by hand, never in CI. The spec's header comment is the runbook.

`real-local-turn-detection.spec.ts` is the pass/fail check of the same change: for each recognizer on the shared turn
detection (Whisper base on WebGPU, SenseVoice Nano and Moonshine Base JA on sherpa-onnx, Voxtral 4B, and Local Native with Whisper
base) it runs three sessions in one app on the eight Japanese sentences: automatic turns (every sentence heard, no turn empty),
then, stopped and started again, one unbroken utterance of about a minute (cut at the model's limit, nothing lost), then
push-to-talk (one turn per press, none for a press with nothing said). A sentence counts as heard by any of several of its
words, so a small model mishearing one word is not read as lost audio. The translation and the voice are the E2E build's
fakes. It needs `E2E_LOCAL_PROFILE` (the models, about 3.5 GB, are downloaded into it once with `E2E_LOCAL_PREPARE=1`),
a hardware WebGPU adapter for the WebGPU recognizers, and for Local Native the native engine in `resources/native`
(`npm run fetch:native`). `E2E_LOCAL_ASR` picks some of the recognizers.

`playback-speed.spec.ts` plays the fake service's `flood` script (an exchange every two seconds, each with 2.6 s of speech holding a 0.6 s
pause: speech arriving at 1.3 times real time) with diagnostic logs on, three times: in auto speed, at a fixed 1.0 and at a fixed 1.5 (the settings are seeded). In auto speed the Logs
panel (read through its Copy button) must show `playback.speed` frames whose rate went above 1 and whose pauses were trimmed, and no
`playback.speed.unavailable`: the stretch worker started in the built, `file://` page. At a fixed 1.0 nothing is trimmed or stretched; at a fixed 1.5 the summary says
`speed_mode: 'fixed'` and the mean rate is 1.5.

`real-playback-speed.spec.ts` (`@real`) is the same check against Soniox, English to Japanese, on a continuous English recording
(`E2E_SPEED_SOURCE`, a 16-bit mono PCM WAV; `E2E_SONIOX_KEY`), once in auto speed and once at a fixed 1.0. Each run prints its
`playback.speed.summary` and the per-ref engine factors as a `SPEED_RESULT` line and attaches them to the report; about four
minutes of Soniox usage a run. The key is typed into Settings and deleted from the profile afterwards, as in `real-soniox.spec.ts`.
In auto speed it asserts per ref that the per-clip engine factor times the client rate (the frame's `cap_max`) stays within the seeded maximum (the summary's `speed_setting`); it does not
compare lag between the runs, since they receive different amounts of speech.

The same stretch worker inside a browser extension page, under the extension's CSP, is checked by
`scripts/dev/speed-probe/extension-csp-check.mts` (headed Chromium on the built `extension/dist`; the header says how to run it).

`real-native-session.spec.ts` runs whole sessions on the native engine with small real models (Whisper base, Qwen 2.5 0.5B,
Pocket TTS (English), MOSS-TTS-Nano; about 1.3 GB): all three stages native, Japanese to English, with the engine kept off the
network (`HF_HUB_OFFLINE=1`), and the fake transcriber's English translated and read aloud in Japanese by the native engine.
It needs `E2E_NATIVE_PROFILE` (filled once with `E2E_NATIVE_PREPARE=1`) and the native engine in `resources/native`.

`real-trial.spec.ts` checks that the Trial tab's picture is true, on three recorded Japanese sentences run twice: with a service
that cuts speech (Soniox, `E2E_SONIOX_KEY`) each line stands at the end of a sentence, the two tries agree, and a shorter
"Wait before speaking" is a shorter lane; with one that never cuts (Gemini Live Translate, `E2E_GEMINI_KEY`) there are arrivals and no
line; on the native engine (`E2E_NATIVE_PROFILE`, the profile of `real-native-session.spec.ts`) the pause before a cut is seen. Nothing
may reach History or an audio output. About a minute of use of each service a run; the keys are deleted from the profile afterwards.

All of these are run by hand on a machine you are at, never in CI; each spec's header comment is its runbook.

## The E2E build

`vite build --mode e2e` is the production bundle with a few compile-time
differences, all behind `import.meta.env.MODE === 'e2e'`, which a release build
folds to `false`:

| Where | What changes |
|---|---|
| `electron/main.js` | Loads `build/index.html` although the app is not packaged (no dev server, no DevTools, web security on). Does not create or clean the system's virtual audio devices. Does not check for updates. |
| `src/providers/registry.ts` | Keeps the five fake providers (`src/providers/fake`), and lets a line-up name them (`CATALOGUED`). |
| `src/config/analytics.ts` | Never reports. |
| `vite.react-grab.ts` | The development toolbar stays out. |

Why not the development build: it opens DevTools, turns web security off, signs
in from another origin and is tied to port 5173. Why not the packaged app: the
fake providers are not in it, and packaging takes minutes. Both of them clean
and recreate the `sokuji_*` virtual audio devices at startup, which takes the
audio away from any Sokuji already running on the machine.

## What a test gets (`e2e/support`)

- `test` from `support/test.ts` gives a spec `launchApp({ seed, userData, env })` (`env`: more environment for the app,
  such as `HF_HUB_OFFLINE: '1'`). It returns `{ app, page, userData, errors, close, kill, … }`.
  A new directory is a first run; passing the directory of an app that was closed is a restart on the same state.
  Every app a test started is killed when the test ends, passed or failed; the user-data directories of a test that passed are deleted.
- The launch refuses anything but the E2E build (it looks for the build's marker in `dist-electron/main.js`): a release or
  development build started from here would clean and recreate the system's virtual audio devices.
- `baseStorage('fake')` is the seed every session test wants: the setup wizard and the tour are done,
  the interface is English, noise suppression is off (the enhanced mode sometimes removes seconds of the
  injected microphone's tone from the recording), the fake provider runs every stage.
  Another interface language: `{ ...baseStorage('fake'), i18nextLng: 'ja' }`.
  The feature prompts (the Try these features card, the hints) are seeded as already seen; `baseStorage('fake', { prompts: 'new' })`
  leaves them as an upgraded user who has seen none has them (`feature-prompts.spec.ts`).
- `sokuji.kill()` ends the process at once (a crash); launch again on the same `userData` to test recovery.
- `downloadNative(page, modelId)` from `support/native.ts` downloads a native model from its card on Local models and
  storage's native engine tab (the page open there).
  The seeded settings are written to disk at launch, so they survive a kill; settings changed later through the app are
  on disk only when Chromium gets to them (seconds), as for a user.
- `sokuji.answerSaveDialog(path)` / `answerOpenDialog(paths)` set what the system dialog answers (`null` is Cancel);
  Playwright cannot click a native dialog.
- `mainAction(page)` is the Start / End session button. A session is on when it says "End Session"; wait for that,
  not for time (a start can be held some seconds by a session that has just ended on the same account).
- `support/speech.ts` holds the repository's eight recorded Japanese sentences for a spec against a real service:
  `clip(name)`, `say(page, clip)`, and `heardAndTranslated(record, spoken)`, which counts them in a record.
- `support/trial.ts` drives the Trial tab: `openTrial`, `record`, `tryOver` and `again`; `readTrial(page)` is what the app holds of
  the tries, their traces and recordings. `watchOutputs(page)` then `outputs(page)` tell the loudest sound sent to each audio output.
- `launchApp({ muted: true })` drops all the app plays before the computer's devices; `outputs` hears it all the same.
- `enterSecret(field, key)` (`support/keys.ts`) enters a real key or a password. Never `fill` one: the HTML report names that
  step by its value, even with traces and screenshots off. Then wait with `secretAccepted`, or `sonioxKeyWorks`: a failed
  assertion on a locator puts what the page's fields hold into the report.
- `forgetSecrets(userData)` deletes what a profile keeps of a key or a sign-in; call it in `finally` in a spec that
  typed a real key or signed in.
- `fakeOpenAi(sokuji)` (`support/openai.ts`) answers the app's requests to api.openai.com from the test, in the page's network
  layer: notes (a chat-completions request) and the key check (the model list). The app is not changed and nothing leaves the
  machine. By default every notes prompt gets a usable answer; `answerChat(...)` swaps in a refusal (`{ status, message }`) or
  no answer at all (`{ hang: true }`); `requests` is what the app sent. The user's key is seeded as `settings.openai.apiKey`,
  where versions before the key vault kept it: the launch moves it into the vault, so each such spec exercises that too.
- `seedHistory(userData, records)` (`support/seed.ts`) writes closed records into History with the app's own store before the
  app starts (`newUserData()` first, then `launchApp({ userData, seed })`). Notes need a record of a minute or more, and no test
  should wait a minute for one. `meeting(18)` is eighteen sentences ten seconds apart.
- `fakeTranscription(sokuji)` (`support/transcription.ts`) is the file transcription service (importing a file, transcribing
  a record again), faked. That service is called from the app's **main process**, which the page's network routes do not
  reach, so the app is launched with `launchApp({ fakeServices: true })`: `support/main/fake-services.cjs` is then loaded into
  the main process before the app (`electron -r`), and sends each request by its host to the fake registered for it. Any other
  request leaving the main process is refused and listed by `refused()`, so a service without a fake shows up at once. The
  test speaks of no particular service: `answerWith({ sentences })`, `{ hold: true }` (stays at "transcribing" until
  `release()`), or `{ fail: 'no-credit' | 'bad-key' | 'unreadable' | 'service' }`. An answer is for the transcriptions
  started after it: each keeps the one it started with. `kept()` is what the service still holds (the app deletes its
  uploads and jobs when done). Fakes are registered under their service's id in the line-up, and
  `fakeTranscription` takes the one for the line-up's transcription service. Soniox is the one registered today
  (`support/main/transcription-soniox.cjs`); another service is another file there, registered in `fake-services.cjs`.
  `addTranscriptionKey(sokuji)` puts the key in from Settings, as a user does.
- `e2e/fixtures/audio/` holds a few seconds of the same repository recording in each format a file may come in
  (`make.sh` makes them; the m4a and AC-3 ones were made on macOS). Never use synthesised speech for them.
- `readHistory(userData)` reads `history/history.db` from disk. Call it after `close()`. Segments carry `openedAt` and, where the
  service gave them, `startMs`/`endMs`.
- `launchApp({ userData })` on a directory whose name does not start with `sokuji-e2e-` is a profile of your own: the suite never
  deletes it, so it can keep downloaded models between runs.

## The microphone

`--use-fake-device-for-media-stream` gives the app a device to select. The audio
itself is injected in the page (`support/page/mic.js`, an init script):
`getUserMedia` answers with a looping buffer. Chromium's
`--use-file-for-fake-audio-capture` is silent under Electron 44. The app's
constraints (echo cancellation, noise suppression) do not apply to the injected
stream.

The fake provider speaks from its script, not from the microphone, so what the
conversation shows does not depend on the injected sound; the recording does.

What is read aloud is not in the record. A spec that must see it seeds
`'settings.common.keepReplayAudio': 'true'`: a translation's row then has a
"Play this item's audio" button, enabled once audio for that row has arrived
(`mixed-line-up.spec.ts`, where the audio is the fake voice's).

## Writing a spec

- Name the test after the behaviour it checks, in words a reader of the repository understands (no tracker or checklist ids).
- Wait for what the user would see (`expect(locator).toBeVisible()`), not for time.
- Find elements by role and name (the interface is English); add a `data-testid` where that is not enough.
- Scripts that run in the page are plain `.js` files or source text. A function passed from a `.ts` file
  is transpiled by the runner and carries helpers the page does not have.
- Register init scripts after the window exists (`launch` does); added earlier, they are not applied to it.
- One worker: the apps share the machine's display and audio.
- The microphone plays a synthetic tone. For real speech seed `'e2e.mic': 'speech'` and play clips with
  `navigator.mediaDevices.__e2eSay(pcm16Base64, rate)` from the page (see `real-soniox.spec.ts`).

Not covered here: the other side's audio (system capture), the balance,
Kizuna AI's own notes service, real providers other than Soniox and Edge. The sign-in is used by one `@real` test only.
Transcribing files through Kizuna AI's Soniox is not covered end to end, because the suite has no sign-in; unit tests cover the main-process path against a faked service.
