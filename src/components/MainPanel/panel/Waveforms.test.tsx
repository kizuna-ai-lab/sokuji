import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { InputWaveforms, OutputWaveform } from './Waveforms';
import { WavRenderer } from '../../../utils/wav_renderer';
import type { LevelMeter } from '../../../lib/audio/levelMeter';
import type { BusMeter } from '../../../lib/audio/graph';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

// A minimal `requestAnimationFrame` stub that collects callbacks instead of
// scheduling them, so a test drives the draw loop one frame at a time.
let frameQueue: FrameRequestCallback[] = [];
let rafId = 0;

function runFrame() {
  const queue = frameQueue;
  frameQueue = [];
  queue.forEach((cb) => cb(0));
}

let getContextSpy: ReturnType<typeof vi.spyOn>;
let drawBarsSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  frameQueue = [];
  rafId = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frameQueue.push(cb);
    return ++rafId;
  });
  getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn(),
    fillRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  drawBarsSpy = vi.spyOn(WavRenderer, 'drawBars').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getContextSpy.mockRestore();
  drawBarsSpy.mockRestore();
});

const makeMeter = (values: Float32Array): LevelMeter => ({
  push: vi.fn(),
  read: vi.fn(() => values),
  reset: vi.fn(),
});

describe('InputWaveforms', () => {
  it("renders both strips in 'both' and only the mic strip in 'speaker'", () => {
    const { container, rerender } = render(<InputWaveforms active mode="both" levels={null} />);
    expect(container.querySelectorAll('.waveform-strip--mic').length).toBe(1);
    expect(container.querySelectorAll('.waveform-strip--system').length).toBe(1);

    rerender(<InputWaveforms active mode="speaker" levels={null} />);
    expect(container.querySelectorAll('.waveform-strip--mic').length).toBe(1);
    expect(container.querySelectorAll('.waveform-strip--system').length).toBe(0);
  });

  it("renders only the system strip in 'participant'", () => {
    const { container } = render(<InputWaveforms active mode="participant" levels={null} />);
    expect(container.querySelectorAll('.waveform-strip--mic').length).toBe(0);
    expect(container.querySelectorAll('.waveform-strip--system').length).toBe(1);
  });

  it("running one frame calls both legs' read() in 'both'", () => {
    const speakerMeter = makeMeter(new Float32Array([0.5]));
    const participantMeter = makeMeter(new Float32Array([0.25]));
    render(<InputWaveforms active mode="both" levels={{ speaker: speakerMeter, participant: participantMeter }} />);

    expect(frameQueue.length).toBeGreaterThan(0);
    (speakerMeter.read as ReturnType<typeof vi.fn>).mockClear();
    (participantMeter.read as ReturnType<typeof vi.fn>).mockClear();
    runFrame();
    expect(speakerMeter.read).toHaveBeenCalledTimes(1);
    expect(participantMeter.read).toHaveBeenCalledTimes(1);
  });

  it('draws flat and does not throw when levels is null', () => {
    expect(() => render(<InputWaveforms active mode="both" levels={null} />)).not.toThrow();
    drawBarsSpy.mockClear();
    expect(() => runFrame()).not.toThrow();
    expect(drawBarsSpy).toHaveBeenCalled();
    for (const call of drawBarsSpy.mock.calls) {
      const data = call[2] as Float32Array;
      expect(Array.from(data)).toEqual([0]);
    }
  });

  it('a strip that comes back draws on its own new canvas', () => {
    getContextSpy.mockRestore();
    const contextsByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
    getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      let ctx = contextsByCanvas.get(this);
      if (!ctx) {
        ctx = { clearRect: vi.fn(), fillRect: vi.fn() } as unknown as CanvasRenderingContext2D;
        contextsByCanvas.set(this, ctx);
      }
      return ctx;
    });

    const speakerMeter = makeMeter(new Float32Array([0.5]));
    const participantMeter = makeMeter(new Float32Array([0.25]));
    const levels = { speaker: speakerMeter, participant: participantMeter };

    const { container, rerender } = render(<InputWaveforms active mode="speaker" levels={levels} />);
    const firstCanvas = container.querySelector('.waveform-strip--mic canvas') as HTMLCanvasElement;
    runFrame();

    rerender(<InputWaveforms active mode="participant" levels={levels} />);
    runFrame();

    rerender(<InputWaveforms active mode="speaker" levels={levels} />);
    const secondCanvas = container.querySelector('.waveform-strip--mic canvas') as HTMLCanvasElement;
    expect(secondCanvas).not.toBe(firstCanvas);

    drawBarsSpy.mockClear();
    runFrame();

    type DrawBarsCall = Parameters<typeof WavRenderer.drawBars>;
    const micCalls = drawBarsSpy.mock.calls.filter((call: DrawBarsCall) => call[0] === secondCanvas);
    expect(micCalls.length).toBeGreaterThan(0);
    for (const call of micCalls) {
      expect(call[0]).toBe(secondCanvas);
      expect(call[1]).toBe(contextsByCanvas.get(secondCanvas));
    }
    const staleCalls = drawBarsSpy.mock.calls.filter((call: DrawBarsCall) => call[0] === firstCanvas);
    expect(staleCalls.length).toBe(0);
  });

  it('a hidden strip reads nothing', () => {
    const speakerMeter = makeMeter(new Float32Array([0.5]));
    const participantMeter = makeMeter(new Float32Array([0.25]));
    render(<InputWaveforms active mode="speaker" levels={{ speaker: speakerMeter, participant: participantMeter }} />);

    (participantMeter.read as ReturnType<typeof vi.fn>).mockClear();
    runFrame();
    runFrame();
    runFrame();
    expect(participantMeter.read).not.toHaveBeenCalled();
  });
});

