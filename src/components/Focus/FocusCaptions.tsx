import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { SegmentId } from '../../lib/conversation/types';
import type { Entry } from '../../lib/projection/types';
import type { ReadingLanguage } from '../../lib/reading/types';
import type { LegFilters } from '../../lib/view/filter';
import { focusItems, playedChars, type FocusItem } from '../../lib/view/focus';
import type { FocusViewSettings } from '../../lib/view/focusView';
import { noticeText } from '../../lib/view/noticeText';
import { FocusExchange } from './FocusExchange';
import { focusStyle } from './FocusList';
import './Focus.scss';

export interface FocusCaptionsProps {
  /** The visible entries (transient notices already gone). */
  entries: readonly Entry[];
  /** Characters spoken so far, per segment (karaoke). */
  lit: ReadonlyMap<SegmentId, number>;
  /** Caption mode's side modes for the Focus view. */
  filters: LegFilters;
  settings: FocusViewSettings;
  /** The reading languages, on the big line; the desktop's caption window only. */
  readings?: ReadonlySet<ReadingLanguage>;
}

/** Caption mode's big colour when the user set none. */
export const FOCUS_CAPTION_COLOR = '#ffffff';

/**
 * Caption mode in the Focus view: the newest few exchanges after the side filters, pinned to the bottom of the bar,
 * older ones faded, the newest one's end always in view. A notice takes an exchange's place, drawn small.
 */
export function FocusCaptions({ entries, lit, filters, settings, readings }: FocusCaptionsProps) {
  const { t } = useTranslation();
  const previous = useRef<readonly FocusItem[]>([]);
  const items = useMemo(() => {
    const next = focusItems(entries, filters, previous.current);
    previous.current = next;
    return next;
  }, [entries, filters]);
  const shown = items.slice(-settings.lines);
  let newest = -1;
  shown.forEach((item, i) => { if (item.kind === 'exchange') newest = i; });

  return (
    <div
      className={`focus-cap focus-cap--${settings.align}`}
      style={focusStyle(settings, settings.bigColor ?? FOCUS_CAPTION_COLOR)}
    >
      {/* One child, so the bar can pin it to its bottom and clip what is above (column-reverse). */}
      <div className="focus-cap__stack">
        {shown.map((item, i) => {
          if (item.kind === 'notice') {
            return (
              <div key={item.notice.id} className={`focus-cap__notice focus-cap__notice--${item.notice.severity}`} dir="auto">
                {noticeText(t, item.notice)}
              </div>
            );
          }
          const translation = item.lines.find((l) => l.side === 'translation');
          return (
            <FocusExchange
              key={item.key}
              block={item}
              emphasis={settings.emphasis}
              header="none"
              played={translation ? playedChars(translation.rows, lit) : 0}
              readings={readings}
              older={settings.fadeOlder && i !== newest}
              dim={settings.dimMine && item.leg === 'speaker'}
              newest={i === newest}
            />
          );
        })}
      </div>
    </div>
  );
}
