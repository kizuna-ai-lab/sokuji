import { readingTargets } from '../lib/reading/languages';
import { setJapaneseWanted } from '../lib/reading/ja/runtime';
import { deleteLinderaDictionary } from '../lib/reading/ja/readingModel';
import { currentReadingTarget } from '../lib/reading/useReadingTargets';
import { useConversationDisplayStore } from '../stores/conversationDisplayStore';
import { subscribePlan } from '../lib/plan/fromStores';
import { useSubtitleStore } from '../stores/subtitleStore';

/**
 * Keeps the Japanese runtime (model and worker) running exactly while a
 * surface's readings switch is on and the target includes Japanese (spec §3).
 * Started once by Home; the extension overlay never starts it. Also deletes the
 * IPADIC dictionary releases up to 0.56.x downloaded, which nothing reads now.
 */
export function bindReadings(): () => void {
  deleteLinderaDictionary().catch(() => {});
  const sync = () => {
    const on = useConversationDisplayStore.getState().showReadings || useSubtitleStore.getState().showReadings;
    setJapaneseWanted(on && readingTargets(currentReadingTarget()).has('ja'));
  };
  sync();
  const unsubscribes = [
    useConversationDisplayStore.subscribe(sync),
    useSubtitleStore.subscribe(sync),
    subscribePlan(sync),
  ];
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
    setJapaneseWanted(false);
  };
}
