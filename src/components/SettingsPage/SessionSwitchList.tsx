// src/components/SettingsPage/SessionSwitchList.tsx
//
// The switch list (spec §6.7, owner 2026-12-08): where the sound drawing does not fit (its place under 640 px wide,
// the extension, face to face) the same switches stand here in four groups. Each shows what its row and the drawing
// show: a dim switch reads off and takes no input, a locked one says why; the reason is the title and is also written
// under the switch, as a narrow window has no hover. Switches a row does not offer are absent from `switches`, and a
// group with none is not drawn.
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { AUTO } from '../../lib/provider/languages';
import { useLanguageLabel } from '../../lib/language';
import ToggleSwitch from '../Settings/shared/ToggleSwitch';
import { useFaceToFace } from '../MainPanel/useFaceToFace';
import type { SessionSwitch, SwitchId } from './sessionSwitches';

export function SessionSwitchList({ switches, faceToFace }: { switches: Partial<Record<SwitchId, SessionSwitch>>; faceToFace: boolean }) {
  const { t } = useTranslation();
  const f2f = useFaceToFace();
  const languageName = useLanguageLabel();
  // Face to face, a row picks where one language's translation plays, so it is named by that language (as the Audio rows are).
  const playsOn = (code: string | null, fallback: string) => (faceToFace && code !== null && code !== AUTO
    ? t('audioPanel.playsOn', '{{language}} translation plays on', { language: languageName(code) })
    : fallback);
  const names: Record<SwitchId, string> = {
    translate: t('settingsPage.audio.flow.translate', 'Translate'),
    otherHears: playsOn(f2f.other, t('settingsPage.audio.flow.switchOtherHears', 'The other side hears')),
    iHear: playsOn(f2f.me, t('settingsPage.audio.flow.switchIHear', 'I hear')),
    meToo: t('audioPanel.meToo', 'I hear it too'),
    passthrough: t('audioPanel.realVoicePassthrough', 'Passthrough'),
    liveNotes: t('settingsPage.audio.flow.switchLive', 'Live'),
    notesAfter: t('settingsPage.audio.flow.switchAfter', 'After'),
  };
  const groups: Array<{ name: string; ids: SwitchId[]; hint?: string }> = [
    { name: t('settingsPage.audio.flow.groupBoth', 'Both sides'), ids: ['translate'], hint: t('settingsPage.audio.flow.translateHint', 'Off = transcribe only') },
    { name: t('settingsPage.audio.flow.groupMine', 'What I say'), ids: ['otherHears', 'meToo', 'passthrough'] },
    { name: t('settingsPage.audio.flow.groupTheirs', 'What the other side says'), ids: ['iHear'] },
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
            {present.map((id) => <ListSwitch key={id} sw={switches[id]!} name={names[id]} hint={group.ids.length === 1 ? group.hint : undefined} />)}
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
