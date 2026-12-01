// src/lib/prompts/access.ts
//
// Who can use what the prompts recommend: the can-use rules. A prompt or button is shown only to a user it works for.
import { isKizunaAIEnabled } from '../../utils/environment';
import { fileRecognitionFromStores } from '../history/file/service';
import { historyPort, type HistoryPort } from '../history/port';
import { notesAccess } from '../notes/appNotes';
import { describeCause, reportWarning } from '../diagnostics/report';
import { getProvider } from '../../providers/registry';

export type LiveNotesAccess = 'ready' | 'sign-in' | 'none';

/** Live notes: ready with a usable notes service; sign-in only for Kizuna AI's notes signed out, in a Kizuna AI build. */
export async function liveNotesAccess(): Promise<LiveNotesAccess> {
  const access = await notesAccess();
  if (access.ready) return 'ready';
  return access.missing === 'sign-in' && isKizunaAIEnabled() ? 'sign-in' : 'none';
}

export type ImportAccess =
  | { ready: true }
  | { ready: false; missing: 'no-file-service' | 'no-key' | 'sign-in' | 'unchecked' };

/** Importing a recording: what the line-up's recognition service has, or what it lacks. */
export async function importAccess(): Promise<ImportAccess> {
  try {
    const service = await fileRecognitionFromStores();
    return 'missing' in service ? { ready: false, missing: service.missing } : { ready: true };
  } catch (error) {
    reportWarning('Prompts', `Could not check the recognition service, so importing is not offered: ${describeCause(error)}`, { cause: error, dedupeKey: 'prompts:import-access' });
    return { ready: false, missing: 'unchecked' };
  }
}

/** Whether one of the newest 200 records was imported; false when the lookup fails. */
export async function hasImportedRecord(port: Pick<HistoryPort, 'listRecords'> = historyPort()): Promise<boolean> {
  try {
    return (await port.listRecords({ limit: 200 })).some((row) => row.mode === 'import');
  } catch (error) {
    reportWarning('Prompts', `Could not look for an imported record, so the import prompt is treated as not yet used: ${describeCause(error)}`, { cause: error, dedupeKey: 'prompts:imported-record' });
    return false;
  }
}

/** The mobile beta is Kizuna AI's hosted service only: offered on its transcription, in a Kizuna AI build. */
export function betaOffered(transcription: string | null): boolean {
  return isKizunaAIEnabled() && transcription !== null && getProvider(transcription)?.kind === 'managed';
}
