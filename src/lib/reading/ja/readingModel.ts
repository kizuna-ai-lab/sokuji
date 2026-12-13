import { deleteModelFiles, getFile, storeFile } from '../../local-inference/modelStorage';
import { fetchWithConnectTimeout, readStreamToBlob, retryWithBackoff } from '../../local-inference/downloadRetry';

// Mecari's wasm ships in the build (mecari.worker.ts; scripts/check-reading-assets.mjs
// checks every build has it). Its readings model is data, downloaded here on first
// use of Japanese readings. Mecari releases the model xz-compressed; sokuji-backend
// serves it as gzip instead (under /models/, from its R2 bucket; the list and the
// upload are its web/scripts/models-bucket.mjs), which the browser inflates
// natively, outside the wasm heap. Gzip's bytes depend on the compressor, so the
// app pins the model itself: it inflates while downloading, checks the model's
// size and SHA-256, and stores the model. Anything else fails that check, such as
// a site's index.html answered with 200 for a path it does not have.
export const READING_MODEL_RELEASE = 'models-20261212';
export const READING_MODEL_URL = 'https://sokuji.kizuna.ai/models/reading-ja/mecari-20261212/mecari_readings.bin.gz';
/** What the backend makes the gzip from; the Mecari integration test fetches it from here too. */
export const READING_MODEL_SOURCE_URL = `https://github.com/google/mecari/releases/download/${READING_MODEL_RELEASE}/mecari_readings.bin.xz`;
export const READING_MODEL_SOURCE_SHA256 = '2f7ab8d895cc6bf65ac4885303ee4cee5c815306b47f6cbbb361aee460cbe6ca';
/** The model as stored and loaded (inflated). */
export const READING_MODEL_FILE = 'mecari_readings-20261212.bin';
export const READING_MODEL_BYTES = 17_265_192;
export const READING_MODEL_SHA256 = '6a76cc2c4a6cdb688419bd7bb43184044a9b3f3076b8ec1b375129269959de50';
/** Its key prefix in `sokuji-models`. No metadata is written, so the Models UI lists it on its own row. */
export const READING_MODEL_STORE_ID = 'reading-ja-mecari';
/** Where releases up to 0.56.x kept Lindera's IPADIC dictionary, which nothing reads now. */
export const LINDERA_DICTIONARY_STORE_ID = 'reading-ja-lindera';

export class ReadingModelIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReadingModelIntegrityError';
  }
}

export interface ReadingModelOptions {
  signal: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  fetchImpl?: typeof fetch;
  expected?: { bytes: number; sha256: string };
  sleep?: (ms: number) => Promise<void>;
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function storedBlob(expectedBytes: number): Promise<Blob | null> {
  const blob = await getFile(READING_MODEL_STORE_ID, READING_MODEL_FILE);
  return blob && blob.size === expectedBytes ? blob : null;
}

/** Whether the model is stored at the size this version pins; reads none of its bytes. */
export async function isReadingModelStored(expectedBytes = READING_MODEL_BYTES): Promise<boolean> {
  return (await storedBlob(expectedBytes)) !== null;
}

/** Deletes the stored model (the storage page's delete); Japanese readings download it again when next turned on. */
export async function deleteReadingModel(): Promise<void> {
  await deleteModelFiles(READING_MODEL_STORE_ID);
  await deleteModelFiles(LINDERA_DICTIONARY_STORE_ID);
}

/** Deletes the IPADIC dictionary earlier releases downloaded (10.5 MB); nothing reads it any more. */
export async function deleteLinderaDictionary(): Promise<void> {
  await deleteModelFiles(LINDERA_DICTIONARY_STORE_ID);
}

/** The stored model's bytes, or null when it is not stored at the size this version pins. */
export async function storedReadingModel(expectedBytes = READING_MODEL_BYTES): Promise<ArrayBuffer | null> {
  const blob = await storedBlob(expectedBytes);
  return blob ? blob.arrayBuffer() : null;
}

/**
 * `body` inflated when it is gzip, as served; as it is otherwise, which is a
 * server that sent the file with `Content-Encoding: gzip` (fetch has inflated it
 * already) or a wrong file (the size and hash check refuses it).
 */
export function inflateIfGzip(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const source = body.getReader();
  let out: ReadableStreamDefaultReader<Uint8Array> | null = null;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!out) {
        // The gzip magic is two bytes, which the first chunk need not hold.
        let head = new Uint8Array(0);
        while (head.length < 2) {
          const next = await source.read();
          if (next.done) break;
          const joined = new Uint8Array(head.length + next.value.length);
          joined.set(head);
          joined.set(next.value, head.length);
          head = joined;
        }
        if (head.length === 0) {
          controller.close();
          return;
        }
        const whole = new ReadableStream<Uint8Array>({
          start: (c) => c.enqueue(head),
          pull: async (c) => {
            const next = await source.read();
            if (next.done) c.close();
            else c.enqueue(next.value);
          },
          cancel: (reason) => source.cancel(reason),
        });
        const gzip = head[0] === 0x1f && head[1] === 0x8b;
        out = (gzip ? whole.pipeThrough(new DecompressionStream('gzip') as ReadableWritablePair<Uint8Array, Uint8Array>) : whole).getReader();
      }
      const next = await out.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel: (reason) => (out ? out.cancel(reason) : source.cancel(reason)),
  });
}

/**
 * Downloads the model, checks it and stores it (replacing any older one), with
 * retries. Progress counts the inflated bytes against the pinned size.
 */
export async function downloadReadingModel(opts: ReadingModelOptions): Promise<ArrayBuffer> {
  const { signal, onProgress, fetchImpl, sleep } = opts;
  const expected = opts.expected ?? { bytes: READING_MODEL_BYTES, sha256: READING_MODEL_SHA256 };
  const bytes = await retryWithBackoff(async () => {
    const res = await fetchWithConnectTimeout(READING_MODEL_URL, { timeoutMs: 30_000, signal, fetchImpl });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${READING_MODEL_URL}`);
    const blob = await readStreamToBlob(inflateIfGzip(res.body).getReader(), {
      stallTimeoutMs: 30_000,
      signal,
      onProgress: (done) => onProgress?.(Math.min(done, expected.bytes), expected.bytes),
    });
    const buf = await blob.arrayBuffer();
    if (buf.byteLength !== expected.bytes) {
      throw new ReadingModelIntegrityError(`Expected a ${expected.bytes}-byte model from ${READING_MODEL_URL}, got ${buf.byteLength}`);
    }
    if ((await sha256Hex(buf)) !== expected.sha256) {
      throw new ReadingModelIntegrityError(`SHA-256 of the model from ${READING_MODEL_URL} does not match the pinned one`);
    }
    return buf;
  }, {
    attempts: 3,
    backoffsMs: [1_000, 3_000],
    sleep,
    shouldRetry: (err) => (err as Error)?.name !== 'AbortError' && !(err instanceof ReadingModelIntegrityError),
  });
  await deleteModelFiles(READING_MODEL_STORE_ID);
  await storeFile(READING_MODEL_STORE_ID, READING_MODEL_FILE, new Blob([bytes], { type: 'application/octet-stream' }));
  return bytes;
}
