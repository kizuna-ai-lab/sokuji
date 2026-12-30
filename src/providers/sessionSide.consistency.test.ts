/**
 * A provider's session side — its `adapter.ts`, the file that runs its
 * voice where the voice is a unit of its own, and every file of its own
 * folder they reach by a value import — follows the rules
 * CLAUDE.md sets for adapters (F17): it never imports a store or the
 * reporter (an adapter cannot know which leg it serves; it says what
 * happened through its events — `degraded`, `failed`, `closed`, `frame`),
 * and every timer it runs reads the request's clock (the F9 convention),
 * never a global one or the wall clock.
 *
 * Not the session hooks (`prepare`, `admit`, `acquire`, `startBoth`), by
 * the spec (Stage 2 foundation, choice 11):
 * - they may read the provider's own stores ("A provider's own stores are
 *   its own business"; LocalInference's `admit` no longer does: it
 *   budgets by the device's models the run hands it);
 * - they run on the runner's side of a run, not inside one leg's session,
 *   so a failure becomes the run's refusal, `end(notice)` or a release the
 *   runner reports;
 * - what they must not read — the live stores the run's shape froze — they
 *   are handed as `shape`, and `acquire`'s timers read `ctx.clock`.
 *
 * The limit: a module outside the provider's folder (`src/lib/**`) is not
 * followed — the spine's modules are held by their own rules.
 *
 * Also: only test-only modules import the adapter test kit or a
 * provider's fixtures (cases 6 and 7).
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';

const REPO_ROOT = resolve(__dirname, '../..');
const parse = (source: string, fileName: string) =>
  ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

/** The specifiers a file imports or re-exports as values: `import type`, and a named import whose every name is `type`, are not. */
function valueImports(source: string, fileName = 'scan.ts'): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const typeOnly = clause?.isTypeOnly === true
        || (clause !== undefined && clause.name === undefined && named !== undefined && ts.isNamedImports(named)
          && named.elements.length > 0 && named.elements.every((e) => e.isTypeOnly));
      if (!typeOnly) out.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      out.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      out.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(source, fileName));
  return out;
}

const TIMERS = new Set(['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame']);
const GLOBALS = new Set(['window', 'globalThis', 'self']);

