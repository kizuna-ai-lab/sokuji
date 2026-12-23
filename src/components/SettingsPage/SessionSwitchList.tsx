// src/components/SettingsPage/SessionSwitchList.tsx
//
// The switch list (spec §6.7, owner 2026-12-08): where the sound drawing does not fit (its place under 640 px wide,
// the extension, face to face) the same switches stand here in three groups: each side's, its Translate switch first
// (spec 2026-12-12 per-side Translate §6.2), then the notes. Each shows what its row and the drawing
// show: a dim switch reads off and takes no input, a locked one says why; the reason is the title and is also written
// under the switch, as a narrow window has no hover. Switches a row does not offer are absent from `switches`, and a
// group with none is not drawn.
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import ToggleSwitch from '../Settings/shared/ToggleSwitch';
import { useFaceToFace } from '../MainPanel/useFaceToFace';
import type { SessionSwitch, SwitchId } from './sessionSwitches';
import { usePlaysOn, useSwitchNames } from './switchNames';

export function SessionSwitchList({ switches, faceToFace }: { switches: Partial<Record<SwitchId, SessionSwitch>>; faceToFace: boolean }) {
  const { t } = useTranslation();
  const f2f = useFaceToFace();
  const base = useSwitchNames();
  const { playsOn } = usePlaysOn(faceToFace);
  const names: Record<SwitchId, string> = {
    ...base,
    otherHears: playsOn(f2f.other, base.otherHears),
    iHear: playsOn(f2f.me, base.iHear),
  };
  // A line under a switch that its name does not say.
  const translateHint = t('settingsPage.audio.flow.translateHint', 'Off = transcribe only');
  const hints: Partial<Record<SwitchId, string>> = { translateSpeaker: translateHint, translateParticipant: translateHint };
  const groups: Array<{ name: string; ids: SwitchId[] }> = [
    { name: t('settingsPage.audio.flow.groupMine', 'What I say'), ids: ['translateSpeaker', 'otherHears', 'reviewSpeech', 'meToo', 'passthrough'] },
    { name: t('settingsPage.audio.flow.groupTheirs', 'What the other side says'), ids: ['translateParticipant', 'iHear'] },
    { name: t('settingsPage.audio.flow.groupNotes', 'Notes'), ids: ['liveNotes', 'notesAfter'] },
  ];
  return (
    <div className="session-switch-list">
      {groups.map((group) => {
        const present = group.ids.filter((id) => switches[id]);
        if (present.length === 0) return null;
        return (
          <section key={group.name} className="session-switch-list__group" role="group" aria-label={group.name}>
            <h4 className="session-switch-list__title">{group.name}</h4>
            {present.map((id) => <ListSwitch key={id} sw={switches[id]!} name={names[id]} hint={hints[id]} />)}
          </section>
        );
      })}
    </div>
  );
}

function ListSwitch({ sw, name, hint }: { sw: SessionSwitch; name: string; hint?: string }) {
  const reasonId = useId();
  return (
    <div className="session-switch-list__item">
      <ToggleSwitch
        label={name}
        // What its row shows: a dim switch is off whatever the kept choice is, and nothing flips it.
        checked={sw.on && !sw.dim}
        disabled={sw.disabled || sw.dim}
        onChange={sw.flip}
        title={sw.reason ?? undefined}
        ariaDescribedBy={sw.reason ? reasonId : undefined}
      />
      {hint && <span className="session-switch-list__hint">{hint}</span>}
      {sw.reason && <p className="session-switch-list__reason" id={reasonId}>{sw.reason}</p>}
    </div>
  );
}
