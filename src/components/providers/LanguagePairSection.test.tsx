import type React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { AUTO } from '../../lib/provider/languages';
import { languageLabel } from '../../lib/language/label';
import type { LanguageContext } from '../../lib/provider/types';
import { fakeProvider, FAKE_WHOLE } from '../../providers/fake/provider';
import { wholeUnitOf } from '../../lib/plan/wholeUnit';
import { FAKE_DEFAULTS } from '../../providers/fake/settings';
import { PIN_SEPARATOR } from '../../lib/language/order';
import { LanguagePairSection } from './LanguagePairSection';
import { aroundVerb, VERB_MARK } from './receiveWords';

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  // The key itself; with a `verb` it says where the verb goes, after the key (as a sentence template would).
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, a?: unknown, b?: unknown) => {
        const options = (typeof a === 'object' ? a : b) as { verb?: string } | undefined;
        return options?.verb ? `${key} ${options.verb}` : key;
      },
    }),
  };
});

const draw = (
  pair: { source: string; target: string },
  onChange = vi.fn(),
  extra: {
    sentence?: React.ComponentProps<typeof LanguagePairSection>['sentence'];
    provider?: typeof fakeProvider;
    receive?: React.ComponentProps<typeof LanguagePairSection>['receive'];
    disabled?: boolean;
    speech?: React.ComponentProps<typeof LanguagePairSection>['speech'];
    spoken?: React.ComponentProps<typeof LanguagePairSection>['spoken'];
  } = {},
) => {
  render(
    <LanguagePairSection
      provider={extra.provider ?? fakeProvider}
      settings={FAKE_DEFAULTS}
      pair={pair}
      onChange={onChange}
      sentence={extra.sentence}
      receive={extra.receive}
      disabled={extra.disabled}
      speech={extra.speech}
      spoken={extra.spoken}
    />,
  );
  return onChange;
};
/** The hear-or-read choices on the page: the selects offering 'hear' and 'read'. */
const receiveSelects = () => (screen.getAllByRole('combobox') as HTMLSelectElement[]).filter((s) => values(s).includes('hear'));
const choice = (hears: boolean, blocked: string | null = null) => ({ hears, onChange: vi.fn(), blocked });
const values = (select: HTMLElement) => [...(select as HTMLSelectElement).options].map((o) => o.value);
const disabledValues = (select: HTMLSelectElement) => [...select.options].filter((o) => o.disabled).map((o) => o.value);
// The codes on offer, whatever the display order, pinned copies or separator.
const codesOf = (select: HTMLElement) => [...new Set(values(select).filter((v) => v !== PIN_SEPARATOR))].sort();

describe('LanguagePairSection', () => {
  it('names each option from the code, not from the option (unified language codes)', () => {
    // The file's react-i18next mock carries no i18n object: names come out in English.
    const provider = {
      ...fakeProvider,
      languages: {
        ...fakeProvider.languages,
        sources: () => [{ value: 'zh-Hant' }, { value: 'zh-TW' }],
        targets: () => [{ value: 'zh-TW' }],
      },
    } as unknown as typeof fakeProvider;
    draw({ source: 'zh-Hant', target: 'zh-TW' }, vi.fn(), { provider });
    const texts = [...document.querySelectorAll('option')].map((o) => o.textContent);
    expect([...new Set(texts.filter((x) => x !== '──────────'))].sort()).toEqual([languageLabel('zh-Hant', 'en'), languageLabel('zh-TW', 'en')].sort());
    expect(languageLabel('zh-Hant', 'en')).not.toBe(languageLabel('zh-TW', 'en'));
  });

  it("offers exactly the provider's codes: its sources, and the targets of the chosen source", () => {
    draw({ source: 'en', target: 'ja' });
    expect(codesOf(screen.getByLabelText('settings.sourceLanguage'))).toEqual([AUTO, 'en', 'ja', 'zh'].sort());
    expect(codesOf(screen.getByLabelText('settings.targetLanguage'))).toEqual(['ja', 'zh']);
  });

  it('pins the current pair above a disabled separator, then lists auto first in the rest', () => {
    draw({ source: 'ja', target: 'en' });
    const select = screen.getByLabelText('settings.sourceLanguage') as HTMLSelectElement;
    expect(values(select).slice(0, 4)).toEqual(['ja', 'en', PIN_SEPARATOR, AUTO]);
    const separator = select.options[2];
    expect(separator.disabled).toBe(true);
    expect(separator.value).toBe(PIN_SEPARATOR);
  });

  it('names the AUTO source with the shared auto-detect label', () => {
    draw({ source: AUTO, target: 'en' });
    expect((screen.getByRole('option', { name: 'common.autoDetect' }) as HTMLOptionElement).value).toBe(AUTO);
  });

  it('moves the target when the new source does not offer it', () => {
    const onChange = draw({ source: 'en', target: 'ja' });
    fireEvent.change(screen.getByLabelText('settings.sourceLanguage'), { target: { value: 'ja' } });
    expect(onChange).toHaveBeenCalledWith({ source: 'ja', target: 'en' });
  });

  it('keeps the target when the new source offers it', () => {
    const onChange = draw({ source: 'en', target: 'ja' });
    fireEvent.change(screen.getByLabelText('settings.sourceLanguage'), { target: { value: 'zh' } });
    expect(onChange).toHaveBeenCalledWith({ source: 'zh', target: 'ja' });
  });

  it('changes the target', () => {
    const onChange = draw({ source: 'en', target: 'ja' });
    fireEvent.change(screen.getByLabelText('settings.targetLanguage'), { target: { value: 'zh' } });
    expect(onChange).toHaveBeenCalledWith({ source: 'en', target: 'zh' });
  });

  it('swaps a pair the provider supports in reverse', () => {
    const onChange = draw({ source: 'en', target: 'ja' });
    fireEvent.click(screen.getByTitle('simpleConfig.swapLanguages'));
    expect(onChange).toHaveBeenCalledWith({ source: 'ja', target: 'en' });
  });

  it('cannot swap an AUTO source', () => {
    draw({ source: AUTO, target: 'en' });
    expect(screen.getByTitle('simpleConfig.swapLanguages')).toBeDisabled();
  });

  it('the heading holds a help tooltip trigger (parity with LanguageSection.tsx)', () => {
    const { container } = render(
      <LanguagePairSection provider={fakeProvider} settings={FAKE_DEFAULTS} pair={{ source: 'en', target: 'ja' }} onChange={vi.fn()} />,
    );
    expect(container.querySelector('h3 .tooltip-trigger')).toBeTruthy();
  });

  it('leaves its heading out where the page names the languages already (the settings page, mock v18)', () => {
    const { container } = render(
      <LanguagePairSection provider={fakeProvider} settings={FAKE_DEFAULTS} pair={{ source: 'en', target: 'ja' }} onChange={vi.fn()} heading={false} />,
    );
    expect(container.querySelector('h3')).toBeNull();
    expect(container.querySelector('.language-pair-row')).not.toBeNull();
  });

  describe('with a sentence', () => {
    it("'both': I speak / they hear, and the mirror line shows", () => {
      draw({ source: 'ja', target: 'en' }, undefined, { sentence: { mode: 'both', textOnly: false } });
      expect(screen.getByText('settings.langSentence.iSpeak')).toBeTruthy();
      expect(screen.getByText('settings.langSentence.theyHear')).toBeTruthy();
      expect(screen.getByTestId('language-mirror-line')).toBeTruthy();
    });

    it("'participant': I read / they speak, and no mirror line", () => {
      draw({ source: 'ja', target: 'en' }, undefined, { sentence: { mode: 'participant', textOnly: false } });
      expect(screen.getByText('settings.langSentence.iRead')).toBeTruthy();
      expect(screen.getByText('settings.langSentence.theySpeak')).toBeTruthy();
      expect(screen.queryByTestId('language-mirror-line')).toBeNull();
    });

    it("'participant' with the other side's translation read to me: I hear / they speak", () => {
      draw({ source: 'ja', target: 'en' }, undefined, { sentence: { mode: 'participant', textOnly: false, participantSpeaks: true } });
      expect(screen.getByText('settings.langSentence.iHear')).toBeTruthy();
      expect(screen.getByText('settings.langSentence.theySpeak')).toBeTruthy();
    });

    it("'both': the mirror line reads I hear while the other side's translation is read to me, else I read", () => {
      draw({ source: 'ja', target: 'en' }, undefined, { sentence: { mode: 'both', textOnly: false, participantSpeaks: true } });
      expect(screen.getByTestId('language-mirror-line').textContent).toBe('settings.langSentence.mirrorHear');
      cleanup();
      draw({ source: 'ja', target: 'en' }, undefined, { sentence: { mode: 'both', textOnly: false, participantSpeaks: false } });
      expect(screen.getByTestId('language-mirror-line').textContent).toBe('settings.langSentence.mirror');
    });

    it("textOnly on an 'optional' provider: they read", () => {
      draw({ source: 'ja', target: 'en' }, undefined, { sentence: { mode: 'speaker', textOnly: true } });
      expect(screen.getByText('settings.langSentence.iSpeak')).toBeTruthy();
      expect(screen.getByText('settings.langSentence.theyRead')).toBeTruthy();
    });
  });
});

