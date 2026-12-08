// src/components/Settings/sections/SoundFlow.tsx
//
// The session page's "where the sound goes" drawing (mock v18; the owner chose it for wide windows, 2026-11-15): my
// voice transcribed and translated, then made into speech for the other side through the virtual microphone, heard on
// my side too with "I hear it too", my own voice mixed under it with passthrough; the other side's voice translated,
// then made into speech for me. Translating and making speech are two steps (owner, 2026-11-15): with a side's speech
// switch off the translation is still made, only no speech, so the line between the two is dashed.
//
// The boxes follow the run plan (owner, 2026-12-08): one box per unit, as the session will actually run, so a service
// that does several stages is one box with a dashed divider per stage and each stage's part named, and on or off, by
// itself, where that stage's own box would name it; a stage no unit runs (transcription only) is an off box in its
// place. Colour scheme C: a part that is on is outlined and faintly filled in the primary colour, one that is off is
// grey and dashed, one that needs fixing is amber; names and line labels are one soft colour, a reason beside a line
// a readable quieter one. A side the mode does not use is drawn off and dimmed. Drawn in SVG from props alone;
// SessionFlow gathers them. A label too long for its room is squeezed to fit, and no name is drawn under a switch.
// Every part with a setting — boxes, lines' names — takes you to it when clicked or chosen with the keyboard (B-27),
// whatever its state; it changes nothing itself. Every session switch sits on the line it controls (owner,
// 2026-12-08), drawn by FlowSwitch from the same rule its row reads; Translate is on both rows, one copy focusable.
import { Fragment, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { RUN_STAGES, type RunStage } from '../../../lib/lineup/types';
import type { SessionSwitch, SwitchId } from '../../SettingsPage/sessionSwitches';
import { FlowSwitch } from './FlowSwitch';

/** Where a part of the drawing takes you: a `navigateToSettings` target (the page scrolls to `#<target>-section`). */
export type SoundFlowTarget =
  | 'microphone' | 'participant' | 'participant-source'
  | 'speech-other-hears' | 'speech-me-too' | 'speech-passthrough' | 'speech-i-hear' | 'speech-playback'
  | 'lineup-transcription' | 'lineup-translation' | 'lineup-speech' | 'lineup-notes';

/** The stages one unit of the run plan serves, and the service that does it (its display name, for the hover tip). */
export interface FlowGroup { stages: readonly RunStage[]; service: string | null }

export interface SoundFlowProps {
  /** The mode uses my side / the other side. */
  mine: boolean;
  theirs: boolean;
  /** My microphone / the other side's input is on. */
  micOn: boolean;
  theirInputOn: boolean;
  /** The stages that run, one group per unit of the plan, in order; a stage in none is drawn as an off box of its own. */
  groups: readonly FlowGroup[];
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

/** A part that takes you to its setting: a button in the drawing, its hover tip saying what it is and where it goes. */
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

const BOX_H = 34;
/** The rows' tops (a box is BOX_H high) and the stage slots along them (spec §6.6's geometry). */
const ROW_Y = { mine: 34, theirs: 164 } as const;
const SLOT: Readonly<Record<RunStage, readonly [number, number]>> = { transcription: [128, 188], translation: [238, 298], speech: [348, 416] };
/** Where the stages' parts of a merged box meet: the middle of the 50-unit gaps the switches will sit in. */
const DIVIDER_X = [213, 323] as const;
const OUT_X = 560;
const OUT_W = 154;
/**
 * The amber box's warning mark: smaller than the names, at the box's left edge, and the name in the room right of it
 * with a gap, so neither touches the other (review fix: the mark sat on the name's first letters).
 */
const WARN = { x: 10, size: 10, labelX: 61, labelMax: 74 } as const;
/**
 * The notes box (spec §6.6): its name, then each switch with its name written left of it. Wide so that no name is
 * squeezed much in any language (owner, 2026-12-08): its left edge, top and height stay, it runs right to x 458, 16
 * short of the "I hear it too" leg at x 474. Rooms are for names at 11.5 px (CJK 1 em, other characters 0.55 em):
 * Notes "Muistiinpanot" (fi) 82, Live "リアルタイム" (ja) 69, After "Sesudahnya" (id) 63.
 */
export const NOTES = { x: 128, y: 102, w: 330, h: 28, labelX: 182, labelMax: 88, live: 326, after: 433 } as const;
/** A switch's name beside it: its end this far left of the pill's centre (clear of the line-breaking rect), its room. */
export const SWITCH_NAME = { dx: -18, max: { liveNotes: 72, notesAfter: 66 } } as const;

type BoxState = 'on' | 'off' | 'warn';

/** A labelled box; its text is squeezed to the box when it would overflow. */
function Box({ x, y, w, h = BOX_H, label, state, id, labelX, labelMax }: { x: number; y: number; w: number; h?: number; label: string; state: BoxState; id: string; labelX?: number; labelMax?: number }) {
  return (
    <g className={`sound-flow__box is-${state}`} data-box={id}>
      <rect x={x} y={y} width={w} height={h} rx={6} fill="none" stroke="currentColor" />
      <FitText x={labelX ?? x + w / 2} y={y + h / 2 + 4} max={labelMax ?? w - 12}>{label}</FitText>
    </g>
  );
}

/** Text centred at x (or ending there), never wider than `max`. */
function FitText({ x, y, max, className, anchor = 'middle', hidden, children }: { x: number; y: number; max: number; className?: string; anchor?: 'middle' | 'end'; hidden?: boolean; children: string }) {
  const ref = useRef<SVGTextElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof el.getComputedTextLength !== 'function') return;
    el.removeAttribute('textLength');
    el.removeAttribute('lengthAdjust');
    if (el.getComputedTextLength() > max) {
      el.setAttribute('textLength', String(max));
      el.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    }
  }, [children, max]);
  return <text ref={ref} className={className} x={x} y={y} textAnchor={anchor} fill="currentColor" aria-hidden={hidden || undefined}>{children}</text>;
}

