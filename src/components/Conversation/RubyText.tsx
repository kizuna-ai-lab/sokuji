import { Fragment } from 'react';
import type { RubyPiece } from '../../lib/reading/types';

/**
 * The row's text as ruby pieces (spec 2026-10-15 §4). Karaoke: plain text splits
 * at the played offset; a piece with a reading counts as played once wholly
 * spoken, so a reading is never cut. Offsets are UTF-16, as `played` is.
 */
export function RubyText({ pieces, played }: { pieces: RubyPiece[]; played: number }) {
  let offset = 0;
  return (
    <>
      {pieces.map((piece, i) => {
        const start = offset;
        const end = (offset += piece.text.length);
        if (piece.reading === undefined) {
          if (played <= start) return <Fragment key={i}>{piece.text}</Fragment>;
          if (played >= end) return <span key={i} className="karaoke-played">{piece.text}</span>;
          let cut = played - start;
          // Never between the halves of a surrogate pair.
          if (cut > 0 && cut < piece.text.length && /[\udc00-\udfff]/.test(piece.text[cut])) cut -= 1;
          return (
            <Fragment key={i}>
              {cut > 0 && <span className="karaoke-played">{piece.text.slice(0, cut)}</span>}
              {piece.text.slice(cut)}
            </Fragment>
          );
        }
        const ruby = <ruby>{piece.text}<rt aria-hidden="true">{piece.reading}</rt></ruby>;
        return played >= end ? <span key={i} className="karaoke-played">{ruby}</span> : <Fragment key={i}>{ruby}</Fragment>;
      })}
    </>
  );
}
