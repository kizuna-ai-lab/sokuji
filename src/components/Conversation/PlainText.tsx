/** Plain text in up to three runs: played, settled, tentative (the tail past `stable`, unless already played). */
export function PlainText({ text, played, stable }: { text: string; played: number; stable: number }) {
  const settledEnd = Math.max(stable, played);
  return (
    <>
      {played > 0 && <span className="karaoke-played">{text.slice(0, played)}</span>}
      {settledEnd > played && <span>{text.slice(played, settledEnd)}</span>}
      {settledEnd < text.length && <span className="text-tentative">{text.slice(settledEnd)}</span>}
    </>
  );
}
