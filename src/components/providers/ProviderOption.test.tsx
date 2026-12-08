// Owner, 2026-11-15: Bing's and Edge's line is their description, not a credit; the closed select shows one line.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, renderHook } from '@testing-library/react';
import { resolve } from 'node:path';
import { compile } from 'sass';
import '../../locales';

// Whether the native engine is offered: the desktop app offers it, the extension and the web never do.
const native = vi.hoisted(() => ({ offered: false }));
vi.mock('../../providers/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../providers/registry')>();
  return { ...actual, presentProviders: () => actual.RELEASED.filter((p) => native.offered || p.id !== 'local_native') };
});
import { bingProvider } from '../../providers/bing/provider';
import { edgeProvider } from '../../providers/edge/provider';
import { RELEASED } from '../../providers/registry';
import { optionText, ProviderOption, useOptionModel } from './ProviderOption';

beforeEach(() => { native.offered = false; });

describe('a provider option', () => {
  // Bing and Edge are online providers of their own: their icon, their name and their one line (`providers.<id>.*`).
  it("draws Bing's and Edge's line as their description, with nothing in the credit's place", () => {
    const { result } = renderHook(() => useOptionModel());
    for (const [p, name] of [[bingProvider, 'Bing'], [edgeProvider, 'Edge']] as const) {
      const m = result.current(p.id, p);
      expect(m.name).toBe(name);
      expect(m.icon).toBe(p.icon);
      expect(m.vendor).toBeUndefined();
      expect(m.note).toBeUndefined();
      expect(m.description).toBe('Free · online, a Microsoft service');
    }
  });

  // Owner, 2026-12-08: KizunaAI's name line carries "One-stop · no key" beside "Powered by ..."; its description lists what that
  // combination offers (spec 2026-12-08 §9.3).
  it("draws a managed option's one-stop note on the name line, beside the credit, with its description", () => {
    const { result } = renderHook(() => useOptionModel());
    const p = RELEASED.find((x) => x.id === 'kizunaai_soniox')!;
    const m = result.current(p.id, p);
    expect(m.note).toBe('One-stop · no key');
    expect(m.vendor).toBe('Soniox');
    expect(m.description).toBe('60 languages, 3,600 pairs · clone your own voice · detects the language I speak (while only my side is translated) · no models to run on this computer');
    const { container } = render(<select><ProviderOption model={m} rich /></select>);
    const line = container.querySelector('.provider-name-line')!;
    expect(line.querySelector('.powered-by-vendor')?.textContent).toBe('Soniox');
    expect([...line.querySelectorAll('.powered-by')].map((e) => e.textContent)).toContain('One-stop · no key');
    expect(container.querySelector('.provider-select__description')?.textContent).toBe(m.description);
    const qwen = RELEASED.find((x) => x.id === 'kizunaai_qwen');
    if (qwen) expect(result.current(qwen.id, qwen).description).toBe('60 languages (29 spoken) · share your screen for accurate names and terms · voice cloning · no models to run on this computer');
  });

  it('shows one line in the closed select: the description only in the list', () => {
    const { css } = compile(resolve(__dirname, '../Settings/Settings.scss'));
    expect(css).toMatch(/\.provider-select selectedcontent \.provider-select__description\s*\{\s*display:\s*none;/);
  });

  // Owner, 2026-11-22: what a service needs is said after its name and leaves it a choice; why it cannot be combined
  // holds it back, and is said in place of what it needs.
  it('says what an option needs and leaves it a choice; a reason it cannot be combined holds it back instead', () => {
    const needs = { id: 'gemini_text', name: 'Gemini Text Model', needs: 'needs a key' };
    expect(optionText(needs)).toBe('Gemini Text Model (needs a key)');
    expect(optionText({ ...needs, blocked: 'reads only its own translation' })).toBe('Gemini Text Model (reads only its own translation)');
    for (const rich of [false, true]) {
      const { container, unmount } = render(<select><ProviderOption model={needs} rich={rich} /></select>);
      const option = container.querySelector('option')!;
      expect([rich, option.disabled]).toEqual([rich, false]);
      expect(option.textContent).toContain('needs a key');
      if (rich) expect(option.querySelector('.provider-needs')?.textContent).toBe('needs a key');
      unmount();
    }
    const { container } = render(<select><ProviderOption model={{ ...needs, blocked: 'reads only its own translation' }} rich /></select>);
    const option = container.querySelector('option')!;
    expect(option.disabled).toBe(true);
    expect(option.querySelector('.provider-needs')).toBeNull();
    expect(option.querySelector('.provider-blocked')?.textContent).toBe('reads only its own translation');
  });
  // Owner, 2026-12-09: where the native engine is offered, the WASM/WebGPU engine is no longer updated. Its option says
  // so after its name, in a small grey tag, and stays a choice: people still running on it keep their line-up.
  it('tags the WASM/WebGPU engine "No longer updated" where the native engine is offered, and leaves it a choice', () => {
    native.offered = true;
    const { result } = renderHook(() => useOptionModel());
    const local = RELEASED.find((p) => p.id === 'local_inference')!;
    const m = result.current(local.id, local);
    expect(m.retiring).toBe('No longer updated');
    expect(m.blocked).toBeUndefined();
    expect(m.name).toBe('This device (WASM/WebGPU)');
    expect(optionText(m)).toBe('This device (WASM/WebGPU) (No longer updated)');
    // What it needs or why it cannot be combined still follows.
    expect(optionText({ ...m, blocked: 'reads only its own translation' })).toBe('This device (WASM/WebGPU) (No longer updated) (reads only its own translation)');
    const nativeEngine = RELEASED.find((p) => p.id === 'local_native')!;
    expect(result.current(nativeEngine.id, nativeEngine).retiring).toBeUndefined();
    for (const rich of [false, true]) {
      const { container, unmount } = render(<select><ProviderOption model={m} rich={rich} /></select>);
      const option = container.querySelector('option')!;
      expect(option.disabled).toBe(false);
      expect(option.textContent).toContain('No longer updated');
      if (rich) {
        expect(option.querySelector('.provider-name-line .provider-retiring')?.textContent).toBe('No longer updated');
        expect(option.querySelector('.provider-blocked, .provider-needs')).toBeNull();
      }
      unmount();
    }
  });

  it('leaves the engine untagged where the native engine is not offered (the extension, the web)', () => {
    const { result } = renderHook(() => useOptionModel());
    const local = RELEASED.find((p) => p.id === 'local_inference')!;
    const m = result.current(local.id, local);
    expect(m.retiring).toBeUndefined();
    expect(optionText(m)).toBe('This device');
    const { container } = render(<select><ProviderOption model={m} rich /></select>);
    expect(container.querySelector('.provider-retiring')).toBeNull();
  });

  it('draws the tag small and grey, like the recommended one in shape', () => {
    const { css } = compile(resolve(__dirname, '../Settings/Settings.scss'));
    expect(css).toMatch(/\.provider-retiring\s*\{[^}]*color:\s*var\(--sk-text-muted\)/);
  });
});