// Owner, 2026-11-18 (design 1): on the line-up page the sentence's "hear / read" words are the switches themselves.
describe('LanguagePairSection — hearing or reading, chosen in the sentence', () => {
  it("'speaker': the other side's word is a choice of hearing or reading, and choosing reading turns hearing off", () => {
    const theirs = choice(true);
    draw({ source: 'ja', target: 'en' }, undefined, { sentence: { mode: 'speaker', textOnly: false }, receive: { theirs } });
    const [select] = receiveSelects();
    expect(select.value).toBe('hear');
    // Only the verb is the choice (owner, 2026-11-19): the subject stays plain text before it, as the sentence puts it.
    expect([...select.options].map((o) => o.textContent)).toEqual(['settings.langSentence.theyHearVerb', 'settings.langSentence.theyReadVerb']);
    const word = select.closest('.language-receive-label')!;
    expect(word.firstChild?.textContent).toBe('settings.langSentence.theyReceiveHear ');
    expect(select.getAttribute('aria-label')).toBe('settings.langSentence.theyHear / settings.langSentence.theyRead');
    fireEvent.change(select, { target: { value: 'read' } });
    expect(theirs.onChange).toHaveBeenCalledWith(false);
  });

  // Review (PR #797): the sentence is the chosen verb's, as the subject can change with the verb (French: j'[entends],
  // je [lis]).
  it("sets the word in the sentence of the verb chosen", () => {
    draw({ source: 'ja', target: 'en' }, undefined, { sentence: { mode: 'speaker', textOnly: false }, receive: { theirs: choice(false) } });
    expect(receiveSelects()[0].closest('.language-receive-label')!.firstChild?.textContent).toBe('settings.langSentence.theyReceiveRead ');
  });

  it("'participant': my word is the choice, and choosing hearing turns it on", () => {
    const mine = choice(false);
    draw({ source: 'ja', target: 'en' }, undefined, { sentence: { mode: 'participant', textOnly: false }, receive: { mine } });
    const [select] = receiveSelects();
    expect([...select.options].map((o) => o.textContent)).toEqual(['settings.langSentence.iHearVerb', 'settings.langSentence.iReadVerb']);
    expect(select.closest('.language-receive-label')!.firstChild?.textContent).toBe('settings.langSentence.iReceiveRead ');
    expect(select.value).toBe('read');
    fireEvent.change(select, { target: { value: 'hear' } });
    expect(mine.onChange).toHaveBeenCalledWith(true);
  });

  it("'both': the other side's leg is a row like mine — they speak, I hear or read — over the same pair", () => {
    const onChange = draw({ source: 'ja', target: 'en' }, undefined, { sentence: { mode: 'both', textOnly: false }, receive: { theirs: choice(true), mine: choice(false) } });
    expect(receiveSelects()).toHaveLength(2);
    const row = screen.getByTestId('language-their-row');
    expect(row.textContent).toContain('settings.langSentence.theySpeak');
    const [theirLanguage, myLanguage] = [...row.querySelectorAll('select.language-select')] as HTMLSelectElement[];
    // The other side speaks the pair's target, and I get its source: one pair, so a change here is the first row's too.
    expect([theirLanguage.value, myLanguage.value]).toEqual(['en', 'ja']);
    fireEvent.change(theirLanguage, { target: { value: 'zh' } });
    expect(onChange).toHaveBeenLastCalledWith({ source: 'ja', target: 'zh' });
    expect(row.querySelector('select.language-receive')).not.toBeNull();
    expect(screen.queryByTestId('language-mirror-line')).toBeNull();
  });

  it("'both' with an automatic source: the other side's row keeps its choice, and never offers automatic as the language I get", () => {
    const onChange = draw({ source: AUTO, target: 'en' }, undefined, { sentence: { mode: 'both', textOnly: false }, receive: { theirs: choice(true), mine: choice(false) } });
    const row = screen.getByTestId('language-their-row');
    expect(row.querySelector('select.language-receive')).not.toBeNull();
    const myLanguage = row.querySelectorAll('select.language-select')[1] as HTMLSelectElement;
    const auto = [...myLanguage.options].filter((o) => o.value === AUTO);
    // Shown as it stands, but not a choice.
    expect(auto).toHaveLength(1);
    expect(auto[0].disabled).toBe(true);
    // Review (PR #784): nor is their language, with no language I get to run their leg: it shows, unchosen.
    const theirLanguage = row.querySelectorAll('select.language-select')[0] as HTMLSelectElement;
    expect([...theirLanguage.options].map((o) => [o.value, o.disabled])).toEqual([['en', true]]);
    fireEvent.change(myLanguage, { target: { value: 'ja' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'ja' }));
  });

  it("'both': the other side's row shows their leg as the provider reverses it, and maps a change back to the pair", () => {
    // A provider whose reverse is its own codes, not a swap (as Palabra's): their leg of zh → en-GB is en → zh-Hans.
    const provider = {
      ...fakeProvider,
      languages: {
        ...fakeProvider.languages,
        sources: () => [{ value: 'en' }, { value: 'zh' }],
        targets: () => [{ value: 'en-US' }, { value: 'en-GB' }, { value: 'zh-Hans' }],
        reverse: ({ source, target }: { source: string; target: string }) => ({ source: target.split('-')[0], target: source === 'zh' ? 'zh-Hans' : 'en-US' }),
      },
    } as unknown as typeof fakeProvider;
    const onChange = draw({ source: 'zh', target: 'en-GB' }, undefined, { provider, sentence: { mode: 'both', textOnly: false }, receive: { theirs: choice(true), mine: choice(false) } });
    const row = screen.getByTestId('language-their-row');
    const [theirLanguage, myLanguage] = [...row.querySelectorAll('select.language-select')] as HTMLSelectElement[];
    expect([theirLanguage.value, myLanguage.value]).toEqual(['en', 'zh-Hans']);
    // Their leg's own codes, once each: two English targets are one language they speak.
    expect(codesOf(theirLanguage)).toEqual(['en', 'zh']);
    expect(codesOf(myLanguage)).toEqual(['en-US', 'zh-Hans']);
    fireEvent.change(theirLanguage, { target: { value: 'zh' } });
    expect(onChange).toHaveBeenLastCalledWith({ source: 'zh', target: 'zh-Hans' });
    fireEvent.change(myLanguage, { target: { value: 'en-US' } });
    expect(onChange).toHaveBeenLastCalledWith({ source: 'en', target: 'en-GB' });
  });

  // Review (PR #784): a choice there whose leg would not run (the provider's reverse is null for it) is not offered; it
  // would write a pair Start then refuses.
  it("'both': the other side's row offers only languages their leg runs in, and shows one it does not, unchosen", () => {
    // Basque has no reverse (as Palabra's `eu`): eu → es cannot run the other way.
    const provider = {
      ...fakeProvider,
      languages: {
        ...fakeProvider.languages,
        sources: () => [{ value: 'en' }, { value: 'eu' }, { value: 'es' }],
        targets: () => [{ value: 'es' }, { value: 'en' }],
        reverse: ({ source, target }: { source: string; target: string }) => (source === 'eu' ? null : { source: target, target: source }),
      },
    } as unknown as typeof fakeProvider;
    const receive = { theirs: choice(true), mine: choice(false) };
    draw({ source: 'en', target: 'es' }, undefined, { provider, sentence: { mode: 'both', textOnly: false }, receive });
    let myLanguage = screen.getByTestId('language-their-row').querySelectorAll('select.language-select')[1] as HTMLSelectElement;
    expect(codesOf(myLanguage)).toEqual(['en', 'es']);
    cleanup();
    // A pair already set that way (from the first row): its language shows, but is not a choice.
    draw({ source: 'eu', target: 'es' }, undefined, { provider, sentence: { mode: 'both', textOnly: false }, receive });
    myLanguage = screen.getByTestId('language-their-row').querySelectorAll('select.language-select')[1] as HTMLSelectElement;
    expect(myLanguage.value).toBe('eu');
    expect([...myLanguage.options].filter((o) => o.value === 'eu').map((o) => o.disabled)).toEqual([true]);
  });

  // Review (PR #784): their row checks a choice as Start's gate does, under their own leg's context: here my leg speaks
  // and theirs reads, and only a run that speaks narrows the offer.
  it("'both': checks the other side's choices under their own leg's context, not the whole run's", () => {
    const provider = {
      ...fakeProvider,
      languages: {
        ...fakeProvider.languages,
        sources: () => [{ value: 'en' }, { value: 'zh' }, { value: 'ru' }],
        targets: (source: string, _s: unknown, ctx?: LanguageContext) => (ctx?.speech ? ['en', 'zh'] : ['en', 'zh', 'ru']).filter((t) => t !== source).map((value) => ({ value })),
        reverse: undefined,
      },
    } as unknown as typeof fakeProvider;
    render(
      <LanguagePairSection
        provider={provider} settings={FAKE_DEFAULTS} pair={{ source: 'en', target: 'zh' }} onChange={vi.fn()}
        sentence={{ mode: 'both', textOnly: false }} receive={{ theirs: choice(true), mine: choice(false) }}
        context={{ speech: true }} reverseContext={{ speech: false }}
      />,
    );
    const myLanguage = screen.getByTestId('language-their-row').querySelectorAll('select.language-select')[1] as HTMLSelectElement;
    // ru → zh runs, and so does its reverse zh → ru for a leg that reads.
    expect(codesOf(myLanguage)).toEqual(['en', 'ru', 'zh']);
  });

  // Review (PR #784): a language I get is checked as the pair it would make, after the target is moved to fit it.
  it("'both': checks each language I get as the pair choosing it makes", () => {
    const targets: Record<string, string[]> = { en: ['ja'], ja: ['en', 'zh'], zh: ['en'] };
    const provider = {
      ...fakeProvider,
      languages: {
        ...fakeProvider.languages,
        sources: () => [{ value: 'en' }, { value: 'ja' }, { value: 'zh' }],
        targets: (source: string) => (targets[source] ?? []).map((value) => ({ value })),
        reverse: undefined,
      },
    } as unknown as typeof fakeProvider;
    const onChange = draw({ source: 'en', target: 'ja' }, undefined, { provider, sentence: { mode: 'both', textOnly: false }, receive: { theirs: choice(true), mine: choice(false) } });
    const myLanguage = screen.getByTestId('language-their-row').querySelectorAll('select.language-select')[1] as HTMLSelectElement;
    // Chinese would make zh → en, whose reverse en → zh this provider does not run.
    expect(codesOf(myLanguage)).toEqual(['en', 'ja']);
    fireEvent.change(myLanguage, { target: { value: 'ja' } });
    expect(onChange).toHaveBeenLastCalledWith({ source: 'ja', target: 'en' });
  });

  // CI, PR #784: the other side's row asks the provider's language rules for every choice, and a provider's rules can be
  // costly (the local engine's go through its model manifest); they are asked once each, and not at all without the row.
  it("asks each language rule once while drawing the other side's row, and not at all for it elsewhere", () => {
    const codes = Array.from({ length: 30 }, (_, i) => `l${i}`);
    const sources = vi.fn(() => codes.map((value) => ({ value })));
    const targets = vi.fn((source: string) => codes.filter((c) => c !== source).map((value) => ({ value })));
    const provider = { ...fakeProvider, languages: { ...fakeProvider.languages, sources, targets, reverse: undefined } } as unknown as typeof fakeProvider;
    draw({ source: 'l0', target: 'l1' }, undefined, { provider, sentence: { mode: 'both', textOnly: false } });
    const without = { sources: sources.mock.calls.length, targets: targets.mock.calls.length };
    cleanup();
    sources.mockClear();
    targets.mockClear();
    draw({ source: 'l0', target: 'l1' }, undefined, { provider, sentence: { mode: 'both', textOnly: false }, receive: { theirs: choice(true), mine: choice(false) } });
    expect(screen.getByTestId('language-their-row')).toBeTruthy();
    // The row adds one question per context and source at most.
    expect(sources.mock.calls.length).toBeLessThanOrEqual(without.sources + 1);
    expect(targets.mock.calls.length).toBeLessThanOrEqual(without.targets + codes.length);
    expect(without.sources).toBeLessThanOrEqual(3);
  });

  it("each reason's link opens the switch of the side it explains", () => {
    const openAudio = vi.fn();
    draw({ source: 'ja', target: 'en' }, undefined, {
      sentence: { mode: 'both', textOnly: false },
      receive: { theirs: choice(true, 'audioPanel.otherHearsAlwaysSpeaks'), mine: choice(false, 'audioPanel.blockedWholeSystem'), onOpenAudio: openAudio },
    });
    const links = screen.getAllByRole('button', { name: 'mainPanel.audioSettings' });
    expect(links).toHaveLength(2);
    fireEvent.click(links[0]);
    fireEvent.click(links[1]);
    expect(openAudio.mock.calls).toEqual([['theirs'], ['mine']]);
  });

  it('two sides blocked for the same reason each keep their own link', () => {
    const openAudio = vi.fn();
    draw({ source: 'ja', target: 'en' }, undefined, {
      sentence: { mode: 'both', textOnly: false },
      receive: { theirs: choice(true, 'audioPanel.rowLockedByRun'), mine: choice(false, 'audioPanel.rowLockedByRun'), onOpenAudio: openAudio },
    });
    const links = screen.getAllByRole('button', { name: 'mainPanel.audioSettings' });
    expect(links).toHaveLength(2);
    links.forEach((link) => fireEvent.click(link));
    expect(openAudio.mock.calls).toEqual([['theirs'], ['mine']]);
  });

  it("locks a choice by its own reason, not the section's: during a session the languages lock, a switchable word does not", () => {
    draw({ source: 'ja', target: 'en' }, undefined, {
      sentence: { mode: 'both', textOnly: false }, disabled: true,
      receive: { theirs: choice(true, 'audioPanel.rowLockedByRun'), mine: choice(true) },
    });
    const [theirs, mine] = receiveSelects();
    // Both still open: the locked one offers only what it is.
    expect([theirs.disabled, mine.disabled]).toEqual([false, false]);
    expect(disabledValues(theirs)).toEqual(['read']);
    expect(disabledValues(mine)).toEqual([]);
    expect((screen.getAllByRole('combobox').filter((s) => s.classList.contains('language-select')) as HTMLSelectElement[]).every((s) => s.disabled)).toBe(true);
  });

  it('a choice that cannot be changed still opens, showing what it cannot become greyed, with why and the way to the audio settings (owner, 2026-11-18)', () => {
    const openAudio = vi.fn();
    draw({ source: 'ja', target: 'en' }, undefined, {
      sentence: { mode: 'participant', textOnly: false },
      receive: { mine: choice(false, 'audioPanel.blockedWholeSystem'), onOpenAudio: openAudio },
    });
    const [select] = receiveSelects();
    expect(select.disabled).toBe(false);
    expect(select.value).toBe('read');
    expect(disabledValues(select)).toEqual(['hear']);
    expect(select.getAttribute('aria-describedby')).toBe(screen.getByText('audioPanel.blockedWholeSystem').closest('p')!.id);
    fireEvent.click(screen.getByRole('button', { name: 'mainPanel.audioSettings' }));
    expect(openAudio).toHaveBeenCalledWith('mine');
  });
});

