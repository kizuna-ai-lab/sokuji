import { describe, expect, it } from 'vitest';

type Labels = Record<string, string>;
const locales = import.meta.glob<{ default: { voiceLibrary: { filter: Record<string, Labels | string> } } }>('./*/translation.json', { eager: true });

/** As a reader tells labels apart: not by case, by a joiner, or by Arabic and Hebrew vowel marks. */
const seen = (label: string) => label.normalize('NFC').toLowerCase().replace(/[\u200c\u200d\s\u064b-\u0652\u0591-\u05c7]/g, '');

// Two tags with one label are two options that look the same and list different voices.
describe('the voice filters', () => {
  it.each(Object.entries(locales))('%s names every option of a filter differently', (_file, { default: { voiceLibrary } }) => {
    const same: string[] = [];
    for (const [filter, labels] of Object.entries(voiceLibrary.filter)) {
      if (typeof labels === 'string') continue;
      const by = new Map<string, string>();
      for (const [tag, label] of Object.entries(labels)) {
        const other = by.get(seen(label));
        if (other !== undefined) same.push(`${filter}: ${other} / ${tag} = ${label}`);
        by.set(seen(label), tag);
      }
    }
    expect(same).toEqual([]);
  });
});
