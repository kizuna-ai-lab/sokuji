// @vitest-environment node
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { getFile, storeFile, clearAll } from '../../local-inference/modelStorage';
import {
  LINDERA_DICTIONARY_STORE_ID, READING_MODEL_BYTES, READING_MODEL_FILE, READING_MODEL_SHA256, READING_MODEL_SOURCE_URL,
  READING_MODEL_STORE_ID, READING_MODEL_URL, ReadingModelIntegrityError, deleteLinderaDictionary, deleteReadingModel,
  downloadReadingModel, isReadingModelStored, storedReadingModel,
} from './readingModel';
import { MECARI_WASM_BYTES, READING_MODEL_BYTES as CHECKED_MODEL_BYTES } from '../../../../scripts/check-reading-assets.mjs';

const MODEL = new TextEncoder().encode('fake mecari readings model '.repeat(40));
const GZ = gzipSync(MODEL, { level: 9 });
const expected = { bytes: MODEL.length, sha256: createHash('sha256').update(MODEL).digest('hex') };
const respond = (body: Uint8Array | string, status = 200) =>
  vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(body as BodyInit, { status }));
const noSleep = async () => {};
const download = (fetchImpl: typeof fetch, extra: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {}) =>
  downloadReadingModel({ signal: extra.signal ?? new AbortController().signal, fetchImpl, expected, onProgress: extra.onProgress, sleep: noSleep });

describe('the Japanese readings model', () => {
  beforeEach(async () => { await clearAll(); });

  it('downloads the gzip from the pinned URL, inflates and checks it, stores the model, and reports progress against its size', async () => {
    const fetchImpl = respond(GZ);
    const progress = vi.fn();
    const buf = await download(fetchImpl, { onProgress: progress });
    expect(new Uint8Array(buf)).toEqual(MODEL);
    expect(fetchImpl.mock.calls[0][0]).toBe(READING_MODEL_URL);
    expect(progress).toHaveBeenLastCalledWith(MODEL.length, MODEL.length);
    expect((await getFile(READING_MODEL_STORE_ID, READING_MODEL_FILE))?.size).toBe(MODEL.length);
    expect(new Uint8Array((await storedReadingModel(MODEL.length))!)).toEqual(MODEL);
  });

  it('knows the gzip when its first chunk holds one byte', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(GZ.subarray(0, 1)); c.enqueue(GZ.subarray(1)); c.close(); },
    });
    const fetchImpl = vi.fn(async () => new Response(body));
    expect(new Uint8Array(await download(fetchImpl))).toEqual(MODEL);
  });

  it('takes the model as it is when the server sent it inflated (Content-Encoding: gzip, undone by fetch)', async () => {
    const buf = await download(respond(MODEL));
    expect(new Uint8Array(buf)).toEqual(MODEL);
  });

  it("refuses the site's index.html answered with 200 for a missing path, stores nothing, and does not retry", async () => {
    const fetchImpl = respond('<!doctype html><title>Sokuji</title>');
    await expect(download(fetchImpl)).rejects.toBeInstanceOf(ReadingModelIntegrityError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await getFile(READING_MODEL_STORE_ID, READING_MODEL_FILE)).toBeUndefined();
  });

  it('refuses a model of the right size but the wrong hash', async () => {
    await expect(download(respond(gzipSync(new Uint8Array(MODEL.length).fill(7))))).rejects.toThrow(/SHA-256/);
  });

  it('retries a failed request', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(new Response(GZ, { status: 200 }));
    await download(fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('rejects with an AbortError when aborted, and stores nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(download(respond(GZ), { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(await getFile(READING_MODEL_STORE_ID, READING_MODEL_FILE)).toBeUndefined();
  });

  it('deletes an older model when it stores a new one', async () => {
    await storeFile(READING_MODEL_STORE_ID, 'mecari_readings-20260101.bin', new Blob(['old']));
    await download(respond(GZ));
    expect(await getFile(READING_MODEL_STORE_ID, 'mecari_readings-20260101.bin')).toBeUndefined();
  });

  it('treats a stored file of another size as not stored', async () => {
    await storeFile(READING_MODEL_STORE_ID, READING_MODEL_FILE, new Blob(['short']));
    expect(await storedReadingModel(MODEL.length)).toBeNull();
    expect(await isReadingModelStored(MODEL.length)).toBe(false);
  });

  it('says whether the model is stored at the pinned size without reading its bytes', async () => {
    expect(await isReadingModelStored(MODEL.length)).toBe(false);
    await storeFile(READING_MODEL_STORE_ID, READING_MODEL_FILE, new Blob([MODEL]));
    const read = vi.spyOn(Blob.prototype, 'arrayBuffer');
    try {
      expect(await isReadingModelStored(MODEL.length)).toBe(true);
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });

  it("deletes, with the model, the IPADIC dictionary earlier releases stored; on its own when only that goes", async () => {
    await storeFile(READING_MODEL_STORE_ID, READING_MODEL_FILE, new Blob([MODEL]));
    await storeFile(LINDERA_DICTIONARY_STORE_ID, 'lindera-ipadic-6.2.0.zip', new Blob(['ipadic']));
    await deleteLinderaDictionary();
    expect(await getFile(LINDERA_DICTIONARY_STORE_ID, 'lindera-ipadic-6.2.0.zip')).toBeUndefined();
    expect(await getFile(READING_MODEL_STORE_ID, READING_MODEL_FILE)).toBeDefined();
    await storeFile(LINDERA_DICTIONARY_STORE_ID, 'lindera-ipadic-6.2.0.zip', new Blob(['ipadic']));
    await deleteReadingModel();
    expect(await getFile(READING_MODEL_STORE_ID, READING_MODEL_FILE)).toBeUndefined();
    expect(await getFile(LINDERA_DICTIONARY_STORE_ID, 'lindera-ipadic-6.2.0.zip')).toBeUndefined();
  });
});

describe('the pinned model', () => {
  it("is Mecari's models-20261212 readings model, served as gzip by sokuji-backend", () => {
    expect(READING_MODEL_URL).toBe('https://sokuji.kizuna.ai/models/reading-ja/mecari-20261212/mecari_readings.bin.gz');
    expect(READING_MODEL_SOURCE_URL).toBe('https://github.com/google/mecari/releases/download/models-20261212/mecari_readings.bin.xz');
    expect(READING_MODEL_BYTES).toBe(17_265_192);
    expect(READING_MODEL_SHA256).toBe('6a76cc2c4a6cdb688419bd7bb43184044a9b3f3076b8ec1b375129269959de50');
  });

  it('is what the build check keeps out of the app, which keeps in the wasm committed here', () => {
    expect(CHECKED_MODEL_BYTES).toBe(READING_MODEL_BYTES);
    expect(MECARI_WASM_BYTES).toBe(statSync(resolve(__dirname, 'vendor/mecari/sokuji_mecari.wasm')).size);
  });
});