const tipRight = (x: number, y: number) => `${x},${y} ${x - 7},${y - 4} ${x - 7},${y + 4}`;
const tipDown = (x: number, y: number) => `${x},${y} ${x - 4},${y - 7} ${x + 4},${y - 7}`;
const tipUp = (x: number, y: number) => `${x},${y} ${x - 4},${y + 7} ${x + 4},${y + 7}`;

interface LegGo { target: SoundFlowTarget; name: string; onGo?: (target: SoundFlowTarget) => void }

/** A line, its arrow and its label; `why`: the label says why the line is off, in the readable reason grey. */
function Leg({ name, on, d, tip, label, lx = 0, ly = 0, max = 0, why, go }: { name?: string; on: boolean; d: string; tip: string; label?: string; lx?: number; ly?: number; max?: number; why?: boolean; go?: LegGo }) {
  const text = label !== undefined && <FitText className={why ? 'sound-flow__reason' : undefined} x={lx} y={ly} max={max}>{label}</FitText>;
  return (
    <g className={`sound-flow__leg ${on ? 'is-on' : 'is-off'}`} data-leg={name}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth={1.6} />
      <polygon points={tip} fill="currentColor" />
      {go && text ? <Go {...go}>{text}</Go> : text}
    </g>
  );
}

/** A piece of a side's row: the stages one box holds, and the group that runs them (none: no unit runs them). */
interface Piece { stages: RunStage[]; group: FlowGroup | null }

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

