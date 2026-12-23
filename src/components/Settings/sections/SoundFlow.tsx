// src/components/Settings/sections/SoundFlow.tsx
//
// The session page's "where the sound goes" drawing (mock v18; the owner chose it for wide windows, 2026-11-15): my
// voice transcribed and translated, then made into speech for the other side through the virtual microphone, heard on
// my side too with "I hear it too", my own voice mixed under it with passthrough; the other side's voice translated,
// then made into speech for me. Translating and making speech are two steps (owner, 2026-11-15): with a side's speech
// switch off the translation is still made, only no speech, so the line between the two is dashed.
//
// The boxes follow the run plan (owner, 2026-12-08), each row its own side's (spec 2026-12-12 per-side Translate §6.1):
// one box per unit, as the session will actually run, so a service
// that does several stages is one box with a dashed divider per stage and each stage's part named, and on or off, by
// itself, where that stage's own box would name it; a stage no unit runs (transcription only) is an off box in its
// place. Colour scheme C: a part that is on is outlined and faintly filled in the primary colour, one that is off is
// grey and dashed, one that needs fixing is amber; names and line labels are one soft colour, a reason beside a line
// a readable quieter one. A side the mode does not use is drawn off and dimmed. Drawn in SVG from props alone;
// SessionFlow gathers them. A label too long for its room is squeezed to fit, and no name is drawn under a switch.
// Every name with a setting — a box's, each stage's in a merged box, a line's — takes you to it when clicked or chosen
// with the keyboard (B-27), whatever its state; it changes nothing itself. Only the name is the way in, and only the
// name changes under the pointer, not its box (owner, 2026-12-09). Every session switch sits on the line it controls (owner,
// 2026-12-08), drawn by FlowSwitch from the same rule its row reads; each row has its own Translate switch, which
// changes only its own side (spec 2026-12-12 §6.1).
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { RUN_STAGES, type RunStage } from '../../../lib/lineup/types';
import type { SessionSwitch, SwitchId } from '../../SettingsPage/sessionSwitches';
import { useSwitchNames } from '../../SettingsPage/switchNames';
import { FlowSwitch } from './FlowSwitch';
import { BOX_H, DIVIDER_X, FitText, SLOT, StageBox, type BoxState, type FlowGroup, type Piece } from './flowParts';

/** Where a part of the drawing takes you: a `navigateToSettings` target (the page scrolls to `#<target>-section`). */
export type SoundFlowTarget =
  | 'microphone' | 'participant' | 'participant-source'
  | 'speech-other-hears' | 'speech-review' | 'speech-me-too' | 'speech-passthrough' | 'speech-i-hear' | 'speech-playback'
  | 'lineup-transcription-part' | 'lineup-translation-part' | 'lineup-speech-part' | 'lineup-notes';

export type { FlowGroup };

/** The drawing's two rows: my side's and the other side's. */
export type FlowRow = 'mine' | 'theirs';
/** Each row's own Translate switch. */
const TRANSLATE_ON: Readonly<Record<FlowRow, SwitchId>> = { mine: 'translateSpeaker', theirs: 'translateParticipant' };

export interface SoundFlowProps {
  /** The mode uses my side / the other side. */
  mine: boolean;
  theirs: boolean;
  /** My microphone / the other side's input is on. */
  micOn: boolean;
  theirInputOn: boolean;
  /**
   * The stages that run, one group per unit of the plan, in order; a stage in none is drawn as an off box of its own.
   * Per row when the sides run different plans (one side only transcribing); one list draws both rows alike.
   */
  groups: readonly FlowGroup[] | Readonly<Record<FlowRow, readonly FlowGroup[]>>;
  /** The switches below: the translation the other side hears, I hear it too, the translation I hear. */
  otherHears: boolean;
  meToo: boolean;
  iHear: boolean;
  /** Passthrough is on, and its volume in percent — named on the drawing either way, as its row shows it (B-28). */
  passthroughOn: boolean;
  passthroughPercent: number;
  /** There is a virtual microphone to mix my own voice into (absent: no passthrough line, as no Passthrough row). Default true. */
  virtualBus?: boolean;
  /**
   * The whole-system conflict (spec §7.2): the other side's voice is captured with everything else, so what I hear
   * cannot play. 'blocked': its box is amber and goes to the source list; 'blocked-wanted': the stored choice is "hear",
   * so its line also says it is not in effect yet.
   */
  conflict: 'none' | 'blocked' | 'blocked-wanted';
  /** The notes box (absent: none): on while notes are switched on. */
  notes?: { on: boolean };
  /** The switches on the lines, from the one rule each shares with its row (absent: a drawing with no switches). */
  switches?: Partial<Record<SwitchId, SessionSwitch>>;
  /** Takes you to a part's setting; absent, the drawing is a picture only. */
  onGo?: (target: SoundFlowTarget) => void;
}

