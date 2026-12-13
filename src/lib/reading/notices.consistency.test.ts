// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(__dirname, '../../..');
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const raw = readFileSync(resolve(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
const notices = squash(raw);
const LICENSES = resolve(REPO_ROOT, 'scripts/mecari-wasm/licenses');

// Readings ship pinyin-pro and a WebAssembly build of Mecari in the app, and
// download Mecari's model: each licence asks for its notice to go with every copy.
describe('THIRD_PARTY_NOTICES.md for readings', () => {
  it('carries the licence of pinyin-pro', () => {
    const licence = squash(readFileSync(resolve(REPO_ROOT, 'node_modules', 'pinyin-pro', 'LICENSE'), 'utf8'));
    expect(notices).toContain(licence);
  });

  it("lists every licence text of Mecari's wasm, and each one it lists is there", () => {
    const files = readdirSync(LICENSES).filter((f) => f.endsWith('.txt')).sort();
    const listed = [...raw.matchAll(/\| `([\w.+-]+\.txt)` \|/g)].map((m) => m[1]).sort();
    expect(listed).toEqual(files);
  });

  it('ships with the desktop app (both packagers) and the extension, the licence texts beside it', () => {
    const pkg = JSON.parse(readFileSync(resolve(REPO_ROOT, 'package.json'), 'utf8'));
    expect(pkg.build.extraResources).toEqual(expect.arrayContaining(['THIRD_PARTY_NOTICES.md', { from: 'scripts/mecari-wasm/licenses', to: 'licenses' }]));
    // Forge copies each path by its last part: resources/THIRD_PARTY_NOTICES.md and resources/licenses/.
    const forge = readFileSync(resolve(REPO_ROOT, 'forge.config.js'), 'utf8');
    expect(forge).toMatch(/extraResource: \[[^\]]*'THIRD_PARTY_NOTICES\.md', 'scripts\/mecari-wasm\/licenses'\]/);
    const extension = readFileSync(resolve(REPO_ROOT, 'extension/vite.config.ts'), 'utf8');
    expect(extension).toContain("{ src: '../THIRD_PARTY_NOTICES.md', dest: '.' }");
    expect(extension).toContain("{ src: '../scripts/mecari-wasm/licenses/*', dest: 'licenses' }");
  });

  it('names the Mecari commit the build script pins', () => {
    const commit = /^MECARI_COMMIT=([0-9a-f]{40})$/m.exec(readFileSync(resolve(REPO_ROOT, 'scripts/mecari-wasm/build.sh'), 'utf8'))?.[1];
    expect(commit).toMatch(/^[0-9a-f]{40}$/);
    expect(notices).toContain(`from commit \`${commit}\``);
    expect(notices).toContain(`| Mecari | Apache 2.0 | Copyright Google LLC | \`${commit}\` |`);
  });
});