const TARGET_OF: Record<RunStage, SoundFlowTarget> = { transcription: 'lineup-transcription', translation: 'lineup-translation', speech: 'lineup-speech' };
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
  // Translate is drawn on both rows and moves as one: hovering either copy lights both.
  const [translateHover, setTranslateHover] = useState(false);
  const translateName = names.translation;
  const translateTip = switches.translate?.on
    ? t('settingsPage.audio.flow.translateTipOn', 'Translate · on. Off means transcribe only; both rows change together.')
    : t('settingsPage.audio.flow.translateTipOff', 'Translate · off: this session only transcribes.');
  const switchNames: Record<SwitchId, string> = {
    translate: translateName,
    otherHears: t('settingsPage.audio.flow.switchOtherHears', 'The other side hears'),
    iHear: t('settingsPage.audio.flow.switchIHear', 'I hear'),
    meToo: meTooName,
    passthrough: passthroughName,
    liveNotes: t('settingsPage.audio.flow.switchLive', 'Live'),
    notesAfter: t('settingsPage.audio.flow.switchAfter', 'After'),
  };
  /** A switch on its line at (x, y), when its row is offered; `named`: its name written left of it, in this room. */
  const flowSwitch = (id: SwitchId, x: number, y: number, extra?: { focusable?: boolean; tip?: string; hover?: boolean; onHover?: (on: boolean) => void; lockSide?: 'above' | 'right' | 'inside'; inBox?: boolean; named?: number }) => {
    const sw = switches[id];
    return sw && (
      <FlowSwitch key={`${id}-${y}`} sw={sw} x={x} y={y} focusable={extra?.focusable ?? true} label={switchNames[id]} tip={extra?.tip} hover={extra?.hover} onHover={extra?.onHover} lockSide={extra?.inBox ? 'inside' : extra?.lockSide} inBox={extra?.inBox}>
        {/* The switch's own name says it already: hidden from a screen reader. */}
        {extra?.named !== undefined && <FitText className="sound-flow__switch-name" x={SWITCH_NAME.dx} y={4} max={extra.named} anchor="end" hidden>{switchNames[id]}</FitText>}
      </FlowSwitch>
    );
  };
  // Its keyboard copy is on the first row the mode uses.
  const translateRow = mine ? 'mine' : 'theirs';

  const pieces = piecesOf(groups);
  const runs = (stage: RunStage) => groups.some((g) => g.stages.includes(stage));
  const speechRuns = runs('speech');
  const used = { mine, theirs };

  /** One side's row: its source, its stage boxes and the lines between them, the line out of the last one and its label. */
  const row = (side: 'mine' | 'theirs', switchOn: boolean) => {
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
    // passthrough under it, a sub-row of that one (nothing passes while it is off). The box is on exactly while one of
    // these lines runs (spec §6.5), so all three read these two.
    const intoMic = { speech: speechPart, passthrough: virtualBus && speechPart && passthroughOn };
    const outName = side === 'mine' ? otherHearsName : iHearName;
    const translateRuns = isUsed && runs('translation');
    return (
      <g className={`sound-flow__side${isUsed ? '' : ' is-unused'}`} data-side={side}>
        <Go target={sourceTarget} name={sourceName} onGo={onGo}>
          <Box x={6} y={y} w={96} label={sourceName} state={sourceState} id={side === 'mine' ? 'mic' : 'voice'} labelX={warn ? WARN.labelX : undefined} labelMax={warn ? WARN.labelMax : undefined} />
          {warn && <text className="sound-flow__warn" x={WARN.x} y={y + BOX_H / 2 + 4} fontSize={WARN.size} aria-hidden="true">⚠</text>}
        </Go>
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
          return (
            <g key={piece.stages.join('+')}>
              <Go target={TARGET_OF[piece.stages[0]]} name={label} tip={service ? `${label} · ${service}` : undefined} onGo={onGo}>
                <StageBox piece={piece} x0={x0} x1={x1} y={y} label={label} names={names} state={state} partOn={partOn}
                  switchAt={[switches.translate ? DIVIDER_X[0] : null, switches[side === 'mine' ? 'otherHears' : 'iHear'] ? DIVIDER_X[1] : null]} />
              </Go>
              {/* In the order of the tab key, a switch follows the box it follows on the line. */}
              {piece.stages.includes('transcription') && flowSwitch('translate', DIVIDER_X[0], mid, {
                inBox: piece.stages.includes('translation'), focusable: side === translateRow, tip: translateTip, hover: translateHover, onHover: setTranslateHover,
              })}
              {piece.stages.includes('translation') && flowSwitch(side === 'mine' ? 'otherHears' : 'iHear', DIVIDER_X[1], mid, { inBox: piece.stages.includes('speech') })}
            </g>
          );
        })}
        <Leg name={side === 'mine' ? 'otherHears' : 'iHear'} on={speechPart} d={`M416 ${mid}H553`} tip={tipRight(OUT_X, mid)}
          label={side === 'theirs' && conflict === 'blocked-wanted' ? notInEffect : outName} lx={488} ly={mid - 7} max={136}
          why={side === 'theirs' && conflict === 'blocked-wanted'}
          go={{ target: side === 'mine' ? 'speech-other-hears' : 'speech-i-hear', name: outName, onGo }} />
        {notes && (
          <Leg name={side === 'mine' ? 'notesMine' : 'notesTheirs'} on={notes.on && isUsed}
            d={side === 'mine' ? `M158 ${y + BOX_H}V95` : `M158 ${y}V137`} tip={side === 'mine' ? tipDown(158, 102) : tipUp(158, 130)} />
        )}
        {side === 'mine' && (
          <>
            <Go target="speech-other-hears" name={toThem} onGo={onGo}>
              <Box x={OUT_X} y={y} w={OUT_W} label={toThem} state={virtualBus && (intoMic.speech || intoMic.passthrough) ? 'on' : 'off'} id="virtual-mic" />
            </Go>
            <Leg name="meToo" on={isUsed && speechRuns && otherHears && meToo} d={`M474 ${mid}V116H640V${ROW_Y.theirs}`} tip={tipDown(640, ROW_Y.theirs)}
              label={meTooName} lx={515} ly={110} max={80}
              go={{ target: 'speech-me-too', name: meTooName, onGo }} />
            {flowSwitch('meToo', 574, 116)}
            {virtualBus && (
              <Leg name="passthrough" on={intoMic.passthrough} d={`M54 ${y}V14H637V${y - 7}`} tip={tipDown(637, y)}
                label={`${passthroughName} ${passthroughPercent}%`} lx={450} ly={27} max={230}
                go={{ target: 'speech-passthrough', name: passthroughName, onGo }} />
            )}
            {/* Its line runs along the drawing's top edge: a lock above the pill would be cut off. */}
            {virtualBus && flowSwitch('passthrough', 260, 14, { lockSide: 'right' })}
          </>
        )}
      </g>
    );
  };

  const playbackOn = (theirs && speechRuns && iHear) || (mine && speechRuns && otherHears && meToo);
  return (
    <figure className="sound-flow">
      {/* A picture while nothing in it can be chosen; a group of its parts once they take you to their settings. */}
      <svg viewBox="0 0 720 206" role={onGo ? 'group' : 'img'} aria-label={t('settingsPage.audio.flow.ariaSteps', 'Where the sound goes: what I say is translated, then made into speech that goes into the virtual microphone for the other side, and plays on my side too when I hear it; what the other side says is translated, then made into speech that plays on my playback device. With a speech switch off, the translation is made but not spoken.')}>
        {row('mine', otherHears)}
        {row('theirs', iHear)}
        <Go target="speech-playback" name={myDevice} onGo={onGo}>
          <Box x={OUT_X} y={ROW_Y.theirs} w={OUT_W} label={myDevice} state={playbackOn ? 'on' : 'off'} id="playback" />
        </Go>
        {notes && (
          <Go target="lineup-notes" name={notesName} onGo={onGo}>
            {/* Its two switches go inside, right of the name, each with its own name left of it. */}
            <Box x={NOTES.x} y={NOTES.y} w={NOTES.w} h={NOTES.h} label={notesName} state={notes.on ? 'on' : 'off'} id="notes" labelX={NOTES.labelX} labelMax={NOTES.labelMax} />
          </Go>
        )}
        {notes && (
          <>
            {flowSwitch('liveNotes', NOTES.live, NOTES.y + NOTES.h / 2, { named: SWITCH_NAME.max.liveNotes, inBox: true })}
            {flowSwitch('notesAfter', NOTES.after, NOTES.y + NOTES.h / 2, { named: SWITCH_NAME.max.notesAfter, inBox: true })}
          </>
        )}
      </svg>
      <figcaption>{t('settingsPage.audio.flow.caption', 'Where the sound goes. Lit lines are on now, dashed ones off; they follow the switches below.')}</figcaption>
    </figure>
  );
}