/**
 * A name that takes you to its setting: a button in the drawing around the name alone, never its box (owner,
 * 2026-12-09), its hover tip saying what it is and where it goes.
 */
function Go({ target, name, tip, onGo, children }: { target: SoundFlowTarget; name: string; tip?: string; onGo?: (target: SoundFlowTarget) => void; children: ReactNode }) {
  const { t } = useTranslation();
  if (!onGo) return tip ? <g><title>{tip}</title>{children}</g> : <>{children}</>;
  const label = t('settingsPage.audio.flow.goTo', 'Go to the “{{name}}” setting', { name });
  return (
    <g className="sound-flow__go" role="button" tabIndex={0} aria-label={label}
      onClick={() => onGo(target)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        onGo(target);
      }}>
      <title>{tip ? `${tip}\n${label}` : label}</title>
      {children}
    </g>
  );
}

/** The rows' tops (a box is BOX_H high) and the stage slots along them (spec §6.6's geometry). */
const ROW_Y = { mine: 34, theirs: 164 } as const;
const OUT_X = 560;
const OUT_W = 154;
/**
 * The amber box's warning mark: smaller than the names, just left of the name with a small gap, and the two centred in
 * the box together (owner, 2026-12-09), so a short name does not leave the mark alone by the box's edge. The name's
 * room is the box less the mark, the gap and 4 units at each edge; where nothing is measured it is taken at its widest.
 */
const WARN = { size: 10, gap: 4, nameMax: 74 } as const;
/**
 * The review box on my row's way out (owner, 2026-12-23): between Speech and the virtual microphone, and before the
 * "I hear it too" branch, since speech held for review plays on neither. A step of its own and not a switch on the line,
 * because the line runs on while it is off. It takes the room of that line's name, "Translation the other side hears",
 * which is not drawn then: above the box it read as Passthrough's or the box's own (owner, 2026-12-23), and the box the
 * line ends in names the other side and goes to the same setting. The switch inside, its name's room 4 clear of it and of the edge.
 */
const REVIEW = { x0: 432, x1: 532, switchX: 450, labelX: 499, labelMax: 58 } as const;
/** Where "I hear it too" leaves my row's way out, and the height it runs at. */
const EAR = { x: 545, y: 90 } as const;
const middle = ([s0, s1]: readonly [number, number]) => (s0 + s1) / 2;
/**
 * The notes box (spec §6.6) lines up with the rows above and below it (owner, 2026-12-09): the stage boxes' left and
 * right edges, its name under "Transcribe", Live under "Translate" and After under "Speech". Each switch sits just left
 * of its own name, not under the rows' switches, so each reads as one pair with its name (owner, 2026-12-09). Rooms are
 * for names at 11.5 units (CJK 1 em, other characters 0.55 em), each 4 or more clear of the box's edges and of a
 * switch's pointer area (x -16 .. +16) when every name is its widest: Live's 70 holds the longest, "リアルタイム" (ja)
 * 69; Notes' 52 and After's 58 squeeze a few long names, such as "Muistiinpanot" (fi) 82 and "Sesudahnya" (id) 63.
 */
