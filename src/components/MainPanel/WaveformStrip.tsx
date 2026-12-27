import React, { useEffect, useLayoutEffect, useRef } from 'react';
import './WaveformStrip.scss';
import { WavRenderer } from '../../utils/wav_renderer';
import { subscribeScheme } from '../../lib/theme/theme';

/** Drawn when a strip has nothing to show: muted, ended, or no meter at all. */
const FLAT = new Float32Array([0]);

/** The gap between bars on the canvas the strip was first laid out on (300px) — the look the bars keep. */
const LAYOUT_WIDTH = 300;
const BAR_SPACING = 8;

/**
 * The gap between bars for a canvas this wide. The canvas bitmap now follows the strip's real width (110px, or about
 * 14px for Both mode's halves in the narrowest footer); scaling the 300px layout's gap keeps the bars the proportions
 * they had when a 300px bitmap was shrunk into the strip (at 110px: bars ≈ 7.7px, gaps ≈ 2.9px). Never less than 1px,
 * so even the narrowest meter still draws bars.
 */
const barSpacing = (width: number): number => Math.max(1, (width * BAR_SPACING) / LAYOUT_WIDTH);

interface WaveformStripProps {
  kind: 'mic' | 'system' | 'output';
  /** Read the current spectrum frame each animation frame; `null` draws flat. */
  read: () => Float32Array | null;
  /**
   * Whether a session runs. The strip redraws on every frame only then: a loop
   * left running keeps the GPU process busy, and Windows' timer at 1 ms (#1000).
   */
  active: boolean;
  /**
   * The bars' colour, as the name of a theme token (`--sk-waveform-…`). A
   * canvas cannot read a custom property, so the strip resolves it from the
   * computed style, once and again after every scheme apply: a scheme change
   * shows on the next frame (spec 2026-10-22 §5).
   */
  colorToken: string;
  width?: 'full' | 'half';
  label?: string;
  /** Optional hover tooltip describing what this strip shows. */
  title?: string;
}

const DEFAULT_LABELS: Record<WaveformStripProps['kind'], string> = {
  mic: 'mic',
  system: 'sys',
  output: 'out',
};

/**
 * The strip's own draw loop (`MainPanel.tsx:3878-3905` before the port):
 * sizes the canvas from its offset size on first draw, clears, and draws
 * today's bars. `read` is threaded through a ref so a fresh closure every
 * render (a new `levels`/`meter` object, or a new `read` callback) never
 * restarts the `requestAnimationFrame` loop — only unmount does. The ref is
 * written after commit, never during render: a render React discards must
 * not hand the running loop its callback. The loop's lifetime is the strip's
 * own: mounting `WaveformStrip` starts it against this canvas, unmounting
 * cancels its pending frame and stops it for good, so a strip that mounts
 * again later gets a brand-new canvas and a brand-new loop rather than
 * inheriting a stale context from the one that was removed. While not
 * `active` the strip clears its bars once and asks for no frame.
 */
function useWaveform(read: () => Float32Array | null, colorToken: string, active: boolean): React.RefObject<HTMLCanvasElement | null> {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const readRef = useRef(read);
  useLayoutEffect(() => {
    readRef.current = read;
  }, [read]);

  useEffect(() => {
    let isLoaded = true;
    let frame = 0;
    let ctx: CanvasRenderingContext2D | null = null;
    // Resolved on the first frame and again after a scheme apply, not every
    // frame: a style read per frame per strip is wasted work for a value that
    // only a theme change moves.
    let colour: string | null = null;
    const unsubscribe = subscribeScheme(() => { colour = null; });
    const draw = () => {
      if (!isLoaded) return;
      const canvas = canvasRef.current;
      if (canvas) {
        // Again when the element's width changes (a narrowed footer), so the bars are not drawn stretched; a hidden
        // element (no width) keeps what it has.
        if (!canvas.width || !canvas.height || (canvas.offsetWidth > 0 && canvas.width !== canvas.offsetWidth)) {
          canvas.width = canvas.offsetWidth;
          canvas.height = canvas.offsetHeight;
        }
        ctx = ctx || canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          if (colour === null) colour = getComputedStyle(canvas).getPropertyValue(colorToken).trim();
          WavRenderer.drawBars(canvas, ctx, (active ? readRef.current() : null) ?? FLAT, colour, 10, 0, barSpacing(canvas.width));
        }
      }
      if (active) frame = requestAnimationFrame(draw);
    };
    draw();
    return () => {
      isLoaded = false;
      unsubscribe();
      cancelAnimationFrame(frame);
    };
  }, [colorToken, active]);

  return canvasRef;
}

const WaveformStrip: React.FC<WaveformStripProps> = ({ kind, read, active, colorToken, width = 'full', label, title }) => {
  const canvasRef = useWaveform(read, colorToken, active);
  const cls = `waveform-strip waveform-strip--${kind} waveform-strip--${width}`;
  return (
    <div className={cls} title={title} data-color-token={colorToken}>
      <span className="waveform-strip__label">{label ?? DEFAULT_LABELS[kind]}</span>
      <canvas ref={canvasRef} className="waveform-strip__canvas" />
    </div>
  );
};

export default WaveformStrip;