/**
 * A box holding one or more stages: its outline, each stage's part filled on or off by itself, a divider between parts.
 * A merged box names each part by its stage (`names`), where that stage's own box would (spec §6.6), clear of the
 * switch on the divider; its whole name ("Transcribe + translate") names only its way in and its tip. A box of one
 * stage shows `label`.
 */
function StageBox({ piece, x0, x1, y, label, names, state, partOn, switchAt }: { piece: Piece; x0: number; x1: number; y: number; label: string; names: Record<RunStage, string>; state: BoxState; partOn: (stage: RunStage) => boolean; switchAt: ReadonlyArray<number | null> }) {
  const clip = `sound-flow-clip-${useId().replace(/:/g, '')}`;
  const merged = piece.stages.length > 1;
  // A part runs from the previous divider (or the box's edge) to the next (or the box's other edge).
  const edges = [x0, ...piece.stages.slice(0, -1).map((stage) => DIVIDER_X[RUN_STAGES.indexOf(stage)]), x1];
  return (
    <g className={`sound-flow__box is-${state}${merged ? ' is-merged' : ''}`} data-flow-stages={piece.stages.join(' ')}>
      <rect x={x0} y={y} width={x1 - x0} height={BOX_H} rx={6} fill="none" stroke="currentColor" />
      {merged && (
        <>
          <clipPath id={clip}><rect x={x0} y={y} width={x1 - x0} height={BOX_H} rx={6} /></clipPath>
          {piece.stages.map((stage, i) => (
            <path key={stage} className={`sound-flow__part ${partOn(stage) ? 'is-on' : 'is-off'}`} clipPath={`url(#${clip})`}
              d={`M${edges[i]} ${y}H${edges[i + 1]}V${y + BOX_H}H${edges[i]}Z`} />
          ))}
          {/* A divider a switch sits on is drawn in two, above and below the switch, so it does not show through a dim one. */}
          {edges.slice(1, -1).map((edge) => switchAt.includes(edge) ? (
            <Fragment key={edge}>
              <line className="sound-flow__divider" x1={edge} x2={edge} y1={y} y2={y + BOX_H / 2 - 10} />
              <line className="sound-flow__divider" x1={edge} x2={edge} y1={y + BOX_H / 2 + 10} y2={y + BOX_H} />
            </Fragment>
          ) : <line key={edge} className="sound-flow__divider" x1={edge} x2={edge} y1={y} y2={y + BOX_H} />)}
          {piece.stages.map((stage) => {
            const [s0, s1] = SLOT[stage];
            return (
              <FitText key={`name-${stage}`} className={`sound-flow__part-name ${partOn(stage) ? 'is-on' : 'is-off'}`} x={(s0 + s1) / 2} y={y + BOX_H / 2 + 4} max={s1 - s0 - 8}>
                {names[stage]}
              </FitText>
            );
          })}
        </>
      )}
      {!merged && <FitText x={(x0 + x1) / 2} y={y + BOX_H / 2 + 4} max={x1 - x0 - 8}>{label}</FitText>}
    </g>
  );
}
