import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { User, Users } from 'lucide-react';
import { readingLanguage } from '../../lib/reading/languages';
import type { ReadingLanguage } from '../../lib/reading/types';
import { useReading } from '../../lib/reading/useReading';
import { bigSide, formatClock, type FocusBlock, type FocusLine } from '../../lib/view/focus';
import type { FocusEmphasis, FocusHeader } from '../../lib/view/focusView';
import { personShade } from '../../lib/view/people';
import { PolishLine } from '../Conversation/PolishLine';
import { RubyText } from '../Conversation/RubyText';
import { SpeechReviewLine } from '../Conversation/SpeechReviewLine';
import type { SpeechReviewControls } from '../Conversation/SpeechReviewActions';
import '../MainPanel/ConversationRow.scss';
import '../../styles/karaoke.scss';
import './Focus.scss';

export interface FocusExchangeProps {
  block: FocusBlock;
  emphasis: FocusEmphasis;
  /** What heads the block; caption mode passes 'none'. */
  header: FocusHeader;
  /** Characters of the translation line spoken so far (karaoke). */
  played: number;
  /** The reading languages to annotate, on the big line only; absent or empty, none. */
  readings?: ReadonlySet<ReadingLanguage>;
  /** Faded: an older exchange in caption mode. */
  older?: boolean;
  /** Dimmed: my side, when "Dim what I said" is on. */
  dim?: boolean;
  /** The newest exchange in caption mode: its end stays in view when it is taller than the bar. */
  newest?: boolean;
  /** Speech reviewed before it plays is decided, and marked, under its exchange (the main window). */
  review?: SpeechReviewControls;
  /** Polish's mark, then the translation as it came, under the translation (the main window); captions show the polished words only. */
  polishLines?: boolean;
}

/** Plain text with its first `played` characters lit. */
function Lit({ text, played, stable = Infinity }: { text: string; played: number; stable?: number }) {
  // Never between the halves of a surrogate pair (as RubyText).
  const noSplit = (n: number) => (n > 0 && n < text.length && /[\udc00-\udfff]/.test(text[n]) ? n - 1 : n);
  const cut = noSplit(played);
  // The tail past `stable` is muted, unless already played.
  const settledEnd = Math.max(cut, noSplit(Math.min(text.length, stable)));
  if (cut <= 0 && settledEnd >= text.length) return <>{text}</>;
  return (
    <>
      {cut > 0 && <span className="karaoke-played">{text.slice(0, cut)}</span>}
      {text.slice(cut, settledEnd)}
      {settledEnd < text.length && <span className="text-tentative">{text.slice(settledEnd)}</span>}
    </>
  );
}

/**
 * One exchange in the Focus view: its source line above its translation line, whichever is big, so new text always
 * arrives below. The big line carries readings; the small one is plain, sized and coloured from the big one.
 */
export const FocusExchange = memo(function FocusExchange({
  block, emphasis, header, played, readings, older, dim, newest, review, polishLines,
}: FocusExchangeProps) {
  const { t } = useTranslation();
  const big = bigSide(block.mode, emphasis);
  const bigLine: FocusLine | undefined = block.lines.find((l) => l.side === big);
  const wanted = bigLine && readings && readings.size > 0 ? readingLanguage(bigLine.language) : null;
  const readingLang = wanted && readings?.has(wanted) ? wanted : null;
  const pieces = useReading(bigLine?.text ?? '', readingLang, bigLine ? !bigLine.final : false);

  // One line per sentence spoken; its words with it only where the exchange has several.
  const spoken = new Map<string, string>();
  if (review) {
    for (const row of block.lines.find((l) => l.side === 'translation')?.rows ?? []) {
      spoken.set(row.segmentId, (spoken.get(row.segmentId) ?? '') + row.text);
    }
  }

  const name = block.person !== undefined
    ? t('mainPanel.displayMode.person', { defaultValue: 'Speaker {{n}}', n: block.person })
    : t(
      block.leg === 'speaker' ? 'mainPanel.displayMode.speaker' : 'mainPanel.displayMode.participant',
      block.leg === 'speaker' ? 'Me' : 'Other',
    );
  const time = formatClock(block.t);
  const shade = block.person !== undefined ? ` person-shade-${personShade(block.person)}` : '';

  const classes = [
    'focus-ex',
    `focus-ex--${block.leg}`,
    older ? 'focus-ex--older' : '',
    dim ? 'focus-ex--dim' : '',
    newest ? 'focus-ex--newest' : '',
  ].filter(Boolean).join(' ') + shade;

  return (
    <div className={classes} data-leg={block.leg}>
      {header === 'label' && (
        <div className="focus-head">
          <span className="focus-name">{name}</span>
          <span className="focus-time">{time}</span>
        </div>
      )}
      {header === 'avatar' && (
        <div className="row-header">
          <div className={`row-avatar avatar-${block.leg}${shade}`}>
            {/* The digit repeats the name beside it ("Speaker 2"): read once, there. */}
            {block.person !== undefined
              ? <span className="row-avatar__number" aria-hidden="true">{block.person}</span>
              : block.leg === 'speaker' ? <User size={12} /> : <Users size={12} />}
          </div>
          <div className="row-name">
            <span className="row-name-text">{name}</span>
            <span className="row-time">{time}</span>
          </div>
        </div>
      )}
      <div className="focus-flow">
        <div className="focus-flow__inner">
          {/* In the text's flow, so the first line wraps around it. */}
          {header === 'time' && (
            <div className="focus-head focus-head--time">
              <span className="focus-time">{time}</span>
            </div>
          )}
          {block.lines.map((l) => {
            const isBig = l.side === big;
            const lit = l.side === 'translation' ? played : 0;
            return (
              <div key={l.side} className={`focus-line focus-line--${l.side} focus-line--${isBig ? 'big' : 'small'}`} dir="auto">
                {isBig && pieces ? <RubyText pieces={pieces} played={lit} stable={l.stable} /> : <Lit text={l.text} played={lit} stable={l.stable} />}
              </div>
            );
          })}
        </div>
      </div>
      {/* Under the translation and above its review line, as in the conversation's rows: one per sentence polished. */}
      {polishLines && block.lines.find((l) => l.side === 'translation')?.rows
        .filter((row) => row.polishing || row.polishedFrom !== undefined)
        .map((row) => <PolishLine key={row.key} row={row} />)}
      {review && [...spoken].map(([id, text]) => <SpeechReviewLine key={id} id={id} controls={review} text={spoken.size > 1 ? text.trim() : undefined} />)}
    </div>
  );
});
