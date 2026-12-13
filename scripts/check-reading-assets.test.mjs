// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkReadingAssets, MECARI_WASM_BYTES, READING_MODEL_BYTES } from './check-reading-assets.mjs';

const file = (dir, name, bytes) => writeFileSync(join(dir, name), Buffer.alloc(bytes, 1));

describe('checkReadingAssets', () => {
  let root, app, ext;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'reading-assets-'));
    app = join(root, 'build');
    ext = join(root, 'extension', 'dist');
    mkdirSync(join(app, 'assets'), { recursive: true });
    mkdirSync(join(ext, 'assets'), { recursive: true });
    file(join(app, 'assets'), 'sokuji_mecari-a1b2c3.wasm', MECARI_WASM_BYTES);
    file(join(ext, 'assets'), 'sokuji_mecari-d4e5f6.wasm', MECARI_WASM_BYTES);
    file(join(app, 'assets'), 'index-abc.js', 1000);
  });
  // The fixtures are tens of MB a run; a watch run would pile them up in the temp directory.
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('passes a build that ships exactly one Mecari wasm of the committed size and no model', () => {
    expect(checkReadingAssets([app, ext])).toEqual([]);
  });

  it('names a build without the wasm, which would fetch it at run time', () => {
    mkdirSync(join(ext, 'other'));
    const problems = checkReadingAssets([app, join(ext, 'other')]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/other.*no Mecari wasm/);
  });

  it('names a wasm of another size, such as a build that did not take a rebuilt wasm', () => {
    file(join(app, 'assets'), 'sokuji_mecari-old.wasm', 3_000_000);
    expect(checkReadingAssets([app])).toEqual([expect.stringMatching(/sokuji_mecari-old\.wasm \(3000000 bytes\)/)]);
  });

  it('names the model when a build carries it, by name or by size', () => {
    file(ext, 'mecari_readings-20261212.bin.gz', 100);
    file(join(app, 'assets'), 'data-xyz.bin', READING_MODEL_BYTES);
    const problems = checkReadingAssets([app, ext]);
    expect(problems).toEqual([
      expect.stringMatching(/data-xyz\.bin/),
      expect.stringMatching(/mecari_readings-20261212\.bin\.gz/),
    ]);
  });

  it('names a script chunk large enough to carry the model inlined', () => {
    file(join(app, 'assets'), 'worker-huge.js', 9_000_000);
    expect(checkReadingAssets([app])).toEqual([expect.stringMatching(/worker-huge\.js/)]);
  });

  it('names a build directory that does not exist, rather than crashing on it', () => {
    expect(checkReadingAssets([join(root, 'nope')])).toEqual([expect.stringMatching(/nope.*does not exist/)]);
  });

  it('names a build with two Mecari wasms', () => {
    file(join(ext, 'assets'), 'sokuji_mecari-twice.wasm', MECARI_WASM_BYTES);
    expect(checkReadingAssets([ext])).toEqual([expect.stringMatching(/2 Mecari wasms/)]);
  });

  it('passes the largest chunks the builds have today, under 2 MB', () => {
    file(join(app, 'assets'), 'main-abc.js', 1_600_000);
    expect(checkReadingAssets([app])).toEqual([]);
  });
});