describe('LanguagePairSection — a reason with its own way out', () => {
  it("a choice's own button replaces \"Audio settings\" and runs its own way; the other side keeps today's", () => {
    const openAudio = vi.fn();
    const onGo = vi.fn();
    draw({ source: 'ja', target: 'en' }, undefined, {
      sentence: { mode: 'both', textOnly: false },
      receive: {
        theirs: choice(true, 'audioPanel.otherHearsAlwaysSpeaks'),
        mine: { ...choice(false, 'audioPanel.blockedWholeSystem'), go: { label: "Change the other side's audio", onGo } },
        onOpenAudio: openAudio,
      },
    });
    expect(screen.getAllByRole('button', { name: 'mainPanel.audioSettings' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: "Change the other side's audio" }));
    expect(onGo).toHaveBeenCalledTimes(1);
    expect(openAudio).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'mainPanel.audioSettings' }));
    expect(openAudio).toHaveBeenCalledWith('theirs');
  });
});

describe('LanguagePairSection — a language context (Stage 2 Volcengine AST2, choice 1)', () => {
  const opt = (value: string) => ({ value, name: value, englishName: value });
  /** Speaking offers en and ja; text also ko — Doubao AST 2.0's shape. */
  const offered = (context?: LanguageContext) => [opt('en'), opt('ja'), ...(context?.speech ? [] : [opt('ko')])];
  const moody = {
    ...fakeProvider,
    languages: {
      sources: (_s: unknown, context?: LanguageContext) => offered(context),
      targets: (source: string, _s: unknown, context?: LanguageContext) => offered(context).filter((o) => o.value !== source),
    },
  } as unknown as typeof fakeProvider;
  const drawIn = (context: LanguageContext | undefined, pair: { source: string; target: string }, onChange = vi.fn()) => {
    render(<LanguagePairSection provider={moody} settings={FAKE_DEFAULTS} pair={pair} onChange={onChange} context={context} />);
    return onChange;
  };

  it('lists the offer for the context, and the widest one without', () => {
    drawIn({ speech: true }, { source: 'en', target: 'ja' });
    expect(codesOf(screen.getByLabelText('settings.sourceLanguage'))).toEqual(['en', 'ja']);
    expect(codesOf(screen.getByLabelText('settings.targetLanguage'))).toEqual(['ja']);
    cleanup();
    drawIn(undefined, { source: 'en', target: 'ja' });
    expect(codesOf(screen.getByLabelText('settings.sourceLanguage'))).toEqual(['en', 'ja', 'ko']);
  });

  it('normalizes a new source within the context, and swaps only within it', () => {
    const onChange = drawIn({ speech: true }, { source: 'en', target: 'ja' });
    fireEvent.change(screen.getByLabelText('settings.sourceLanguage'), { target: { value: 'ja' } });
    expect(onChange).toHaveBeenCalledWith({ source: 'ja', target: 'en' });
    cleanup();
    drawIn({ speech: false }, { source: 'en', target: 'ko' });
    expect(screen.getByTitle('simpleConfig.swapLanguages')).not.toBeDisabled();
    cleanup();
    drawIn({ speech: true }, { source: 'en', target: 'ko' });
    expect(screen.getByTitle('simpleConfig.swapLanguages')).toBeDisabled();
  });
});

