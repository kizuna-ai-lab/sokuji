/**
 * Speech cards from audio.cpp's own data (spec docs/superpowers/specs/2026-11-28-audiocpp-tts-families-design.md §6-§7):
 * the pure part of the generator. A family's model spec lists packages (one per checkpoint × precision, each a list of
 * files in a hub repo); the overrides say which packages make which card; docs/gguf.md says which precisions work.
 */
import type { GeneratedTtsRow, TtsCardOverride, TtsFamilyOverride } from '../../electron/engine/catalog/ttsOverrides';

export interface SpecDownload { repo?: string; revision?: string }
export interface SpecPackage {
  id: string;
  format?: string;
  precision: string;
  files: string[];
  default?: boolean;
  download?: SpecDownload;
}
export interface ModelSpec {
  family: string;
  languages?: string[];
  ui?: { recommended_package?: string };
  package_defaults?: { download?: SpecDownload };
  packages: SpecPackage[];
}

/** docs/gguf.md's verdict per precision column ("Pass…", "No (…)", "---"). */
export interface GgufRow { orig: string; b16: string; q8: string }

/** (repo, revision or null for main, repo path) → the file's bytes. */
export type SizeOf = (repo: string, revision: string | null, path: string) => number;

/** The per-family table in docs/gguf.md: `| \`family\` … | refactor | safetensors | orig | 16-bit | q8_0 |`; first row wins. */
export function parseGgufTable(md: string): Map<string, GgufRow> {
  const out = new Map<string, GgufRow>();
  for (const line of md.split('\n')) {
    const m = /^\|\s*`([a-z0-9_]+)`[^|]*\|(.*)\|\s*$/.exec(line.trim());
    if (!m || out.has(m[1])) continue;
    const cells = m[2].split('|').map((c) => c.trim());
    if (cells.length < 5) continue;
    out.set(m[1], { orig: cells[2], b16: cells[3], q8: cells[4] });
  }
  return out;
}

/** Packages a card may offer: GGUF only, no accelerator-specific build, no raw-reference test package (spec §6). */
export function usablePackages(spec: ModelSpec): SpecPackage[] {
  return spec.packages.filter((p) => (p.format ?? 'gguf') === 'gguf' && !/rk3588/.test(p.id) && !/raw_reference/.test(p.id));
}

function verdict(row: GgufRow | undefined, precision: string): string {
  if (!row) return '---';
  if (precision === 'orig') return row.orig;
  if (precision === 'f16' || precision === 'bf16') return row.b16;
  if (precision === 'q8_0') return row.q8;
  return '---';
}

/** Drops every package whose precision docs/gguf.md marks `No (…)` for the family (spec §7). */
export function offeredPackages(packages: SpecPackage[], row: GgufRow | undefined): SpecPackage[] {
  return packages.filter((p) => !verdict(row, p.precision).startsWith('No'));
}

const fileOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const dirOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

function downloadOf(spec: ModelSpec, p: SpecPackage): { repo: string; revision: string | null } {
  const d = { ...spec.package_defaults?.download, ...p.download };
  if (!d.repo) throw new Error(`${spec.family}: package ${p.id} names no repo`);
  return { repo: d.repo, revision: !d.revision || d.revision === 'main' ? null : d.revision };
}

/** The repos whose `main` a family's cards download from (what the generator resolves before pinning); a card with its own
 *  `pin` needs none resolved. */
export function mainRepos(spec: ModelSpec, cards?: readonly TtsCardOverride[]): string[] {
  const wanted = cards?.filter((c) => !c.pin);
  return [...new Set(usablePackages(spec).filter((p) => !wanted || wanted.some((c) => c.packages.test(p.id))).map((p) => downloadOf(spec, p)).filter((d) => d.revision === null).map((d) => d.repo))];
}

type Where = (p: SpecPackage) => { repo: string; revision: string | null };

function packageBytes(spec: ModelSpec, p: SpecPackage, size: SizeOf, where: Where = (x) => downloadOf(spec, x)): number {
  const { repo, revision } = where(p);
  return p.files.reduce((sum, f) => sum + size(repo, revision, f), 0);
}

/**
 * A card's default precision (spec §7): the family's recommended package's precision when the card offers it, else
 * the card's own package marked default, else the smallest offered precision at least as large as the recommended one.
 */
export function defaultQuant(spec: ModelSpec, offered: SpecPackage[], size: SizeOf, where?: Where): string {
  if (offered.length === 0) throw new Error(`${spec.family}: no package to default to`);
  const all = usablePackages(spec);
  const rec = all.find((p) => p.id === spec.ui?.recommended_package) ?? all.find((p) => p.default) ?? all[0];
  if (offered.some((p) => p.precision === rec.precision)) return rec.precision;
  const own = offered.find((p) => p.default);
  if (own) return own.precision;
  const bytes = (p: SpecPackage) => packageBytes(spec, p, size, where);
  const floor = bytes(rec);
  const bySize = [...offered].sort((a, b) => bytes(a) - bytes(b));
  return (bySize.find((p) => bytes(p) >= floor) ?? bySize[bySize.length - 1]).precision;
}

/** A package file's name under the GGUF's folder: `x.json`, or `embeddings/x.safetensors` when it sits below it; null when outside. */
function underDir(file: string, dir: string): string | null {
  if (!dir) return file;
  return file.startsWith(`${dir}/`) ? file.slice(dir.length + 1) : null;
}