/** The global timers and wall-clock reads a file calls. */
function globalTimerCalls(source: string, fileName = 'scan.ts'): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee) && TIMERS.has(callee.text)) out.push(callee.text);
      else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
        const target = callee.expression.text;
        const name = callee.name.text;
        if ((target === 'Date' || target === 'performance') && name === 'now') out.push(`${target}.now`);
        else if (GLOBALS.has(target) && TIMERS.has(name)) out.push(`${target}.${name}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(source, fileName));
  return out;
}

const FORBIDDEN = [/(^|\/)stores\//, /(^|\/)lib\/diagnostics\/report$/];

/** A relative specifier from `from` as a repo-relative file; null when it is not relative or not found. */
function resolveFile(root: string, from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = join(dirname(from), spec);
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx'), base]) {
    const rel = candidate.split('\\').join('/');
    if (existsSync(join(root, rel)) && statSync(join(root, rel)).isFile()) return rel;
  }
  return null;
}

/**
 * A provider's voice, where it is a unit of its own, runs a session beside the adapter's and is held to the same
 * rules: the file that runs it, by provider folder. Soniox's is `speech.ts` (`LegSpeech`); its speech unit
 * (`ttsUnit.ts`) wraps it and also builds the voice's config, which is the settings side. The local provider's is
 * `speechSession.ts`; its speech unit (`speechUnit.ts`) resolves the voice through this device's models, which the
 * run hands it (`shared.localModels`), the settings side.
 */
const VOICE_SESSIONS: Readonly<Record<string, readonly string[]>> = {
  'src/providers/soniox': ['speech.ts'],
  // Local Native's voice as a unit of its own (#578): its unit (`speechUnit.ts`) resolves the voice from the native facts the run hands it.
  'src/providers/local_native': ['speechSession.ts'],
  // MOSS only speaks: its session is all it has.
  'src/providers/moss': ['speech.ts'],
};

/**
 * A provider's translation, where it is a unit of its own (a unit that only translates another unit's source), runs
 * a session beside the adapter's too, and is held to the same rules: the file that runs it, by provider folder. The
 * local provider's is `translationSession.ts`; its translation unit (`translationUnit.ts`) resolves the engine from
 * the line-up the run froze and this device's models (`shared.lineUp`, `shared.localModels`), the settings side. The
 * fake translator's is `translatorSession.ts`; its unit and provider (`translator.ts`) reach the fake's definition
 * and its scripts, the settings side.
 */
const TRANSLATION_SESSIONS: Readonly<Record<string, readonly string[]>> = {
  'src/providers/fake': ['translatorSession.ts'],
  // Local Native's translation as a unit of its own (#578): its unit (`translationUnit.ts`) resolves the model from the native facts the run hands it.
  'src/providers/local_native': ['translationSession.ts'],
  // The text models' sessions are their adapters (text models, part B): each starts the shared session of
  // `src/lib/textModel/translation.ts`, which `TEXT_MODEL_SESSION` below holds to the same rules.
  'src/providers/openai_text': ['adapter.ts'],
  'src/providers/gemini_text': ['adapter.ts'],
  'src/providers/openai_compatible': ['adapter.ts'],
};

/**
 * The engine-backed translation and speech sessions live in `src/lib/local-inference/sessions/`, shared by any provider
 * that runs a local engine (the local provider, the Bing and Edge providers), so they sit outside every provider's
 * folder: the walk follows into this folder, and the files that start a session are seeded by the provider that runs
 * them. Every file of it is held to the same rules ("no store, no reporter", no global timer) whichever provider reaches it.
 */
const SHARED_SESSIONS_DIR = 'src/lib/local-inference/sessions';
const SHARED_SESSIONS: Readonly<Record<string, readonly string[]>> = {
  'src/providers/localInference': [`${SHARED_SESSIONS_DIR}/speechSession.ts`, `${SHARED_SESSIONS_DIR}/translationSession.ts`],
  // Bing's session is the shared translation session: it has no adapter of its own.
  'src/providers/bing': [`${SHARED_SESSIONS_DIR}/translationSession.ts`],
  // Edge's session is the shared speech session: it has no adapter of its own either.
  'src/providers/edge': [`${SHARED_SESSIONS_DIR}/speechSession.ts`],
};

/** Providers that keep no `adapter.ts`: their session is a shared one outside their folder, or a voice alone (MOSS). */
const NO_ADAPTER: ReadonlySet<string> = new Set(['src/providers/bing', 'src/providers/edge', 'src/providers/moss']);

/** Every `.ts` file of the shared sessions folder: each is held to the rules whichever provider reaches it. */
const sharedSessionFiles = (root: string): string[] => readdirSync(join(root, SHARED_SESSIONS_DIR))
  .filter((entry) => /\.tsx?$/.test(entry) && !/\.(test|d)\.tsx?$/.test(entry))
  .map((entry) => `${SHARED_SESSIONS_DIR}/${entry}`);

/**
 * The text models' one session, outside any provider's folder (a provider never imports another's), and the client
 * it asks with: held to the session side's rules by name, since the walk does not follow `src/lib`.
 */
const TEXT_MODEL_SESSION = ['src/lib/textModel/translation.ts', 'src/lib/textModel/client.ts', 'src/lib/textModel/prompt.ts', 'src/lib/textModel/desktopTransport.ts'];

/**
 * `dir/adapter.ts`, the files that run the provider's voice and its translation, and every file of `dir` they reach
 * by value imports.
 */
function sessionSide(root: string, dir: string): string[] {
  const seen = new Set([
    ...(NO_ADAPTER.has(dir) ? [] : [`${dir}/adapter.ts`]),
    ...[...(VOICE_SESSIONS[dir] ?? []), ...(TRANSLATION_SESSIONS[dir] ?? [])].map((file) => `${dir}/${file}`),
    ...(SHARED_SESSIONS[dir] ?? []),
  ]);
  const queue = [...seen];
  while (queue.length > 0) {
    const file = queue.shift()!;
    for (const spec of valueImports(readFileSync(join(root, file), 'utf-8'), file)) {
      const next = resolveFile(root, file, spec);
      if (next && (next.startsWith(`${dir}/`) || next.startsWith(`${SHARED_SESSIONS_DIR}/`)) && !seen.has(next)) { seen.add(next); queue.push(next); }
    }
  }
  return [...seen].sort();
}

/** `file: specifier` for every store or reporter a session side imports as a value. */
const storeOffenders = (root: string, dir: string) => sessionSide(root, dir).flatMap((file) =>
  valueImports(readFileSync(join(root, file), 'utf-8'), file).filter((s) => FORBIDDEN.some((re) => re.test(s))).map((s) => `${file}: ${s}`));

/** `file: call` for every global timer or wall-clock read on a session side. */
const timerOffenders = (root: string, dir: string) => sessionSide(root, dir).flatMap((file) =>
  globalTimerCalls(readFileSync(join(root, file), 'utf-8'), file).map((call) => `${file}: ${call}`));

const providerDirs = () => readdirSync(join(REPO_ROOT, 'src/providers'))
  .map((entry) => `src/providers/${entry}`)
  .filter((dir) => statSync(join(REPO_ROOT, dir)).isDirectory());

/**
 * Test-only modules (Stage 2 foundation, choice 10 and the kit rule): a
 * test file; a module of the kit itself, or a provider's fixtures; or a
 * test-only helper — a module with at least one importer, all of whose
 * importers are test-only (as `src/providers/localInference/fakeEngines.ts`
 * is). A module nothing imports is not a helper. An import cycle outside
 * the tests is not test-only.
 */
function testOnlyModules(files: readonly string[], importers: ReadonlyMap<string, ReadonlySet<string>>, isTest: (f: string) => boolean, inKit: (f: string) => boolean): Set<string> {
  const memo = new Map<string, boolean>();
  const visiting = new Set<string>();
  const check = (file: string): boolean => {
    const known = memo.get(file);
    if (known !== undefined) return known;
    if (isTest(file) || inKit(file)) { memo.set(file, true); return true; }
    if (visiting.has(file)) return false;
    visiting.add(file);
    const from = [...(importers.get(file) ?? [])];
    const answer = from.length > 0 && from.every(check);
    visiting.delete(file);
    memo.set(file, answer);
    return answer;
  };
  return new Set(files.filter(check));
}

const isTest = (f: string) => /\.test\.tsx?$/.test(f);
/** The kit, each provider's fixtures (`src/providers/<name>/testing.ts`) and any `*.testing.ts` (the recorded sessions' replay, Stage 2 translation cuts): whatever imports one must itself be test-only. */
const inKit = (f: string) => f.startsWith('src/lib/contract/testing/') || /^src\/providers\/[^/]+\/testing\.ts$/.test(f) || /\.testing\.ts$/.test(f);

/** Every `.ts` / `.tsx` under `src` (no `.d.ts`), the files each imports by value (resolved), and who imports each. */
function importGraph(root: string): { files: string[]; importers: Map<string, Set<string>>; targets: Map<string, string[]> } {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(root, dir))) {
      const rel = `${dir}/${entry}`;
      if (statSync(join(root, rel)).isDirectory()) walk(rel);
      else if (/\.tsx?$/.test(entry) && !entry.endsWith('.d.ts')) files.push(rel);
    }
  };
  walk('src');
  const importers = new Map<string, Set<string>>();
  const targets = new Map<string, string[]>();
  for (const file of files) {
    const resolved = valueImports(readFileSync(join(root, file), 'utf-8'), file)
      .map((spec) => resolveFile(root, file, spec))
      .filter((target): target is string => target !== null);
    targets.set(file, resolved);
    for (const target of resolved) importers.set(target, (importers.get(target) ?? new Set()).add(file));
  }
  return { files, importers, targets };
}

describe('a provider session side', () => {
  it('every provider keeps its adapter in adapter.ts, and the walk follows its folder', () => {
    for (const dir of providerDirs()) {
      expect(existsSync(join(REPO_ROOT, dir, 'adapter.ts')), `${dir}: ${NO_ADAPTER.has(dir) ? 'has an adapter.ts although its session is a shared one or a voice alone' : 'missing adapter.ts'}`).toBe(!NO_ADAPTER.has(dir));
    }
    // Bing runs the shared translation session; its own folder is the definition (the settings side), none of it the session's.
    expect(sessionSide(REPO_ROOT, 'src/providers/bing')).toEqual(expect.arrayContaining([`${SHARED_SESSIONS_DIR}/translationSession.ts`, `${SHARED_SESSIONS_DIR}/errors.ts`]));
    expect(sessionSide(REPO_ROOT, 'src/providers/bing').filter((f) => f.startsWith('src/providers/bing/'))).toEqual([]);
    // Edge runs the shared speech session, the same way.
    expect(sessionSide(REPO_ROOT, 'src/providers/edge')).toEqual(expect.arrayContaining([`${SHARED_SESSIONS_DIR}/speechSession.ts`, `${SHARED_SESSIONS_DIR}/speech.ts`]));
    expect(sessionSide(REPO_ROOT, 'src/providers/edge').filter((f) => f.startsWith('src/providers/edge/'))).toEqual([]);
    expect(sessionSide(REPO_ROOT, 'src/providers/localInference')).toEqual(
      expect.arrayContaining([
        'src/providers/localInference/adapter.ts',
        'src/providers/localInference/engines.ts',
        'src/lib/local-inference/sessions/errors.ts',
        'src/lib/local-inference/sessions/speech.ts',
        'src/lib/local-inference/sessions/speechSession.ts',
      ]),
    );
    // The local voice's unit reads the models a run hands it to build its config: the settings side, not the session's.
    expect(sessionSide(REPO_ROOT, 'src/providers/localInference')).not.toContain('src/providers/localInference/speechUnit.ts');
    // Local Native (#578): its whole session's adapter and what it drives (which rows are whose, for speaker labels,
    // too), and its translation's and voice's sessions; its voice's session words a missing voice as the shared speech
    // session does, and the walk follows it there; its speech paces streamed audio through the pre-buffer (#199); its
    // finals share out when they were heard as Local Inference's do.
    expect(sessionSide(REPO_ROOT, 'src/providers/local_native')).toEqual([
      'src/lib/local-inference/sessions/heardSpan.ts',
      'src/lib/local-inference/sessions/speech.ts',
      ...['adapter.ts', 'engines.ts', 'preBuffer.ts', 'speakerRows.ts', 'speech.ts', 'speechSession.ts', 'translationSession.ts', 'voice.ts'].map((f) => `src/providers/local_native/${f}`),
    ]);
    // Its units resolve their models from the native facts a run hands them: the settings side.
    for (const f of ['transcriptionUnit.ts', 'translationUnit.ts', 'speechUnit.ts', 'config.ts', 'check.ts', 'provider.ts']) {
      expect(sessionSide(REPO_ROOT, 'src/providers/local_native')).not.toContain(`src/providers/local_native/${f}`);
    }
    // The local translation's session is walked; its unit, which resolves the engine from the models a run hands it, is the settings side.
    expect(sessionSide(REPO_ROOT, 'src/providers/localInference')).toContain('src/lib/local-inference/sessions/translationSession.ts');
    expect(sessionSide(REPO_ROOT, 'src/providers/localInference')).not.toContain('src/providers/localInference/translationUnit.ts');
    const fake = sessionSide(REPO_ROOT, 'src/providers/fake');
    expect(fake).toEqual(expect.arrayContaining(['src/providers/fake/adapter.ts', 'src/providers/fake/synth.ts', 'src/providers/fake/translatorSession.ts']));
    expect(fake).not.toContain('src/providers/fake/script.ts');
    expect(fake).not.toContain('src/providers/fake/translator.ts');

    // Soniox's adapter transcribes and translates; its voice is a session of its own (`speech.ts`, and the TTS stream it runs).
    const soniox = sessionSide(REPO_ROOT, 'src/providers/soniox');
    expect(soniox).toEqual(expect.arrayContaining([
      'src/providers/soniox/adapter.ts',
      'src/providers/soniox/pcmMixer.ts',
      'src/providers/soniox/sideTracker.ts',
      'src/providers/soniox/socket.ts',
      'src/providers/soniox/speech.ts',
      'src/providers/soniox/sttStream.ts',
      'src/providers/soniox/ttsStream.ts',
      'src/providers/soniox/utterances.ts',
    ]));
    // The builder, the check, the settings side and the units' definitions are not the session's: the adapter imports them as types only.
    for (const file of ['check.ts', 'config.ts', 'settings.ts', 'ttsRest.ts', 'voicesClient.ts', 'units.ts', 'ttsUnit.ts']) {
      expect(soniox).not.toContain(`src/providers/soniox/${file}`);
    }

    const gemini = sessionSide(REPO_ROOT, 'src/providers/gemini');
    expect(gemini).toEqual(expect.arrayContaining([
      'src/providers/gemini/adapter.ts',
      'src/providers/gemini/hold.ts',
      'src/providers/gemini/socket.ts',
      'src/providers/gemini/tail.ts',
      'src/providers/gemini/turns.ts',
      'src/providers/gemini/wire.ts',
    ]));
    // The builder, the check, the settings, the definition and the fixtures are not the session's: reached as types only, or not at all.
    for (const file of ['check.ts', 'config.ts', 'settings.ts', 'provider.ts', 'testing.ts']) {
      expect(gemini).not.toContain(`src/providers/gemini/${file}`);
    }

    const ast2 = sessionSide(REPO_ROOT, 'src/providers/volcengine_ast2');
    expect(ast2).toEqual(expect.arrayContaining([
      'src/providers/volcengine_ast2/adapter.ts',
      'src/providers/volcengine_ast2/audioIn.ts',
      'src/providers/volcengine_ast2/decode.ts',
      // The generated codec, reached by its `.js` specifier: scanned like the rest (no timer, no store).
      'src/providers/volcengine_ast2/proto/ast2-proto.js',
      'src/providers/volcengine_ast2/segments.ts',
      'src/providers/volcengine_ast2/socket.ts',
      'src/providers/volcengine_ast2/speech.ts',
      'src/providers/volcengine_ast2/wire.ts',
    ]));
    // The builder, the check, the settings, the view, the definition and the fixtures are not the session's.
    for (const file of ['Ast2Settings.tsx', 'check.ts', 'config.ts', 'provider.ts', 'settings.ts', 'testing.ts']) {
      expect(ast2).not.toContain(`src/providers/volcengine_ast2/${file}`);
    }

    const translate = sessionSide(REPO_ROOT, 'src/providers/openai_translate');
    expect(translate).toEqual(expect.arrayContaining([
      'src/providers/openai_translate/adapter.ts',
      'src/providers/openai_translate/segments.ts',
      'src/providers/openai_translate/socket.ts',
      'src/providers/openai_translate/tail.ts',
      'src/providers/openai_translate/wire.ts',
    ]));
    // The builder, the check, the settings, the view, the definition and the fixtures are not the session's.
    for (const file of ['TranslateSettings.tsx', 'check.ts', 'config.ts', 'provider.ts', 'settings.ts', 'testing.ts']) {
      expect(translate).not.toContain(`src/providers/openai_translate/${file}`);
    }

    // The text models: the session is the adapter alone; the definition, its check and its options are the settings side.
    for (const dir of ['src/providers/openai_text', 'src/providers/gemini_text', 'src/providers/openai_compatible']) {
      expect(sessionSide(REPO_ROOT, dir), dir).toEqual([`${dir}/adapter.ts`]);
    }

    // Gemini Transcribe: the adapter and what it imports; the definition, its check, its settings and its view are the settings side.
    const transcribe = sessionSide(REPO_ROOT, 'src/providers/gemini_transcribe');
    expect(transcribe).toEqual(expect.arrayContaining([
      'src/providers/gemini_transcribe/adapter.ts',
      'src/providers/gemini_transcribe/connection.ts',
      'src/providers/gemini_transcribe/segments.ts',
      'src/providers/gemini_transcribe/wire.ts',
    ]));
    for (const file of ['GeminiTranscribeSettings.tsx', 'check.ts', 'provider.ts', 'settings.ts', 'testing.ts']) {
      expect(transcribe).not.toContain(`src/providers/gemini_transcribe/${file}`);
    }

    const realtime = sessionSide(REPO_ROOT, 'src/providers/openai');
    expect(realtime).toEqual([
      'src/providers/openai/adapter.ts',
      'src/providers/openai/items.ts',
      'src/providers/openai/queue.ts',
      'src/providers/openai/socket.ts',
      'src/providers/openai/wire.ts',
    ]);

    // Palabra's seam is the contract's (Stage 2 Palabra, choice 1): no `socket.ts` of its own. The builder, the check, the settings, the view, the definition and the fixtures are not the session's.
    const palabra = sessionSide(REPO_ROOT, 'src/providers/palabraai');
    expect(palabra).toEqual([
      'src/providers/palabraai/adapter.ts',
      'src/providers/palabraai/audioIn.ts',
      'src/providers/palabraai/items.ts',
      'src/providers/palabraai/languages.ts',
      'src/providers/palabraai/wire.ts',
    ]);

    // OpenAI Live's sockets come from the contract's header seam (Stage 2 OpenAI Live, choice 1): no `socket.ts` of its own. The builder, the check, the settings, the view, the definition and the fixtures are not the session's.
    const live = sessionSide(REPO_ROOT, 'src/providers/openai_live');
    expect(live).toEqual([
      'src/providers/openai_live/adapter.ts',
      'src/providers/openai_live/segments.ts',
      'src/providers/openai_live/wire.ts',
    ]);

    // Qwen LiveTranslate's sockets come from the header seam too. Its storefront detection reaches the adapter as a dependency, so the check stays on the settings side; the builder, the settings, the view, the definition and the fixtures are not the session's.
    const qwen = sessionSide(REPO_ROOT, 'src/providers/qwen_livetranslate');
    expect(qwen).toEqual([
      'src/providers/qwen_livetranslate/adapter.ts',
      'src/providers/qwen_livetranslate/endpoints.ts',
      'src/providers/qwen_livetranslate/segments.ts',
      'src/providers/qwen_livetranslate/wire.ts',
    ]);
  });

  it('reads imports the way the compiler does', () => {
    expect(valueImports("import { a } from './a';")).toEqual(['./a']);
    expect(valueImports("import type { B } from './b';")).toEqual([]);
    expect(valueImports("import { type C } from './c';")).toEqual([]);
    expect(valueImports("import { d, type E } from './d';")).toEqual(['./d']);
    expect(valueImports("import './side';")).toEqual(['./side']);
    expect(valueImports("export { f } from './f';")).toEqual(['./f']);
    expect(valueImports("export type { G } from './g';")).toEqual([]);
    expect(valueImports("const m = await import('./lazy');")).toEqual(['./lazy']);
    expect(valueImports("// import { x } from './x'")).toEqual([]);
  });

  it('finds the global timers and the wall clock, and nothing else', () => {
    expect(globalTimerCalls('setTimeout(f, 1)')).toEqual(['setTimeout']);
    expect(globalTimerCalls('clock.setTimeout(f, 1)')).toEqual([]);
    expect(globalTimerCalls('this.clock.setTimeout(f, 1)')).toEqual([]);
    expect(globalTimerCalls('Date.now()')).toEqual(['Date.now']);
    expect(globalTimerCalls('performance.now()')).toEqual(['performance.now']);
    expect(globalTimerCalls('window.setInterval(f, 5)')).toEqual(['window.setInterval']);
    expect(globalTimerCalls("const s = 'setTimeout(x)'")).toEqual([]);
    expect(globalTimerCalls('// setInterval(f)')).toEqual([]);
  });

  it('a session side imports no store and no reporter as a value', () => {
    expect(providerDirs().flatMap((dir) => storeOffenders(REPO_ROOT, dir))).toEqual([]);
    // Every file of the shared sessions folder, not only those a provider's value imports reach.
    expect(sharedSessionFiles(REPO_ROOT)).toEqual(expect.arrayContaining([
      `${SHARED_SESSIONS_DIR}/translationSession.ts`,
      `${SHARED_SESSIONS_DIR}/speechSession.ts`,
      `${SHARED_SESSIONS_DIR}/speech.ts`,
    ]));
    expect(sharedSessionFiles(REPO_ROOT).flatMap((file) => valueImports(readFileSync(join(REPO_ROOT, file), 'utf-8'), file)
      .filter((s) => FORBIDDEN.some((re) => re.test(s))).map((s) => `${file}: ${s}`))).toEqual([]);
  });

  it("a session side runs no global timer: every timer reads the request's clock", () => {
    expect(providerDirs().flatMap((dir) => timerOffenders(REPO_ROOT, dir))).toEqual([]);
    for (const file of sharedSessionFiles(REPO_ROOT)) expect(globalTimerCalls(readFileSync(join(REPO_ROOT, file), 'utf-8'), file), file).toEqual([]);
    // The walk does not follow `src/lib/**`: the one shared module two session sides cut their segments with, by name (Stage 2 translation cuts, choice 1).
    expect(globalTimerCalls(readFileSync(join(REPO_ROOT, 'src/lib/segmentation/continuousSegments.ts'), 'utf-8'))).toEqual([]);
    // Nor the sentence cutter the local units cut their jobs with (#578 ruling 3).
    expect(globalTimerCalls(readFileSync(join(REPO_ROOT, 'src/lib/segmentation/sentenceCut.ts'), 'utf-8'))).toEqual([]);
    // Nor the text models' shared session and its client: every deadline is the job translator's, on the request's clock.
    for (const file of TEXT_MODEL_SESSION) expect(globalTimerCalls(readFileSync(join(REPO_ROOT, file), 'utf-8'), file), file).toEqual([]);
    // Nor the sidecar clients every native unit drives, by name (#578 ruling 23).
    for (const file of ['SidecarConnection.ts', 'NativeAsrClient.ts', 'NativeTranslateClient.ts', 'NativeTtsClient.ts', 'createNativeVadWorker.ts']) {
      expect(globalTimerCalls(readFileSync(join(REPO_ROOT, 'src/lib/local-inference/native', file), 'utf-8'), file), file).toEqual([]);
    }
  });

  it("the text models' shared session imports no store and no reporter as a value", () => {
    for (const file of TEXT_MODEL_SESSION) {
      expect(valueImports(readFileSync(join(REPO_ROOT, file), 'utf-8'), file).filter((spec) => FORBIDDEN.some((re) => re.test(spec))), file).toEqual([]);
    }
  });

  it('the shared reconnect policy is platform-neutral: no global timer, no wall clock, no platform import', () => {
    // Imported by the mobile app through `vendor/sokuji`, and by the adapter contract (types), so neither file may reach a DOM, React, Electron, a store, the environment probe or the reporter.
    const files = ['src/lib/session/reconnect.ts', 'src/lib/contract/reconnect.ts', 'src/lib/session/reconnectEvents.ts'];
    const platform = [/^react(-dom)?(\/|$)/, /^electron(\/|$)/, /(^|\/)stores\//, /(^|\/)utils\/environment$/, /(^|\/)diagnostics\/report$/];
    for (const file of files) {
      const source = readFileSync(join(REPO_ROOT, file), 'utf-8');
      expect(globalTimerCalls(source, file), `${file}: global timer`).toEqual([]);
      // Type imports count too: `import type` from a store is still a dependency the mobile bundle cannot take.
      const specs = ts.preProcessFile(source, true, true).importedFiles.map((i) => i.fileName);
      expect(specs.filter((s) => platform.some((re) => re.test(s))), `${file}: platform import`).toEqual([]);
      expect(source, `${file}: DOM global`).not.toMatch(/\b(document|navigator|localStorage|window|self)\./);
    }
    // The controls: the scan sees violating modules, in the forms src/lib files actually use.
    const bad = "import { useStore } from '../../stores/providerStore';\nsetTimeout(f, 1); Date.now();\n";
    expect(globalTimerCalls(bad)).toEqual(['setTimeout', 'Date.now']);
    const specsOf = (src: string) => ts.preProcessFile(src, true, true).importedFiles.map((i) => i.fileName);
    const hits = (src: string) => specsOf(src).filter((s) => platform.some((re) => re.test(s)));
    expect(hits(bad)).toEqual(['../../stores/providerStore']);
    expect(hits("import { r } from '../diagnostics/report';\nimport type { E } from 'electron/main';\nimport e from 'electron';\nimport R from 'react';\nimport { env } from '../../utils/environment';")).toEqual([
      '../diagnostics/report', 'electron/main', 'electron', 'react', '../../utils/environment',
    ]);
    expect(hits("import { a } from '../contract/clock';")).toEqual([]);
    const dom = /\b(document|navigator|localStorage|window|self)\./;
    expect("window.addEventListener('online', f)").toMatch(dom);
    expect('self.postMessage(1)').toMatch(dom);
    expect('clock.setTimeout(f, 1)').not.toMatch(dom);
  });

  // It reads and parses every source file of the repository, which a busy CI runner can take past the 5 s default.
  it("only test-only modules import the adapter test kit or a provider's fixtures", () => {
    const { files, importers, targets } = importGraph(REPO_ROOT);
    const testOnly = testOnlyModules(files, importers, isTest, inKit);
    const offenders = files.filter((f) => (targets.get(f) ?? []).some(inKit) && !testOnly.has(f));
    expect(offenders).toEqual([]);
    // The walk's control: it actually traversed the tree.
    expect(files.length).toBeGreaterThan(300);
    // The helper control.
    expect(testOnly.has('src/providers/localInference/fakeEngines.ts')).toBe(true);
    expect(testOnly.has('src/providers/localInference/adapter.ts')).toBe(false);
    // The definition's control, on a synthetic graph.
    const synFiles = ['a.test.ts', 'helper.ts', 'deep.ts', 'app.ts', 'used.ts', 'cyc1.ts', 'cyc2.ts', 'orphan.ts'];
    const synImporters = new Map<string, Set<string>>([
      ['helper.ts', new Set(['a.test.ts'])],
      ['deep.ts', new Set(['helper.ts'])],
      ['used.ts', new Set(['app.ts', 'a.test.ts'])],
      ['cyc1.ts', new Set(['cyc2.ts'])],
      ['cyc2.ts', new Set(['cyc1.ts'])],
    ]);
    const synIsTest = (f: string) => f === 'a.test.ts';
    const synInKit = () => false;
    const synTestOnly = testOnlyModules(synFiles, synImporters, synIsTest, synInKit);
    expect([...synTestOnly].sort()).toEqual(['a.test.ts', 'deep.ts', 'helper.ts']);
  }, 30_000);

  it("the kit rule holds a provider's fixtures to tests (a fixture tree, never the real one)", () => {
    const root = mkdtempSync(join(tmpdir(), 'sokuji-kit-rule-'));
    try {
      mkdirSync(join(root, 'src/providers/gemini'), { recursive: true });
      // The real fixtures, copied alone: their own imports resolve to nothing here, so they import no kit module.
      writeFileSync(join(root, 'src/providers/gemini/testing.ts'), readFileSync(join(REPO_ROOT, 'src/providers/gemini/testing.ts'), 'utf-8'));
      // A scratch copy of a real non-test module, reaching for the fixtures; and a test that may.
      writeFileSync(join(root, 'src/providers/gemini/leak.ts'), `import { KEY } from './testing';\n${readFileSync(join(REPO_ROOT, 'src/providers/gemini/socket.ts'), 'utf-8')}\nexport const leaked = KEY;\n`);
      writeFileSync(join(root, 'src/providers/gemini/leak.test.ts'), "import { KEY } from './testing';\nexport const allowed = KEY;\n");
      const offenders = (kit: (f: string) => boolean) => {
        const { files, importers, targets } = importGraph(root);
        const testOnly = testOnlyModules(files, importers, isTest, kit);
        return files.filter((f) => (targets.get(f) ?? []).some(kit) && !testOnly.has(f));
      };
      expect(offenders(inKit)).toEqual(['src/providers/gemini/leak.ts']);
      // The control: the kit's own folder alone sees nothing here — the fixtures are held because they count as kit.
      expect(offenders((f) => f.startsWith('src/lib/contract/testing/'))).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    // A provider's `testing.ts`, one folder deep; nothing else of that name.
    expect(['src/providers/soniox/testing.ts', 'src/providers/gemini/testing.ts'].every(inKit)).toBe(true);
    expect(['src/providers/testing.ts', 'src/providers/gemini/sub/testing.ts', 'src/providers/gemini/testing.tsx', 'src/lib/testing.ts'].some(inKit)).toBe(false);
  });

  it('the rules catch a violating provider (a fixture tree, never the real one)', () => {
    const root = mkdtempSync(join(tmpdir(), 'sokuji-session-side-'));
    mkdirSync(join(root, 'src/providers/probe'), { recursive: true });
    writeFileSync(join(root, 'src/providers/probe/adapter.ts'), "import { keepAlive } from './proto';\nimport type { T } from './types';\nexport const run = (t: T) => keepAlive(t);\n");
    writeFileSync(join(root, 'src/providers/probe/proto.ts'), "import { useProviderStore } from '../../stores/providerStore';\nexport function keepAlive(t: number) { setInterval(() => useProviderStore.getState(), t); return Date.now(); }\n");
    writeFileSync(join(root, 'src/providers/probe/types.ts'), 'export type T = number;\n');

    expect(sessionSide(root, 'src/providers/probe')).toEqual([
      'src/providers/probe/adapter.ts',
      'src/providers/probe/proto.ts',
    ]);
    expect(storeOffenders(root, 'src/providers/probe')).toEqual([
      'src/providers/probe/proto.ts: ../../stores/providerStore',
    ]);
    expect(timerOffenders(root, 'src/providers/probe')).toEqual([
      'src/providers/probe/proto.ts: setInterval',
      'src/providers/probe/proto.ts: Date.now',
    ]);
  });
});
