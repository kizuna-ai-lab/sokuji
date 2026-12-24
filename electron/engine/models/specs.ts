/**
 * What a model downloads (port of native_models.py's download_specs / model_size). Every catalog card is one pinned
 * file ("org/repo/dir/file.gguf"), plus pocket-tts-en's preset next to it; an id that is not a card is a bare repo id,
 * fetched whole.
 */
import { asrModel, rungDownloadBytes, speakerModel, splitArtifact, translateModel, ttsModel, ttsModels, type AsrModel, type TtsModel } from '../catalog';
import { fileMetadata, listRepoTree, type HubOptions } from './hub';

/** (repo, repo-relative path[, pinned commit]): one file to fetch; no commit = `main`. */
export type FileSpec = [string, string, string?];

export interface DownloadSpecs {
  repos: string[];
  urls: string[];
  /** The files to fetch; absent for a whole-repo spec. */
  files?: FileSpec[];
  /** fnmatch globs a whole-repo listing drops. No spec sets it today; the filter stays for parity. */
  ignore?: string[];
}

/** Python's fnmatch.fnmatchcase: `*` spans `/`, `?` is one character, `[…]` / `[!…]` a class. */
function globRegex(pattern: string): RegExp {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') out += '.*';
    else if (c === '?') out += '.';
    else if (c === '[') {
      const end = pattern.indexOf(']', i + 2);
      if (end === -1) {
        out += '\\[';
      } else {
        let body = pattern.slice(i + 1, end).replace(/\\/g, '\\\\');
        if (body.startsWith('!')) body = `^${body.slice(1)}`;
        else if (body.startsWith('^')) body = `\\${body}`;
        out += `[${body}]`;
        i = end;
      }
    } else out += c.replace(/[.+^${}()|\\/]/g, '\\$&');
  }
  return new RegExp(`^${out}$`, 's');
}

/** True if `filename` matches any ignore glob. */
export function ignored(filename: string, patterns: Iterable<string>): boolean {
  for (const p of patterns) if (globRegex(p).test(filename)) return true;
  return false;
}

/**
 * A speech card's files for one rung, all at the rung's revision: the GGUF, the files that rung loads with it
 * (lfm3_audio's mmproj), then the card's own presets (pocket-tts-en's embeddings/alba.safetensors), each next to the GGUF.
 */
/** Where a speech card's extra file `name` lives in its repo: a name starting with '/' is a repo-root path (miotts's
 * MioCodec, in a sibling folder); any other name sits next to the model file (lfm3's mmproj, pocket's embeddings/…). */
export function extraRepoPath(modelFile: string, name: string): string {
  if (name.startsWith('/')) return name.slice(1);
  const slash = modelFile.lastIndexOf('/');
  return slash === -1 ? name : `${modelFile.slice(0, slash)}/${name}`;
}

export function ttsFileSpecs(card: TtsModel, artifact: string): FileSpec[] {
  const [repo, fname] = splitArtifact(artifact);
  const file = fname ?? '';
  const rung = card.deployments.find((d) => d.artifact === artifact) ?? card.deployments[0];
  const near = (name: string) => extraRepoPath(file, name);
  const spec = (f: string): FileSpec => (rung.revision === null ? [repo, f] : [repo, f, rung.revision]);
  return [spec(file), ...rung.extraFiles.map(([n]) => spec(near(n))), ...card.extraFiles.map(([n]) => spec(near(n)))];
}

/** An ASR rung's file: at the rung's pinned revision when the card pins one, else unpinned (`main`). */
export function asrFileSpec(card: AsrModel, artifact: string): FileSpec {
  const [repo, fname] = splitArtifact(artifact);
  const rung = card.deployments.find((d) => d.artifact === artifact);
  return rung?.revision ? [repo, fname ?? '', rung.revision] : [repo, fname ?? ''];
}

function baseSpecs(modelId: string): DownloadSpecs {
  const tts = modelId ? ttsModel(modelId) : null;
  if (tts !== null) return { repos: [], urls: [], files: ttsFileSpecs(tts, tts.deployments[0].artifact) };
  // The empty id is the implicit default translation model.
  const tr = translateModel(modelId || 'qwen2.5-0.5b');
  if (tr !== null) {
    const [repo, fname] = splitArtifact(tr.deployments[0].artifact);
    return { repos: [], urls: [], files: [[repo, fname ?? '']] };
  }
  const asr = asrModel(modelId) ?? speakerModel(modelId);
  if (asr !== null) {
    const [repo, fname] = splitArtifact(asr.deployments[0].artifact);
    if (fname) return { repos: [], urls: [], files: [asrFileSpec(asr, asr.deployments[0].artifact)] };
    return { repos: [repo], urls: [] };
  }
  return { repos: [modelId], urls: [] };
}

/**
 * A model's download sources. `repo` is the chosen variant's artifact (a single file, carrying a TTS card's presets)
 * or a bare repo id; without it, the card's default rung.
 */
