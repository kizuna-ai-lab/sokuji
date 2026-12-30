import { useCallback, useEffect, useState } from 'react';
import { describeCause, reportWarning } from '../../lib/diagnostics/report';
import { mossVoiceKey } from './languages';
import { STAND_IN_LANGUAGE } from './settings';
import { createMossVoices, forgetMossVoices, type LoadOptions, type MossVoice } from './voices';

const source = createMossVoices();

export interface MossVoiceList {
  voices: readonly MossVoice[];
  /** MOSS keeps no voices for the language: these are the English ones. */
  standIn: boolean;
  loading: boolean;
  /** Some voices did not come; the ones that did are listed. */
  failed: boolean;
}

/** The voices that can read `language`: its public ones, or the English ones where it has none, after the account's own. */
export function useMossVoices(key: string, language: string): MossVoiceList & { refresh(): void } {
  const [turn, setTurn] = useState(0);
  const blank = (): MossVoiceList => ({ voices: [], standIn: mossVoiceKey(language) === null, loading: key !== '', failed: false });
  const [list, setList] = useState(blank);

  useEffect(() => {
    // Kept while the same list is asked again would be another key's or language's: start empty.
    setList(blank());
    if (key === '') return;
    const gone = new AbortController();
    const { signal } = gone;
    let own: readonly MossVoice[] = [];
    let open: readonly MossVoice[] = [];
    let standIn = mossVoiceKey(language) === null;
    let failed = false;
    const show = (loading: boolean) => { if (!signal.aborted) setList({ voices: [...own, ...open], standIn, loading, failed }); };
    const load = async (what: string, run: () => Promise<unknown>) => {
      try {
        await run();
      } catch (error) {
        if (signal.aborted) return;
        failed = true;
        reportWarning('MOSS', `Could not load ${what}: ${describeCause(error)}`, { cause: error });
      }
    };
    const page: LoadOptions = { signal, onPage: (voices) => { open = voices; show(true); } };
    void Promise.all([
      load("the account's own voices", async () => { own = await source.ownVoices(key, { signal, onPage: (voices) => { own = voices; show(true); } }); show(true); }),
      load(`the voices for ${language}`, async () => {
        open = await source.publicVoices(key, language, page);
        if (open.length > 0) return;
        standIn = true;
        open = await source.publicVoices(key, STAND_IN_LANGUAGE, page);
      }),
    ]).then(() => show(false));
    return () => gone.abort();
    // `blank` is what `key` and `language` make it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, language, turn]);

  const refresh = useCallback(() => {
    forgetMossVoices(key);
    setTurn((n) => n + 1);
  }, [key]);
  return { ...list, refresh };
}
