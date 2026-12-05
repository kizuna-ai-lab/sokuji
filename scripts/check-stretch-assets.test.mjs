// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkStretchAssets } from './check-stretch-assets.mjs';

const chunk = (dir, name, body) => writeFileSync(join(dir, name), body);
// How the minified worker chunk holds the binary: a template literal starting with the escaped magic.
const withWasm = 'function g(){return u(`\\0asm\x01\\0\\0\\0\x01`)}';

describe('checkStretchAssets', () => {
  let root, app, ext;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'stretch-assets-'));
    app = join(root, 'build');
    ext = join(root, 'extension', 'dist');
    mkdirSync(join(app, 'assets'), { recursive: true });
    mkdirSync(join(ext, 'assets'), { recursive: true });
    chunk(join(app, 'assets'), 'stretch.worker-a1b2c3.js', withWasm);
    chunk(join(ext, 'assets'), 'stretch.worker-d4e5f6.js', withWasm);
    chunk(join(app, 'assets'), 'index-abc.js', 'console.log(1)');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('passes builds that each have a stretch worker chunk carrying the inlined wasm', () => {
    expect(checkStretchAssets([app, ext])).toEqual([]);
  });

  it('names a build with no stretch worker chunk', () => {
    rmSync(join(ext, 'assets', 'stretch.worker-d4e5f6.js'));
    expect(checkStretchAssets([app, ext])).toEqual([expect.stringMatching(/dist.*no stretch worker chunk/)]);
  });

  it('accepts the magic as a raw NUL byte or as base64', () => {
    chunk(join(app, 'assets'), 'stretch.worker-a1b2c3.js', Buffer.from('u(`\0asm\x01`)', 'latin1'));
    chunk(join(ext, 'assets'), 'stretch.worker-d4e5f6.js', 'const m="AGFzbQEAAAA=";');
    expect(checkStretchAssets([app, ext])).toEqual([]);
  });

  it('names a stretch worker chunk without the wasm, which would fetch it at run time', () => {
    chunk(join(app, 'assets'), 'stretch.worker-a1b2c3.js', 'self.onmessage=()=>{}');
    expect(checkStretchAssets([app])).toEqual([expect.stringMatching(/stretch\.worker-a1b2c3\.js.*does not carry the wasm/)]);
  });

  it('finds the chunk wherever the build puts it, and does not take another chunk with the wasm for it', () => {
    rmSync(join(app, 'assets', 'stretch.worker-a1b2c3.js'));
    chunk(join(app, 'assets'), 'other-abc.js', withWasm);
    expect(checkStretchAssets([app])).toEqual([expect.stringMatching(/no stretch worker chunk/)]);
    mkdirSync(join(app, 'workers'));
    chunk(join(app, 'workers'), 'stretch.worker-zzz.js', withWasm);
    expect(checkStretchAssets([app])).toEqual([]);
  });

  it('names a build directory that does not exist, rather than crashing on it', () => {
    expect(checkStretchAssets([join(root, 'nope')])).toEqual([expect.stringMatching(/nope.*does not exist/)]);
  });
});
