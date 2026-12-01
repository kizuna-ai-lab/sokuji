/** How much a join between two streamed chunks stands out from the signal around it. */

/** For each join j (the sample index where a new chunk starts): |x[j] - x[j-1]| divided by the median |x[k] - x[k-1]|
 *  over the 10 ms either side of j (k in [j-w, j+w], k != j, clipped to the signal). A median of 0 gives Infinity for a
 *  step and 0 for no step. Joins outside (0, length) are skipped. */
export function seamRatios(mono: Float32Array, joins: readonly number[], rate: number): number[] {
  const w = Math.round(0.01 * rate);
  const out: number[] = [];
  for (const j of joins) {
    if (!(j > 0 && j < mono.length)) continue;
    const jump = Math.abs(mono[j] - mono[j - 1]);
    const around: number[] = [];
    for (let k = Math.max(1, j - w); k <= Math.min(mono.length - 1, j + w); k++) {
      if (k !== j) around.push(Math.abs(mono[k] - mono[k - 1]));
    }
    around.sort((a, b) => a - b);
    const m = around.length === 0 ? 0 : around.length % 2 ? around[(around.length - 1) / 2] : (around[around.length / 2 - 1] + around[around.length / 2]) / 2;
    out.push(m === 0 ? (jump > 0 ? Infinity : 0) : jump / m);
  }
  return out;
}

export function summarize(ratios: readonly number[]): { max: number; median: number } {
  if (ratios.length === 0) return { max: 0, median: 0 };
  const s = [...ratios].sort((a, b) => a - b);
  const mid = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  return { max: s[s.length - 1], median: mid };
}

/** seams.json's text: the results, one space of indent, and a final newline. JSON has no Infinity or NaN and
 *  JSON.stringify writes them as null, which would read as missing data: a nonfinite figure (a step over a flat window
 *  is Infinity) is written as the string "Infinity", "-Infinity" or "NaN"; finite ones stay numbers. */
export function seamsJson(results: Record<string, unknown>): string {
  const keep = (_key: string, v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v);
  return `${JSON.stringify(results, keep, 1)}\n`;
}