export const NOTES = {
  x: SLOT.transcription[0], y: 102, w: SLOT.speech[1] - SLOT.transcription[0], h: 28,
  labelX: middle(SLOT.transcription), labelMax: 52,
} as const;
/** A notes switch's name: centred here, under the stage name above it, in this room. */
export const SWITCH_NAME = {
  live: { x: middle(SLOT.translation), max: 70 },
  after: { x: middle(SLOT.speech), max: 58 },
} as const;
/** Between a notes switch's pill and its name, and the pill's half width (FlowSwitch's track, 26 wide). */
export const NOTES_SWITCH = { gap: 5, pillHalf: 13 } as const;

/**
 * Where a notes switch goes: just left of its name, by the name's measured width (where nothing is measured, its room).
 * `children` draws the switch at x with its name centred dx right of it.
 */
function NotesSwitch({ name, text, children }: { name: { x: number; max: number }; text: string; children: (x: number, dx: number) => ReactNode }) {
  const ref = useRef<SVGGElement>(null);
  const [width, setWidth] = useState<number>(name.max);
  useLayoutEffect(() => {
    // The name's own fit has run (a child's effect runs first): it is never wider than its room.
    const el = ref.current?.querySelector<SVGTextElement>('.sound-flow__switch-name');
    if (!el || typeof el.getComputedTextLength !== 'function') return;
    setWidth(Math.min(el.getComputedTextLength(), name.max));
  }, [text, name.max]);
  const x = name.x - width / 2 - NOTES_SWITCH.gap - NOTES_SWITCH.pillHalf;
  return <g ref={ref}>{children(x, name.x - x)}</g>;
}

/** Where a name in the drawing takes you, and its name for the way in. */
interface NameGo { target: SoundFlowTarget; name: string; onGo?: (target: SoundFlowTarget) => void; tip?: string }

/**
 * A labelled box; its text is squeezed to the box when it would overflow. `go`: the name's way in to its setting.
 * `warn`: the warning mark beside the name, the two placed by their measured widths.
 */
function Box({ x, y, w, h = BOX_H, label, state, id, labelX, labelMax, go, warn, warnReason }: { x: number; y: number; w: number; h?: number; label: string; state: BoxState; id: string; labelX?: number; labelMax?: number; go?: NameGo; warn?: boolean; warnReason?: string }) {
  const boxRef = useRef<SVGGElement>(null);
  const markRef = useRef<SVGTextElement>(null);
  const [widths, setWidths] = useState<{ mark: number; name: number }>({ mark: WARN.size, name: WARN.nameMax });
  useLayoutEffect(() => {
    if (!warn) return;
    // The name's own fit has run (a child's effect runs first): it is never wider than its room.
    const name = boxRef.current?.querySelector('text');
    const mark = markRef.current;
    if (!name || !mark || typeof name.getComputedTextLength !== 'function') return;
    // The mark is one glyph at a size the drawing sets: a font that draws it wider still leaves it its size's room.
    const next = { mark: Math.min(mark.getComputedTextLength(), WARN.size), name: Math.min(name.getComputedTextLength(), WARN.nameMax) };
    setWidths((was) => (was.mark === next.mark && was.name === next.name ? was : next));
  }, [warn, label]);
  const baseline = y + h / 2 + 4;
  const markX = x + w / 2 - (widths.mark + WARN.gap + widths.name) / 2;
  const nameX = warn ? markX + widths.mark + WARN.gap + widths.name / 2 : labelX ?? x + w / 2;
  const text = <FitText x={nameX} y={baseline} max={warn ? WARN.nameMax : labelMax ?? w - 12}>{label}</FitText>;
  return (
    <>
      <g ref={boxRef} className={`sound-flow__box is-${state}`} data-box={id}>
        {warn && warnReason && <title>{warnReason}</title>}
        <rect x={x} y={y} width={w} height={h} rx={6} fill="none" stroke="currentColor" />
        {go ? <Go {...go}>{text}</Go> : text}
      </g>
      {warn && (
        <g className="sound-flow__warn-tip">
          {warnReason && <title>{warnReason}</title>}
          <text ref={markRef} className="sound-flow__warn" x={markX} y={baseline} fontSize={WARN.size} aria-hidden="true">⚠</text>
        </g>
      )}
    </>
  );
}

