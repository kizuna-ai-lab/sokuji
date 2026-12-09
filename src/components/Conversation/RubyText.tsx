import { Fragment } from 'react';
import type { RubyPiece } from '../../lib/reading/types';

/**
 * The row's text as ruby pieces (spec 2026-10-15 §4). Karaoke: plain text splits
 * at the played offset; a piece with a reading counts as played once wholly
 * spoken, so a reading is never cut. Offsets are UTF-16, as `played` is.
 */
export function RubyText({ pieces, played, stable = Infinity }: { pieces: RubyPiece[]; played: number; stable?: number }) {
  let offset = 0;
  return (
    <>
      {pieces.map((piece, i) => {
        const start = offset;
        const end = (offset += piece.text.length);
        if (piece.reading === undefined) {
          if (played >= end) return <span key={i} className="karaoke-played">{piece.text}</span>;
          const noSplit = (c: number) => (c > 0 && c < piece.text.length && /[\udc00-\udfff]/.test(piece.text[c]) ? c - 1 : c);
          // Never between the halves of a surrogate pair.
          const cut = played <= start ? 0 : noSplit(played - start);
          const tail = Math.max(cut, noSplit(Math.min(piece.text.length, Math.max(0, stable - start))));
          return (
            <Fragment key={i}>
              {cut > 0 && <span className="karaoke-played">{piece.text.slice(0, cut)}</span>}
              {piece.text.slice(cut, tail)}
              {tail < piece.text.length && <span className="text-tentative">{piece.text.slice(tail)}</span>}
            </Fragment>
          );
        }
        const ruby = <ruby>{piece.text}<rt aria-hidden="true">{piece.reading}</rt></ruby>;
        if (played >= end) return <span key={i} className="karaoke-played">{ruby}</span>;
        // A reading is muted only when it starts at or past `stable`, so it is never cut.
        return start >= stable ? <span key={i} className="text-tentative">{ruby}</span> : <Fragment key={i}>{ruby}</Fragment>;
      })}
    </>
  );
}
