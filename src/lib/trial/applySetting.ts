/** Writes a setting a hint named through the store that owns it, as its own control in Settings does, and takes it back. */
import { presentHosts } from '../plan/present';
import { useProviderStore } from '../../stores/providerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useTurnDetectionStore } from '../../stores/turnDetectionStore';
import { valueIn, type TunableSetting } from './sharedSettings';

type Value = TunableSetting['value'];

/** The stored values this setting is one of; undefined while its provider is not loaded. */
function storeOf({ owner }: TunableSetting): unknown {
  switch (owner.kind) {
    case 'provider': return useProviderStore.getState().entries[owner.id]?.settings;
    case 'turn-detection': return useTurnDetectionStore.getState().settings;
    case 'playback': case 'polish': return useSettingsStore.getState();
  }
}

function write(s: TunableSetting, to: Value): void {
  const { owner, key, member } = s;
  switch (owner.kind) {
    case 'provider': {
      const provider = presentHosts().find((p) => p.id === owner.id);
      const held = (storeOf(s) as Record<string, object>)[key];
      if (provider) useProviderStore.getState().updateSettings(provider, { [key]: member === undefined ? to : { ...held, [member]: to } });
      return;
    }
    case 'turn-detection':
      useTurnDetectionStore.getState().update({ [key]: to });
      return;
    case 'playback':
      void (key === 'autoMaxSpeed' ? useSettingsStore.getState().setAutoMaxSpeed(Number(to)) : useSettingsStore.getState().setFixedSpeed(Number(to)));
      return;
    case 'polish':
      void useSettingsStore.getState().setOptimizeSpeechProvider(String(to));
  }
}

/** `stands`: the setting is still what was written, and that was a change. */
export function applySetting(s: TunableSetting, to: Value): { undo(): void; stands(): boolean } {
  const before = valueIn(storeOf(s), s);
  if (before === undefined) return { undo: () => {}, stands: () => false };
  write(s, to);
  // A store may hold the value to its own range.
  const written = valueIn(storeOf(s), s);
  let done = false;
  return {
    stands: () => !done && written !== before && valueIn(storeOf(s), s) === written,
    undo: () => {
      // A value changed since is the user's.
      if (!done && valueIn(storeOf(s), s) === written) write(s, before);
      done = true;
    },
  };
}