// Owner, 2026-11-19: only the verb is the choice, set in its sentence as the language orders it.
// A leg that is read aloud by a voice of its own is offered the languages that voice reads; the pair is never
// changed for the voice.
describe('LanguagePairSection — what the voice reads', () => {
  const sourceSelect = () => screen.getByLabelText('settings.sourceLanguage') as HTMLSelectElement;
  const targetSelect = () => screen.getByLabelText('settings.targetLanguage') as HTMLSelectElement;
  const notJapanese = (language: string) => language !== 'ja';

  it("my leg read aloud: its targets are the ones the voice reads; without a voice's word, every target", () => {
    draw({ source: 'en', target: 'zh' }, vi.fn(), { spoken: { speaker: notJapanese } });
    expect(codesOf(targetSelect())).toEqual(['zh']);
    expect(codesOf(sourceSelect())).toEqual([AUTO, 'en', 'ja', 'zh'].sort());
    cleanup();
    draw({ source: 'en', target: 'zh' }, vi.fn(), { spoken: {} });
    expect(codesOf(targetSelect())).toEqual(['ja', 'zh']);
    cleanup();
    draw({ source: 'en', target: 'zh' });
    expect(codesOf(targetSelect())).toEqual(['ja', 'zh']);
  });

  it('a target the voice does not read stays the pair, shown unchosen, and nothing is changed for it', () => {
    const onChange = draw({ source: 'en', target: 'ja' }, vi.fn(), { spoken: { speaker: notJapanese } });
    expect(targetSelect()).toHaveValue('ja');
    expect(disabledValues(targetSelect())).toEqual(['ja']);
    expect(codesOf(targetSelect())).toEqual(['ja', 'zh']);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('a target every voice reads is drawn exactly as without the filter', () => {
    draw({ source: 'en', target: 'zh' }, vi.fn(), { spoken: { speaker: () => true } });
    const filtered = targetSelect().innerHTML;
    cleanup();
    draw({ source: 'en', target: 'zh' });
    expect(targetSelect().innerHTML).toBe(filtered);
  });

  it('a new source keeps a target the voice does not read; one that must move goes to the first the voice reads', () => {
    const kept = draw({ source: 'en', target: 'ja' }, vi.fn(), { spoken: { speaker: notJapanese } });
    fireEvent.change(sourceSelect(), { target: { value: 'zh' } });
    expect(kept).toHaveBeenCalledWith({ source: 'zh', target: 'ja' });
    cleanup();
    // English → Chinese, then Chinese as the source: the target must move; English is first and read.
    const moved = draw({ source: 'en', target: 'zh' }, vi.fn(), { spoken: { speaker: (language) => language !== 'en' } });
    fireEvent.change(sourceSelect(), { target: { value: 'zh' } });
    expect(moved).toHaveBeenCalledWith({ source: 'zh', target: 'ja' });
  });

  it("the other side's leg read aloud: I am offered the languages its voice reads, an automatic source left alone", () => {
    draw({ source: 'en', target: 'zh' }, vi.fn(), { sentence: { mode: 'participant', textOnly: false }, spoken: { participant: notJapanese } });
    expect(codesOf(screen.getByLabelText('settings.langSentence.theySpeak'))).toEqual(['ja', 'zh']);
    const mine = (screen.getAllByRole('combobox') as HTMLSelectElement[])[0];
    expect(codesOf(mine)).toEqual([AUTO, 'en', 'zh'].sort());
  });

  it('the swap is off when a voice would not read the swapped pair, and says why', () => {
    draw({ source: 'ja', target: 'en' }, vi.fn(), { spoken: { speaker: notJapanese } });
    const off = screen.getByRole('button', { name: 'simpleConfig.swapLanguages' });
    expect(off).toBeDisabled();
    expect(off).toHaveAttribute('title', 'simpleConfig.swapNotSpoken');
    cleanup();
    draw({ source: 'zh', target: 'en' }, vi.fn(), { spoken: { speaker: notJapanese } });
    const on = screen.getByRole('button', { name: 'simpleConfig.swapLanguages' });
    expect(on).toBeEnabled();
    expect(on).toHaveAttribute('title', 'simpleConfig.swapLanguages');
    cleanup();
    // A pair the provider does not run the other way round is not the voice's doing.
    draw({ source: AUTO, target: 'en' }, vi.fn(), { spoken: { speaker: notJapanese } });
    expect(screen.getByRole('button', { name: 'simpleConfig.swapLanguages' })).toHaveAttribute('title', 'simpleConfig.swapLanguages');
  });

  describe("a reverse that depends on the target: the other side's voice is asked about the pair a choice makes", () => {
    // Their leg of a pair into English is read in a code of its own (`<source>-wide`); any other, in the source.
    const all = ['en', 'ja', 'zh', 'ko'];
    const provider = {
      ...fakeProvider,
      languages: {
        ...fakeProvider.languages,
        sources: () => all.map((value) => ({ value })),
        targets: (source: string) => all.filter((value) => value !== source).map((value) => ({ value })),
        reverse: ({ source, target }: { source: string; target: string }) => ({ source: target, target: target === 'en' ? `${source}-wide` : source }),
      },
    } as unknown as typeof fakeProvider;
    const notWide = (language: string) => !language.endsWith('-wide');
    const both = { mode: 'both', textOnly: false } as const;
    const rows = () => [...document.querySelectorAll('.language-pair-row')].map((row) => [...row.querySelectorAll('select.language-select')] as HTMLSelectElement[]);
    // My row: the language I speak, then the one they get. Their row: the one they speak, then the one I get.
    const mySource = () => rows()[0][0];
    const myTarget = () => rows()[0][1];
    const iGet = () => rows()[1][1];

    it('Both: a source whose choice moves the target to one their voice does not read the reverse of is not offered, in either row', () => {
      // English → Japanese, then Japanese as the source: the target moves to English, and their leg would be read in ja-wide.
      const onChange = draw({ source: 'en', target: 'ja' }, vi.fn(), { provider, sentence: both, receive: { theirs: choice(true), mine: choice(true) }, spoken: { participant: notWide } });
      expect(codesOf(mySource())).toEqual(['en', 'ko', 'zh']);
      expect(codesOf(iGet())).toEqual(['en', 'ko', 'zh']);
      fireEvent.change(mySource(), { target: { value: 'zh' } });
      expect(onChange).toHaveBeenLastCalledWith({ source: 'zh', target: 'ja' });
      fireEvent.change(iGet(), { target: { value: 'ko' } });
      expect(onChange).toHaveBeenLastCalledWith({ source: 'ko', target: 'ja' });
    });

    it('Both: a target that must move goes to one both voices read before one only mine does', () => {
      // Japanese as the source: English is first but my voice does not read it; Chinese is next and both read it.
      const notEnglish = (language: string) => language !== 'en';
      const onChange = draw({ source: 'en', target: 'ja' }, vi.fn(), { provider, sentence: both, receive: { theirs: choice(true), mine: choice(true) }, spoken: { speaker: notEnglish, participant: notWide } });
      expect(codesOf(mySource())).toContain('ja');
      fireEvent.change(mySource(), { target: { value: 'ja' } });
      expect(onChange).toHaveBeenLastCalledWith({ source: 'ja', target: 'zh' });
    });

    it('Both: a target that would take the reverse away from their voice is not offered; one already lost holds none back', () => {
      draw({ source: 'ja', target: 'zh' }, vi.fn(), { provider, sentence: both, receive: { theirs: choice(true), mine: choice(true) }, spoken: { participant: notWide } });
      expect(codesOf(myTarget())).toEqual(['ko', 'zh']);
      cleanup();
      draw({ source: 'ja', target: 'en' }, vi.fn(), { provider, sentence: both, receive: { theirs: choice(true), mine: choice(true) }, spoken: { participant: notWide } });
      expect(myTarget()).toHaveValue('en');
      expect(codesOf(myTarget())).toEqual(['en', 'ko', 'zh']);
    });

    it('a pick no voice reads a target for is still the pick: the pair the provider makes of it, once', () => {
      // Chinese as the source: the target must move, and my voice reads none of its targets.
      const onChange = draw({ source: 'en', target: 'zh' }, vi.fn(), { provider, sentence: both, receive: { theirs: choice(true), mine: choice(true) }, spoken: { speaker: (language) => language === 'zh', participant: () => false } });
      // Their voice reads nothing: no source is offered but the one held, shown unchosen.
      expect(disabledValues(mySource())).toEqual(['en']);
      cleanup();
      const picked = draw({ source: 'en', target: 'zh' }, vi.fn(), { provider, sentence: both, receive: { theirs: choice(true), mine: choice(true) }, spoken: { speaker: (language) => language === 'zh' } });
      fireEvent.change(mySource(), { target: { value: 'zh' } });
      expect(picked).toHaveBeenCalledTimes(1);
      expect(picked).toHaveBeenCalledWith({ source: 'zh', target: 'en' });
      expect(onChange).not.toHaveBeenCalled();
    });
  });

  it("the sentence follows the speaking unit's rule, not the provider's own", () => {
    // The fake leaves speaking to the switch; a voice that never speaks makes the other side read.
    draw({ source: 'en', target: 'ja' }, vi.fn(), { sentence: { mode: 'speaker', textOnly: false } });
    expect(screen.getByText('settings.langSentence.theyHear')).toBeTruthy();
    cleanup();
    draw({ source: 'en', target: 'ja' }, vi.fn(), { sentence: { mode: 'speaker', textOnly: false }, speech: 'never' });
    expect(screen.getByText('settings.langSentence.theyRead')).toBeTruthy();
  });

  it("without a speaking unit's rule, the sentence follows the provider's own unit", () => {
    const silent = { ...fakeProvider, units: [wholeUnitOf({ ...FAKE_WHOLE, speech: 'never' })] };
    draw({ source: 'en', target: 'ja' }, vi.fn(), { sentence: { mode: 'speaker', textOnly: false }, provider: silent });
    expect(screen.getByText('settings.langSentence.theyRead')).toBeTruthy();
  });
});

// Transcription only (owner, 2026-12-08): the sentence keeps who speaks what; the hear/read words and the target
// language that a translation would have are folded away.
describe('LanguagePairSection — transcription only', () => {
  const only = (mode: 'speaker' | 'participant' | 'both') => ({ mode, textOnly: false, transcriptionOnly: true });
  const receive = { theirs: choice(true), mine: choice(true) };

  it('Me: "I speak" and its language, no hear/read word, no target, no swap, no mirror line', () => {
    draw({ source: 'en', target: 'ja' }, vi.fn(), { sentence: only('speaker'), receive });
    expect(screen.getByLabelText('settings.langSentence.iSpeak')).toBeTruthy();
    expect(receiveSelects()).toHaveLength(0);
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    expect(screen.queryByTitle('simpleConfig.swapLanguages')).toBeNull();
    expect(screen.queryByTestId('language-mirror-line')).toBeNull();
    expect(screen.queryByText('settings.langSentence.theyHear')).toBeNull();
  });

  it('Other: "they speak" and the other side\'s language, which is the pair\'s target', () => {
    const onChange = draw({ source: 'en', target: 'ja' }, vi.fn(), { sentence: only('participant'), receive });
    const theirs = screen.getByLabelText('settings.langSentence.theySpeak') as HTMLSelectElement;
    expect(theirs.value).toBe('ja');
    expect(receiveSelects()).toHaveLength(0);
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    fireEvent.change(theirs, { target: { value: 'zh' } });
    expect(onChange).toHaveBeenCalledWith({ source: 'en', target: 'zh' });
  });

  // What a plan that only transcribes offers (`planLanguages`): the transcriber's sources, a target being any but the source.
  const alone = {
    ...fakeProvider,
    languages: {
      ...fakeProvider.languages,
      targets: (source: string) => fakeProvider.languages.sources(FAKE_DEFAULTS).filter((o) => o.value !== AUTO && o.value !== source),
    },
  } as typeof fakeProvider;

  it('Other: the other side\'s list is not cut by the hidden "I speak": the same language is offered, and the pair swaps', () => {
    const onChange = draw({ source: 'en', target: 'ja' }, vi.fn(), { sentence: only('participant'), provider: alone });
    const theirs = screen.getByLabelText('settings.langSentence.theySpeak');
    expect(codesOf(theirs)).toEqual(['en', 'ja', 'zh']);
    fireEvent.change(theirs, { target: { value: 'en' } });
    expect(onChange).toHaveBeenCalledWith({ source: 'ja', target: 'en' });
  });

  it('Me: choosing the language the hidden target holds swaps the pair instead of moving the target', () => {
    const onChange = draw({ source: 'en', target: 'ja' }, vi.fn(), { sentence: only('speaker'), provider: alone });
    fireEvent.change(screen.getByLabelText('settings.langSentence.iSpeak'), { target: { value: 'ja' } });
    expect(onChange).toHaveBeenCalledWith({ source: 'ja', target: 'en' });
  });

  // A pair whose old source is not the first-ordered option: normalizing would move the target to 'en', the swap keeps 'zh'.
  it('Me: the swap keeps the old source as the hidden target, not whatever normalizing would pick', () => {
    const onChange = draw({ source: 'zh', target: 'ja' }, vi.fn(), { sentence: only('speaker'), provider: alone });
    fireEvent.change(screen.getByLabelText('settings.langSentence.iSpeak'), { target: { value: 'ja' } });
    expect(onChange).toHaveBeenCalledWith({ source: 'ja', target: 'zh' });
  });

  // An automatic source is no language to hand to the hidden target: the swap would leave "detect" as the other side's language.
  it('Me: an automatic source is not swapped into the hidden target when the target\'s language is chosen', () => {
    const onChange = draw({ source: AUTO, target: 'ja' }, vi.fn(), { sentence: only('speaker'), provider: alone });
    fireEvent.change(screen.getByLabelText('settings.langSentence.iSpeak'), { target: { value: 'ja' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    const [next] = onChange.mock.calls[0] as [{ source: string; target: string }];
    expect(next.source).toBe('ja');
    expect(next.target).not.toBe(AUTO);
    expect(next.target).not.toBe('ja');
  });

  it('off: the target list still leaves out the source, as today', () => {
    draw({ source: 'en', target: 'ja' }, vi.fn(), { sentence: { mode: 'participant', textOnly: false }, provider: alone });
    expect(codesOf(screen.getByLabelText('settings.langSentence.theySpeak'))).toEqual(['ja', 'zh']);
  });

  it('Both: both sides speak, no hear/read word', () => {
    draw({ source: 'en', target: 'ja' }, vi.fn(), { sentence: only('both'), receive });
    expect((screen.getByLabelText('settings.langSentence.iSpeak') as HTMLSelectElement).value).toBe('en');
    expect((screen.getByLabelText('settings.langSentence.theySpeak') as HTMLSelectElement).value).toBe('ja');
    expect(receiveSelects()).toHaveLength(0);
    expect(document.querySelector('.language-receive-reason')).toBeNull();
  });
});

// One side only transcribing in Both (spec 2026-12-12 per-side Translate §6.5): that side's part keeps only who speaks
// what; the other side's keeps its hear/read word. The other side's language stays a choice: it is always needed in Both.
describe('LanguagePairSection — one side only transcribing in Both', () => {
  const mixed = (side: 'speaker' | 'participant') => ({ mode: 'both' as const, textOnly: false, onlyTranscribes: { [side]: true } });
  const firstRow = () => document.querySelector('.language-pair-row') as HTMLElement;

  it('my side off: "I speak" and my language alone in my row; their row as today, with my hear or read word', () => {
    const theirs = choice(true, 'blocked for them');
    const onChange = draw({ source: 'en', target: 'ja' }, vi.fn(), { sentence: mixed('speaker'), receive: { theirs, mine: choice(false) } });
    const mine = firstRow();
    expect(mine.querySelector('label')?.textContent).toBe('settings.langSentence.iSpeak');
    expect(mine.querySelectorAll('select')).toHaveLength(1);
    expect(mine.querySelector('.language-swap-btn')).toBeNull();
    // The other side's word is gone, and so is the reason it could not change.
    expect(screen.queryByText('blocked for them')).toBeNull();
    const row = screen.getByTestId('language-their-row');
    expect(receiveSelects()).toHaveLength(1);
    expect(row.contains(receiveSelects()[0])).toBe(true);
    expect(row.querySelector('.language-swap-btn')).not.toBeNull();
    // Their language is still a choice, in their row.
    const theirLanguage = row.querySelector('select.language-select') as HTMLSelectElement;
    expect(theirLanguage.value).toBe('ja');
    fireEvent.change(theirLanguage, { target: { value: 'zh' } });
    expect(onChange).toHaveBeenLastCalledWith({ source: 'en', target: 'zh' });
  });

  it('their side off: my row as today; their row says only that they speak, no hear or read word, no swap', () => {
    const mine = choice(false, 'blocked for me');
    draw({ source: 'en', target: 'ja' }, vi.fn(), { sentence: mixed('participant'), receive: { theirs: choice(true), mine } });
    expect(firstRow().querySelectorAll('select.language-select')).toHaveLength(2);
    expect(firstRow().querySelector('.language-swap-btn')).not.toBeNull();
    expect(receiveSelects()).toHaveLength(1);
    expect(firstRow().contains(receiveSelects()[0])).toBe(true);
    const row = screen.getByTestId('language-their-row');
    expect(row.querySelector('label')?.textContent).toBe('settings.langSentence.theySpeak');
    expect(row.querySelectorAll('select')).toHaveLength(1);
    expect(row.querySelector('.language-swap-btn')).toBeNull();
    expect(screen.queryByText('blocked for me')).toBeNull();
    expect(screen.queryByTestId('language-mirror-line')).toBeNull();
  });

  it('their side off: their languages are those the transcriber hears, so an automatic source of mine does not hold them back', () => {
    const onChange = draw({ source: AUTO, target: 'en' }, vi.fn(), { sentence: mixed('participant'), receive: { theirs: choice(true), mine: choice(false) } });
    const theirLanguage = screen.getByTestId('language-their-row').querySelector('select.language-select') as HTMLSelectElement;
    expect(codesOf(theirLanguage)).toEqual(['en', 'ja', 'zh']);
    expect(disabledValues(theirLanguage).filter((v) => v !== PIN_SEPARATOR)).toEqual([]);
    fireEvent.change(theirLanguage, { target: { value: 'zh' } });
    expect(onChange).toHaveBeenLastCalledWith({ source: AUTO, target: 'zh' });
  });

  it('their side off without my word as a choice: their row still says who they are and what they speak, no mirror line', () => {
    draw({ source: 'en', target: 'ja' }, vi.fn(), { sentence: mixed('participant'), receive: { theirs: choice(true) } });
    expect((screen.getByTestId('language-their-row').querySelector('select') as HTMLSelectElement).value).toBe('ja');
    expect(screen.queryByTestId('language-mirror-line')).toBeNull();
  });

  it('my side off without my word as a choice: the other side\'s language is still offered', () => {
    const onChange = draw({ source: 'en', target: 'ja' }, vi.fn(), { sentence: mixed('speaker'), receive: { theirs: choice(true) } });
    const theirLanguage = screen.getByLabelText('settings.langSentence.theySpeak') as HTMLSelectElement;
    expect(theirLanguage.value).toBe('ja');
    fireEvent.change(theirLanguage, { target: { value: 'zh' } });
    expect(onChange).toHaveBeenLastCalledWith({ source: 'en', target: 'zh' });
    expect(receiveSelects()).toHaveLength(0);
  });

  it('a side off outside Both changes nothing: Me with their side off is today\'s sentence', () => {
    draw({ source: 'en', target: 'ja' }, vi.fn(), { sentence: { mode: 'speaker', textOnly: false, onlyTranscribes: { participant: true } }, receive: { theirs: choice(true), mine: choice(false) } });
    expect(receiveSelects()).toHaveLength(1);
    expect(screen.getAllByRole('combobox').filter((s) => s.classList.contains('language-select'))).toHaveLength(2);
  });
});

describe('aroundVerb', () => {
  it('gives the text before the verb, and after it where the language puts some there', () => {
    expect(aroundVerb(`they ${VERB_MARK}`)).toEqual(['they ', '']);
    expect(aroundVerb(`相手が${VERB_MARK}言語`)).toEqual(['相手が', '言語']);
    expect(aroundVerb(`${VERB_MARK} nila sa`)).toEqual(['', ' nila sa']);
  });

  it('gives nothing either side where the verb carries its subject', () => {
    expect(aroundVerb(VERB_MARK)).toEqual(['', '']);
  });

  it('leaves out a sentence that lost its verb, rather than showing it beside one it does not hold', () => {
    expect(aroundVerb('they hear')).toEqual(['', '']);
  });
});