export function downloadSpecs(modelId: string, repo?: string | null): DownloadSpecs {
  if (repo) {
    const [repo2, fname] = splitArtifact(repo);
    if (fname) {
      const tts = modelId ? ttsModel(modelId) : null;
      const asr = tts === null && modelId ? asrModel(modelId) ?? speakerModel(modelId) : null;
      return { repos: [], urls: [], files: tts !== null ? ttsFileSpecs(tts, repo) : asr !== null ? [asrFileSpec(asr, repo)] : [[repo2, fname]] };
    }
    return { repos: [repo], urls: [] };
  }
  return baseSpecs(modelId);
}

const SIZE_CACHE = new Map<string, number>();

/** The spec a size lookup reads, patched by tests (Python's monkeypatching of download_specs). */
const SIZE_DEFAULTS = { downloadSpecs: (modelId: string): DownloadSpecs => downloadSpecs(modelId) };
export const sizeSeams = { ...SIZE_DEFAULTS };

export function resetSizeCacheForTests(): void {
  SIZE_CACHE.clear();
  Object.assign(sizeSeams, SIZE_DEFAULTS);
}

function catalogSize(modelId: string): number | null {
  const card = asrModel(modelId) ?? translateModel(modelId) ?? ttsModel(modelId) ?? speakerModel(modelId);
  return card && card.sizeBytes ? card.sizeBytes : null;
}

/** The download size known without the network: the catalog row's, or one looked up before; else null. */
export function modelSize(modelId: string): number | null {
  return catalogSize(modelId) ?? SIZE_CACHE.get(modelId) ?? null;
}

/**
 * The download size in bytes: the catalog row's; else, looked up once on the hub — one file's size for an artifact,
 * the repo's files (less the ignored ones) for a bare repo id. A failed lookup counts as 0, as in Python.
 */
export async function modelSizeAsync(modelId: string, opts: HubOptions = {}): Promise<number> {
  const known = catalogSize(modelId);
  if (known !== null) return known;
  const cached = SIZE_CACHE.get(modelId);
  if (cached !== undefined) return cached;
  // A speech rung's artifact: the catalog knows its files' sizes, pinned or not.
  for (const card of ttsModels()) {
    const rung = card.deployments.find((d) => d.artifact === modelId);
    if (rung && rung.estBytes) return rungDownloadBytes(rung, card.extraFiles);
  }
  let total = 0;
  const [repo, fname] = splitArtifact(modelId);
  if (fname) {
    try {
      total = (await fileMetadata(repo, fname, opts)).size ?? 0;
    } catch {
      total = 0;
    }
  } else {
    const specs = sizeSeams.downloadSpecs(modelId);
    const ignore = specs.ignore ?? [];
    for (const r of specs.repos) {
      try {
        for (const entry of await listRepoTree(r, opts)) if (!ignored(entry.path, ignore)) total += entry.size;
      } catch {
        // an unreachable repo adds nothing
      }
    }
  }
  SIZE_CACHE.set(modelId, total);
  return total;
}

/** Every quant rung's artifact of a multi-quant card, in rank order; [] for a single-rung card or an unknown id. */
export function ladderArtifacts(modelId: string): string[] {
  const card = modelId ? asrModel(modelId) ?? translateModel(modelId) ?? ttsModel(modelId) : null;
  if (card === null) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const d of card.deployments) {
    if (seen.has(d.computeType)) continue;
    seen.add(d.computeType);
    out.push(d.artifact);
  }
  return out.length > 1 ? out : [];
}

/** A TTS card's card-wide files (its presets), which every rung needs; [] otherwise. A rung's own files (lfm3's mmproj)
 * belong to that rung: rungFileSpecs. */
export function extraFileSpecs(modelId: string): FileSpec[] {
  const tts = modelId ? ttsModel(modelId) : null;
  if (tts === null) return [];
  const all = ttsFileSpecs(tts, tts.deployments[0].artifact);
  return all.slice(all.length - tts.extraFiles.length);
}

/** One TTS rung's own files: its GGUF and the files it loads with it (lfm3's mmproj, zonos3's codec), not the presets. */
export function rungFileSpecs(card: TtsModel, artifact: string): FileSpec[] {
  const all = ttsFileSpecs(card, artifact);
  return all.slice(0, all.length - card.extraFiles.length);
}

/** Every rung's files of a TTS card (each quant, its own files and the presets), for a whole-model delete. */
export function ttsRungFiles(modelId: string): FileSpec[] {
  const tts = modelId ? ttsModel(modelId) : null;
  if (tts === null) return [];
  const out: FileSpec[] = [];
  const seen = new Set<string>();
  for (const d of tts.deployments) {
    if (seen.has(d.artifact) || splitArtifact(d.artifact)[1] === null) continue;
    seen.add(d.artifact);
    out.push(...ttsFileSpecs(tts, d.artifact));
  }
  return out;
}