const tipRight = (x: number, y: number) => `${x},${y} ${x - 7},${y - 4} ${x - 7},${y + 4}`;
const tipDown = (x: number, y: number) => `${x},${y} ${x - 4},${y - 7} ${x + 4},${y - 7}`;
const tipUp = (x: number, y: number) => `${x},${y} ${x - 4},${y + 7} ${x + 4},${y + 7}`;

/** A line, its arrow and its label; `why`: the label says why the line is off, in the readable reason grey. */
function Leg({ name, on, d, tip, label, lx = 0, ly = 0, max = 0, why, go }: { name?: string; on: boolean; d: string; tip: string; label?: string; lx?: number; ly?: number; max?: number; why?: boolean; go?: NameGo }) {
  const text = label !== undefined && <FitText className={why ? 'sound-flow__reason' : undefined} x={lx} y={ly} max={max}>{label}</FitText>;
  return (
    <g className={`sound-flow__leg ${on ? 'is-on' : 'is-off'}`} data-leg={name}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth={1.6} />
      <polygon points={tip} fill="currentColor" />
      {go && text ? <Go {...go}>{text}</Go> : text}
    </g>
  );
}

/** The row's boxes: consecutive stages of one group are one box; a stage no group runs is a box of its own, off. */
function piecesOf(groups: readonly FlowGroup[]): Piece[] {
  const pieces: Piece[] = [];
  for (const stage of RUN_STAGES) {
    const group = groups.find((g) => g.stages.includes(stage)) ?? null;
    const last = pieces[pieces.length - 1];
    if (group && last?.group === group) last.stages.push(stage);
    else pieces.push({ stages: [stage], group });
  }
  return pieces;
}

/** Each stage's name goes to that stage: its part of a card it shares with other stages, or its own card. */
const TARGET_OF: Record<RunStage, SoundFlowTarget> = { transcription: 'lineup-transcription-part', translation: 'lineup-translation-part', speech: 'lineup-speech-part' };
const slotX = (piece: Piece): [number, number] => [SLOT[piece.stages[0]][0], SLOT[piece.stages[piece.stages.length - 1]][1]];

