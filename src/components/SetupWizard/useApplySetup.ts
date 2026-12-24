// Binds applySetupDraft to the live stores. Mocked out in SetupWizard's render
// tests so the component can be exercised without the stores' import graph.
//
// applyProvider writes through the provider store, the one writer of the
// session's provider settings, and resolves once those writes have landed;
// readiness re-checks on the store's own reset. It does not say which
// provider runs: applyLineUp does, through the line-up store.
import { useCallback } from 'react';
import { saveKey } from '../../app/apiKeys';
import { useSettingsStore } from '../../stores/settingsStore';
import { useRoutingStore } from '../../stores/routingStore';
import useAudioStore from '../../stores/audioStore';   // default export only — there is no named useAudioStore
import { useSetupStore, SetupPersistError } from '../../stores/setupStore';
import { PAIR_FIELDS, useProviderStore } from '../../stores/providerStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { wizardProvider } from './providerPaths';
import { applySetupDraft } from './applySetup';
import type { SetupDraft } from './setupDraft';

export function useApplySetup(): (draft: SetupDraft) => Promise<void> {
  return useCallback(async (draft: SetupDraft) => {
    const s = useSettingsStore.getState();
    await applySetupDraft(draft, {
      setMode: useAudioStore.getState().setMode,
      setOtherSide: useAudioStore.getState().setOtherSide,
      setBothPopoverSeen: useAudioStore.getState().setBothPopoverSeen,
      setTextOnly: s.setTextOnly,
      setParticipantSpeech: useRoutingStore.getState().setParticipantSpeech,
      applyProvider: async (provider, pair, credentials, settings) => {
        // Only a provider that runs a session by itself: the retired OpenAI Compatible's id is now a text model's.
        const p = wizardProvider(provider);
        if (!p) throw new Error(`This build does not offer "${provider}".`);
        const store = useProviderStore.getState();
        await store.load(p);
        // The key as the credential step showed it: what was typed over what is saved, with the choice that shows its
        // fields (F4), the one setting of the provider's the wizard writes (Stage 2 Volcengine AST2, ruling 1).
        const choice = p.credentials.choice?.setting;
        const picked = choice !== undefined && settings[choice] !== undefined ? { [choice]: settings[choice] } : {};
        const entry = useProviderStore.getState().entries[p.id]!;
        const fields = p.credentials.fields({ ...(entry.settings as Record<string, unknown>), ...picked } as never);
        const values = Object.fromEntries(fields.map((f) => [f.key, credentials[f.key] ?? entry.credentials[f.key] ?? '']));
        const changes = fields.some((f) => credentials[f.key]) || Object.entries(picked).some(([k, v]) => v !== (entry.settings as Record<string, unknown>)[k]);
        if (changes && Object.values(values).some((v) => v.trim() !== '') && await saveKey(p, { values, with: picked }) !== 'done') throw new SetupPersistError();
        store.setPair(p, pair);
        // What runs is the line-up's to say: `applyLineUp` stores it next, and the provider's id beside it.
        // The record comes last and says setup is done: never over what this
        // Finish wrote before it is on disk (the extension's storage is
        // asynchronous, and a closed side panel would keep the record alone).
        // A value of the provider's this Finish did not write — a prompt
        // refused for its size, say — is not its to fail on.
        if (!await store.flush(p, PAIR_FIELDS)) throw new SetupPersistError();
      },
      // The line-up of the chosen path, stored before the record, and with it the id of the provider that
      // transcribes (for an older version of the app): from here on the chosen provider runs. One that did not land
      // fails Finish as a provider write does.
      applyLineUp: async (lineUp) => {
        if (!await useLineUpStore.getState().replace(lineUp)) throw new SetupPersistError();
      },
      completeSetup: useSetupStore.getState().completeSetup,
    });
  }, []);
}