/** Every `--pin <repo>=<40-hex commit>` in argv: the commit a pinRevision repo's `main` stands for in this run. */
export function parsePins(argv: readonly string[]): Map<string, string> {
  const pins = new Map<string, string>();
  argv.forEach((a, i) => {
    if (a !== '--pin') return;
    const m = /^([^=\s]+)=([0-9a-f]{40})$/.exec(argv[i + 1] ?? '');
    if (!m) throw new Error(`--pin needs <repo>=<40-hex commit sha>, got ${JSON.stringify(argv[i + 1] ?? null)}`);
    pins.set(m[1], m[2]);
  });
  return pins;
}

/** The commit each of `repos` is pinned to in this run: its explicit --pin, else `lookup(repo)` (the head of its main
 *  branch), which is asked only for a repo with no pin. */
export async function resolvePins(repos: readonly string[], pinned: ReadonlyMap<string, string>,
                                  lookup: (repo: string) => Promise<string>): Promise<Map<string, string>> {
  const pins = new Map<string, string>();
  for (const repo of repos) pins.set(repo, pinned.get(repo) ?? await lookup(repo));
  return pins;
}

/** App language codes only: the spec's "auto", "zh-Sichuan" or full names are not target languages. */
const isAppCode = (l: string) => /^[a-z]{2,3}$/.test(l);

/** One row per card the override names; `order` is left at 0 for the caller to assign. */
export function buildRows(spec: ModelSpec, ov: TtsFamilyOverride, row: GgufRow | undefined, size: SizeOf,
                          pins: ReadonlyMap<string, string> = new Map()): GeneratedTtsRow[] {
  const offeredAll = offeredPackages(usablePackages(spec), row);
  const whereFor = (card: TtsCardOverride): Where => (p) => {
    const d = downloadOf(spec, p);
    if (!ov.pinRevision || d.revision !== null) return d;
    const pin = card.pin ?? pins.get(d.repo);
    if (!pin) throw new Error(`${spec.family}: pinRevision needs the commit ${d.repo}'s main points at`);
    return { repo: d.repo, revision: pin };
  };
  return ov.cards.map((card) => {
    const where = whereFor(card);
    const pkgs = offeredAll.filter((p) => card.packages.test(p.id));
    if (pkgs.length === 0) throw new Error(`${spec.family}: card ${card.id} matches no offered package`);
    const { repo, revision } = where(pkgs[0]);
    const dir = dirOf(pkgs[0].files[0]);
    const quants: Record<string, readonly [string, number, ReadonlyArray<readonly [string, number]>]> = {};
    for (const p of pkgs) {
      const d = where(p);
      if (d.repo !== repo || d.revision !== revision) throw new Error(`${card.id}: its packages come from more than one repo`);
      if (p.files.some((f) => underDir(f, dir) === null)) throw new Error(`${card.id}: package ${p.id} spreads its files over directories`);
      if (quants[p.precision]) throw new Error(`${card.id}: two packages with precision ${p.precision}`);
      const [main, ...rest] = p.files;
      quants[p.precision] = [fileOf(main), size(repo, revision, main), rest.map((f): readonly [string, number] => [underDir(f, dir) as string, size(repo, revision, f)])];
    }
    const base = card.languages ?? (spec.languages ?? []).filter(isAppCode);
    const languages = base.filter((l) => !(card.dropLanguages && l in card.dropLanguages));
    const extraFiles = (card.companions ?? []).map((c): readonly [string, number] => [`/${c}`, size(repo, revision, c)]);
    return {
      id: card.id, graphFamily: spec.family, languages, repo, revision, dir, quants, defaultQuant: defaultQuant(spec, pkgs, size, where), order: 0,
      ...(extraFiles.length ? { extraFiles } : {}),
    };
  });
}

const q = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** The checked-in data module (electron/engine/catalog/ttsGenerated.ts). */
export function renderTs(rows: GeneratedTtsRow[], audiocppCommit: string): string {
  const lines = [
    `// GENERATED by scripts/tts-catalog/generate.ts from audio.cpp ${audiocppCommit} (model_specs, docs/gguf.md) and the`,
    '// Hugging Face file sizes. Do not edit: card behaviour lives in ttsOverrides.ts; re-run the generator.',
    "import type { GeneratedTtsRow } from './ttsOverrides';",
    '',
    'export const TTS_GENERATED_ROWS: readonly GeneratedTtsRow[] = [',
  ];
  for (const r of rows) {
    lines.push('  {');
    lines.push(`    id: ${q(r.id)}, graphFamily: ${q(r.graphFamily)}, order: ${r.order},`);
    lines.push(`    languages: [${r.languages.map(q).join(', ')}],`);
    lines.push(`    repo: ${q(r.repo)}, revision: ${r.revision === null ? 'null' : q(r.revision)}, dir: ${q(r.dir)}, defaultQuant: ${q(r.defaultQuant)},`);
    lines.push('    quants: {');
    for (const [quant, [file, bytes, extras]] of Object.entries(r.quants)) {
      const ex = extras.map(([n, b]) => `[${q(n)}, ${b}]`).join(', ');
      lines.push(`      ${quant}: [${q(file)}, ${bytes}, [${ex}]],`);
    }
    lines.push('    },');
    if (r.extraFiles?.length) lines.push(`    extraFiles: [${r.extraFiles.map(([n, b]) => `[${q(n)}, ${b}]`).join(', ')}],`);
    lines.push('  },');
  }
  lines.push('];', '');
  return lines.join('\n');
}