export function SoundFlow({
  mine, theirs, micOn, theirInputOn, groups, otherHears, meToo, iHear, passthroughOn, passthroughPercent, virtualBus = true, conflict, notes, switches = {}, onGo,
}: SoundFlowProps) {
  const { t } = useTranslation();
  const names: Record<RunStage, string> = {
    transcription: t('settingsPage.audio.flow.transcribe', 'Transcribe'),
    translation: t('settingsPage.audio.flow.translate', 'Translate'),
    speech: t('settingsPage.audio.flow.speech', 'Speech'),
  };
  const merged = (stages: readonly RunStage[]) => {
    const key = stages.join('+');
    if (key === 'transcription+translation') return t('settingsPage.audio.flow.transcribeTranslate', 'Transcribe + translate');
    if (key === 'transcription+translation+speech') return t('settingsPage.audio.flow.transcribeTranslateSpeech', 'Transcribe + translate + speech');
    // The joiner is the language's own: Japanese and Chinese write a full-width plus, the rest a spaced one.
    return stages.map((s) => names[s]).join(t('settingsPage.audio.flow.joiner', ' + '));
  };
  const passthroughName = t('audioPanel.realVoicePassthrough', 'Passthrough');
  const myMic = t('settingsPage.audio.flow.myMic', 'My microphone');
  const theirVoice = t('settingsPage.audio.flow.theirVoice', "The other side's voice");
  const toThem = t('settingsPage.audio.flow.toThem', 'Virtual mic → the other side');
  const myDevice = t('settingsPage.audio.flow.myDevice', 'My playback device');
  const notesName = t('settingsPage.audio.flow.notes', 'Notes');
  const otherHearsName = t('audioPanel.otherHears', 'Translation the other side hears');
  const meTooName = t('audioPanel.meToo', 'I hear it too');
  const iHearName = t('audioPanel.iHear', 'Translation I hear');
  // One label, never broken in two (spec §7.2): "Translation I hear · not in effect yet".
  const notInEffect = `${iHearName} ${t('settingsPage.audio.flow.notInEffect', '· not in effect yet')}`;
  // The reason the amber box and its warning mark give on hover: the same words as the blocked row and sentence.
  const blockedWholeSystem = t('audioPanel.blockedWholeSystem', 'All system sound is being captured: these playback options are off, so the translation is not translated again.');
  const warnReason = conflict === 'blocked-wanted' ? `${blockedWholeSystem} ${notInEffect}` : blockedWholeSystem;
  // Each row's Translate switch says what it does to its own side (spec §6.1).
  const translateTip = (on: boolean) => (on
    ? t('settingsPage.audio.flow.translateTipOn', 'Translate · on. Off means this side is only transcribed.')
    : t('settingsPage.audio.flow.translateTipOff', 'Translate · off: this side is only transcribed.'));
  const switchNames = useSwitchNames();
  // Two switches named Translate: a screen reader, which does not see which row one stands on, hears whose it is.
  const labels: Record<SwitchId, string> = {
    ...switchNames,
    translateSpeaker: t('settingsPage.audio.flow.translateMine', 'Translate what I say'),
    translateParticipant: t('settingsPage.audio.flow.translateTheirs', 'Translate what the other side says'),
  };
  /** A switch on its line at (x, y), when its row is offered; `named`: where its name is written beside it, and its room. */
  const flowSwitch = (id: SwitchId, x: number, y: number, extra?: { tip?: string; inBox?: boolean; named?: { dx: number; max: number } }) => {
    const sw = switches[id];
    return sw && (
      <FlowSwitch key={`${id}-${y}`} sw={sw} x={x} y={y} label={labels[id]} tip={extra?.tip} inBox={extra?.inBox}>
        {/* The switch's own name says it already: hidden from a screen reader. */}
        {extra?.named && <FitText className="sound-flow__switch-name" x={extra.named.dx} y={4} max={extra.named.max} hidden>{switchNames[id]}</FitText>}
      </FlowSwitch>
    );
  };
  const rowGroups = (side: FlowRow): readonly FlowGroup[] => ('mine' in groups ? groups[side] : groups);
  const runsOn = (side: FlowRow, stage: RunStage) => rowGroups(side).some((g) => g.stages.includes(stage));
  const used = { mine, theirs };

  /** One side's row: its source, its stage boxes and the lines between them, the line out of the last one and its label. */
  const row = (side: FlowRow, switchOn: boolean) => {
    const groups = rowGroups(side);
    const pieces = piecesOf(groups);
    const runs = (stage: RunStage) => runsOn(side, stage);
    const speechRuns = runs('speech');
    const translateId = TRANSLATE_ON[side];
    const y = ROW_Y[side];
    const mid = y + BOX_H / 2;
    const prefix = side === 'mine' ? 'mine' : 'their';
    const isUsed = used[side];
    const warn = side === 'theirs' && conflict !== 'none';
    const sourceOn = side === 'mine' ? micOn : theirInputOn;
    const sourceName = side === 'mine' ? myMic : theirVoice;
    const sourceTarget: SoundFlowTarget = side === 'mine' ? 'microphone' : warn ? 'participant-source' : 'participant';
    const sourceState: BoxState = warn ? 'warn' : isUsed && sourceOn ? 'on' : 'off';
    // This side's translation is spoken: the line out of its speech, and for mine the virtual microphone's.
    const speechPart = isUsed && speechRuns && switchOn;
    // What goes into the virtual microphone, as the routes play it (`routesFor`): my spoken translation, and
    // passthrough under it, a sub-row of that one (nothing passes while it is off); while my side only transcribes,
    // passthrough by its own switch (spec 2026-12-12 §6.7). The box is on exactly while one of these lines runs (spec
    // §6.5), so all three read these two.
    const transcribesOnly = isUsed && !runs('translation');
    const intoMic = { speech: speechPart, passthrough: virtualBus && passthroughOn && (speechPart || transcribesOnly) };
    const outName = side === 'mine' ? otherHearsName : iHearName;
    const translateRuns = isUsed && runs('translation');
    const review = side === 'mine' ? switches.reviewSpeech : undefined;
    return (
      <g className={`sound-flow__side${isUsed ? '' : ' is-unused'}`} data-side={side}>
        <Box x={6} y={y} w={96} label={sourceName} state={sourceState} id={side === 'mine' ? 'mic' : 'voice'} warn={warn} warnReason={warn ? warnReason : undefined}
          go={{ target: sourceTarget, name: sourceName, onGo, tip: warn ? warnReason : undefined }} />
        {/* The voice goes into its transcription whatever the switches say. */}
        <Leg on={isUsed} d={`M102 ${mid}H121`} tip={tipRight(128, mid)} />
        {/* The lines between boxes: none inside a box that holds both stages. */}
        {pieces.slice(1).map((piece) => {
          const stage = piece.stages[0];
          if (stage === 'speech') {
            return <Leg key="speech" name={`${prefix}Speech`} on={speechPart && translateRuns} d={`M298 ${mid}H341`} tip={tipRight(348, mid)} />;
          }
          return <Leg key="translate" name={`${prefix}Translate`} on={translateRuns} d={`M188 ${mid}H231`} tip={tipRight(238, mid)} />;
        })}
        {pieces.map((piece) => {
          const [x0, x1] = slotX(piece);
          const partOn = (stage: RunStage) => isUsed && piece.group !== null && (stage !== 'speech' || switchOn);
          const state: BoxState = piece.stages.some(partOn) ? 'on' : 'off';
          const label = piece.stages.length === 1 ? names[piece.stages[0]] : merged(piece.stages);
          const service = piece.group?.service;
          // Keyed by its first stage, which a piece keeps when Translate off splits a merged box or Translate on joins it
          // back: the switch on it stays the same node, and keeps the keyboard's focus.
          return (
            <g key={piece.stages[0]}>
              {/* Each stage's name is its own way in, to its own stage; the tip names the whole box and its service. */}
              <StageBox piece={piece} x0={x0} x1={x1} y={y} label={label} names={names} state={state} partOn={partOn}
                switchAt={[switches[translateId] ? DIVIDER_X[0] : null, switches[side === 'mine' ? 'otherHears' : 'iHear'] ? DIVIDER_X[1] : null]}
                wrap={(stage, name) => (
                  <Go target={TARGET_OF[stage]} name={names[stage]} tip={service ? `${label} · ${service}` : undefined} onGo={onGo}>{name}</Go>
                )} />
              {/* In the order of the tab key, a switch follows the box it follows on the line. */}
              {piece.stages.includes('transcription') && flowSwitch(translateId, DIVIDER_X[0], mid, {
                inBox: piece.stages.includes('translation'), tip: translateTip(switches[translateId]?.on ?? true),
              })}
              {piece.stages.includes('translation') && flowSwitch(side === 'mine' ? 'otherHears' : 'iHear', DIVIDER_X[1], mid, { inBox: piece.stages.includes('speech') })}
            </g>
          );
        })}
        <Leg name={side === 'mine' ? 'otherHears' : 'iHear'} on={speechPart} d={review ? `M416 ${mid}H${REVIEW.x0}M${REVIEW.x1} ${mid}H553` : `M416 ${mid}H553`} tip={tipRight(OUT_X, mid)}
          label={side === 'theirs' && conflict === 'blocked-wanted' ? notInEffect : review ? undefined : outName} lx={488} ly={mid - 7} max={136}
          why={side === 'theirs' && conflict === 'blocked-wanted'}
          go={{ target: side === 'mine' ? 'speech-other-hears' : 'speech-i-hear', name: outName, onGo }} />
        {notes && (
          <Leg name={side === 'mine' ? 'notesMine' : 'notesTheirs'} on={notes.on && isUsed}
            d={side === 'mine' ? `M158 ${y + BOX_H}V95` : `M158 ${y}V137`} tip={side === 'mine' ? tipDown(158, 102) : tipUp(158, 130)} />
        )}
        {review && (
          <>
            <Box x={REVIEW.x0} y={y} w={REVIEW.x1 - REVIEW.x0} label={t('settingsPage.audio.flow.switchReview', 'Review')} id="review"
              state={speechPart && review.on && !review.dim ? 'on' : 'off'} labelX={REVIEW.labelX} labelMax={REVIEW.labelMax}
              go={{ target: 'speech-review', name: switchNames.reviewSpeech, onGo }} />
            {flowSwitch('reviewSpeech', REVIEW.switchX, mid, { inBox: true })}
          </>
        )}
        {side === 'mine' && (
          <>
            <Box x={OUT_X} y={y} w={OUT_W} label={toThem} state={virtualBus && (intoMic.speech || intoMic.passthrough) ? 'on' : 'off'} id="virtual-mic"
              go={{ target: 'speech-other-hears', name: toThem, onGo }} />
            <Leg name="meToo" on={isUsed && speechRuns && otherHears && meToo} d={`M${EAR.x} ${mid}V${EAR.y}H640V${ROW_Y.theirs}`} tip={tipDown(640, ROW_Y.theirs)}
              label={meTooName} lx={595} ly={EAR.y - 6} max={80}
              go={{ target: 'speech-me-too', name: meTooName, onGo }} />
            {flowSwitch('meToo', 640, 116)}
            {/* Its name is above its line, as every line's is, and beside its switch: under it, it read as the boxes' (owner, 2026-12-23). */}
            {virtualBus && (
              <Leg name="passthrough" on={intoMic.passthrough} d={`M54 ${y}V14H637V${y - 7}`} tip={tipDown(637, y)}
                label={`${passthroughName} ${passthroughPercent}%`} lx={350} ly={9} max={140}
                go={{ target: 'speech-passthrough', name: passthroughName, onGo }} />
            )}
            {/* Its line runs along the drawing's top edge. */}
            {virtualBus && flowSwitch('passthrough', 260, 14)}
          </>
        )}
      </g>
    );
  };

  const playbackOn = (theirs && runsOn('theirs', 'speech') && iHear) || (mine && runsOn('mine', 'speech') && otherHears && meToo);
  return (
    <figure className="sound-flow">
      {/* A picture while nothing in it can be used; a group once a part takes you to its setting or a switch can be flipped. */}
      <svg viewBox="0 0 720 206" role={onGo || Object.keys(switches).length > 0 ? 'group' : 'img'} aria-label={t('settingsPage.audio.flow.ariaSteps', 'Where the sound goes: what I say is translated, then made into speech that goes into the virtual microphone for the other side, and plays on my side too when I hear it; what the other side says is translated, then made into speech that plays on my playback device. With a speech switch off, the translation is made but not spoken.')}>
        {row('mine', otherHears)}
        {row('theirs', iHear)}
        <Box x={OUT_X} y={ROW_Y.theirs} w={OUT_W} label={myDevice} state={playbackOn ? 'on' : 'off'} id="playback"
          go={{ target: 'speech-playback', name: myDevice, onGo }} />
        {notes && (
          // Its two switches go inside, right of the name, each just left of its own name.
          <Box x={NOTES.x} y={NOTES.y} w={NOTES.w} h={NOTES.h} label={notesName} state={notes.on ? 'on' : 'off'} id="notes" labelX={NOTES.labelX} labelMax={NOTES.labelMax}
            go={{ target: 'lineup-notes', name: notesName, onGo }} />
        )}
        {notes && (
          <>
            {switches.liveNotes && (
              <NotesSwitch name={SWITCH_NAME.live} text={switchNames.liveNotes}>
                {(x, dx) => flowSwitch('liveNotes', x, NOTES.y + NOTES.h / 2, { named: { dx, max: SWITCH_NAME.live.max }, inBox: true })}
              </NotesSwitch>
            )}
            {switches.notesAfter && (
              <NotesSwitch name={SWITCH_NAME.after} text={switchNames.notesAfter}>
                {(x, dx) => flowSwitch('notesAfter', x, NOTES.y + NOTES.h / 2, { named: { dx, max: SWITCH_NAME.after.max }, inBox: true })}
              </NotesSwitch>
            )}
          </>
        )}
      </svg>
      <figcaption>{t('settingsPage.audio.flow.caption', 'Where the sound goes. Lit lines are on now, dashed ones off; they follow the switches below.')}</figcaption>
    </figure>
  );
}