describe('OutputWaveform', () => {
  it('reads meter.read() each frame', () => {
    const meter: BusMeter = { read: vi.fn(() => new Float32Array([0.7])) };
    render(<OutputWaveform active meter={meter} />);

    (meter.read as ReturnType<typeof vi.fn>).mockClear();
    runFrame();
    expect(meter.read).toHaveBeenCalledTimes(1);
  });

  it('draws flat when meter is null and does not throw', () => {
    expect(() => render(<OutputWaveform active meter={null} />)).not.toThrow();
    drawBarsSpy.mockClear();
    expect(() => runFrame()).not.toThrow();
    expect(drawBarsSpy).toHaveBeenCalled();
    const data = drawBarsSpy.mock.calls[0][2] as Float32Array;
    expect(Array.from(data)).toEqual([0]);
  });

  it('stops the loop on unmount (no frame calls read again)', () => {
    const meter: BusMeter = { read: vi.fn(() => new Float32Array([0.4])) };
    const { unmount } = render(<OutputWaveform active meter={meter} />);

    expect(frameQueue.length).toBe(1);
    const pending = frameQueue[0];
    unmount();
    (meter.read as ReturnType<typeof vi.fn>).mockClear();
    frameQueue = [];
    pending(0);
    expect(meter.read).not.toHaveBeenCalled();
    expect(frameQueue.length).toBe(0);
  });

  it('cancels its pending frame on unmount', () => {
    const cancelled: number[] = [];
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { cancelled.push(id); });
    const { unmount } = render(<OutputWaveform active meter={null} />);
    runFrame();
    const scheduled = rafId;

    unmount();
    expect(cancelled).toEqual([scheduled]);
  });

  it('reads the meter of the latest render', () => {
    const first: BusMeter = { read: vi.fn(() => new Float32Array([0.1])) };
    const second: BusMeter = { read: vi.fn(() => new Float32Array([0.9])) };
    const { rerender } = render(<OutputWaveform active meter={first} />);
    rerender(<OutputWaveform active meter={second} />);

    (first.read as ReturnType<typeof vi.fn>).mockClear();
    runFrame();
    expect(second.read).toHaveBeenCalledTimes(1);
    expect(first.read).not.toHaveBeenCalled();
  });
});

// The strips' colours are theme tokens (spec 2026-10-22 §5): each strip names
// its token, and WaveformStrip resolves it per frame.
describe('waveform colours', () => {
  it('the three strips name their tokens', () => {
    const { container } = render(<InputWaveforms active mode="both" levels={null} />);
    expect(container.querySelector('.waveform-strip--mic')?.getAttribute('data-color-token')).toBe('--sk-waveform-speaker');
    expect(container.querySelector('.waveform-strip--system')?.getAttribute('data-color-token')).toBe('--sk-waveform-participant');
    const out = render(<OutputWaveform active meter={null} />);
    expect(out.container.querySelector('.waveform-strip--output')?.getAttribute('data-color-token')).toBe('--sk-waveform-output');
  });
});
