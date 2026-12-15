import { describe, it, expect } from 'vitest';
import en from './en/translation.json';
import { SEMANTIC_EAGERNESSES, TURN_DETECTION_MODES } from '../providers/openai/settings';
import {
  SONIOX_VOICE_ROSTER,
  SONIOX_ACCENTS,
  SONIOX_USE_CASES,
  SONIOX_STYLES,
} from '../lib/soniox/sonioxVoiceRoster';

const catalogs = import.meta.glob('./*/translation.json', { eager: true }) as
  Record<string, { default: Record<string, unknown> }>;

const flatten = (o: unknown, prefix = ''): Record<string, string> => {
  const out: Record<string, string> = {};
  if (o && typeof o === 'object' && !Array.isArray(o)) {
    for (const [k, v] of Object.entries(o)) {
      Object.assign(out, flatten(v, prefix ? `${prefix}.${k}` : k));
    }
  } else {
    out[prefix] = o as string;
  }
  return out;
};

// Both conventions are live and are NOT interchangeable: {{x}} is i18next
// interpolation, {x} is a manual .replace() at the call site.
// Tolerates a non-string so a stray number/null surfaces as a readable diff on
// the offending key rather than a TypeError with no clue which key threw.
const placeholders = (s: unknown) =>
  (typeof s === 'string'
    ? s.match(/\{\{[^}]+\}\}|(?<!\{)\{[^{}]+\}(?!\})/g) ?? []
    : ['<not a string>']).sort();

const EN = flatten(en);
const locales = Object.entries(catalogs)
  .map(([path, mod]) => [path.split('/')[1], flatten(mod.default)] as const)
  .filter(([lang]) => lang !== 'en');

const EXTRA_PLURAL_RE = /^(.+)_(zero|two|few|many|other)$/;
const pluralBaseIfAllowed = (lang: string, key: string): string | null => {
  const m = EXTRA_PLURAL_RE.exec(key);
  if (!m) return null;
  const [, base, category] = m;
  if (EN[base] === undefined || EN[`${base}_one`] === undefined) return null;
  const supported = new Intl.PluralRules(lang.replace('_', '-')).resolvedOptions().pluralCategories;
  return supported.includes(category as Intl.LDMLPluralRule) ? base : null;
};

describe('locale catalogs stay in lockstep with en', () => {
  it.each(locales)('%s has exactly en\'s keys (plus valid CLDR plural forms) — no missing, no stale', (lang, cat) => {
    const baseKeys = Object.keys(cat).filter((k) => EN[k] !== undefined || pluralBaseIfAllowed(lang, k) === null);
    expect(baseKeys.sort()).toEqual(Object.keys(EN).sort());
  });

  it.each(locales)('%s preserves every en placeholder verbatim', (lang, cat) => {
    const broken = Object.keys(cat)
      .map((k) => {
        const refKey = EN[k] !== undefined ? k : pluralBaseIfAllowed(lang, k);
        return refKey ? { k, want: placeholders(EN[refKey]), got: placeholders(cat[k]) } : null;
      })
      .filter((item): item is { k: string; want: string[]; got: string[] } => item !== null)
      .filter(({ want, got }) => JSON.stringify(want) !== JSON.stringify(got));
    expect(broken).toEqual([]);
  });

  it.each(locales)('%s has no empty strings', (_lang, cat) => {
    expect(Object.entries(cat).filter(([, v]) => typeof v !== 'string' || v === '')).toEqual([]);
  });
});

describe('dynamically-built i18n keys resolve in en', () => {
  // RealtimeTurnDetection derives a label key from each mode and eagerness it
  // offers (`settings.${x.toLowerCase()}`), rendering them from these two
  // tuples; a value whose key is absent renders the raw key as the button
  // text. The old registry's turn-detection modes, which this walked before,
  // left with its providers (Stage 2 deletion, ruling 2).
  it('every Realtime turn-detection mode and eagerness maps to a key that exists', () => {
    const missing = [...TURN_DETECTION_MODES, ...SEMANTIC_EAGERNESSES]
      .map((value) => `settings.${value.toLowerCase()}`)
      .filter((key) => EN[key] === undefined);
    expect(missing).toEqual([]);
  });

  // VoiceLibrarySection's facet filter derives a label key per tag value
  // (`voiceLibrary.filter.accent.japanese`). A value with no key falls back to
  // the humanized slug, which is readable but untranslated — so this is the
  // reminder that lands when a roster refresh introduces a tag: Soniox grew
  // its roster from 70 voices to 200, and eighteen accents, without notice.
  it('every Soniox facet value maps to a key that exists', () => {
    const missing: string[] = [];
    const check = (dimension: string, values: string[]) => {
      for (const value of values) {
        if (EN[`voiceLibrary.filter.${dimension}.${value}`] === undefined) {
          missing.push(`${dimension}.${value}`);
        }
      }
    };
    check('gender', [...new Set(SONIOX_VOICE_ROSTER.map((v) => v.gender))]);
    check('age', [...new Set(SONIOX_VOICE_ROSTER.map((v) => v.age))]);
    check('accent', SONIOX_ACCENTS);
    check('useCase', SONIOX_USE_CASES);
    check('style', SONIOX_STYLES);
    expect(missing).toEqual([]);
  });
});

describe('the powered-by attribution keeps its brand slot', () => {
  // The credit renders through <Trans components={{ brand: <span/> }}> so the
  // vendor gets its own element and can be typeset a step stronger than the
  // preposition it sits next to. A translation that drops the tag still shows
  // the vendor — it just silently loses the emphasis, which is exactly the kind
  // of regression that survives a review. Word order is free; the wrapper isn't.
  it('wraps {{name}} in <brand> in every locale', () => {
    const offenders: string[] = [];
    for (const [lang, cat] of [['en', EN] as const, ...locales]) {
      const s = cat['providers.poweredBy'];
      if (typeof s !== 'string') continue; // key parity is another test's job
      if (!/<brand>\s*\{\{name\}\}\s*<\/brand>/.test(s)) offenders.push(`${lang}: ${JSON.stringify(s)}`);
    }
    expect(offenders).toEqual([]);
  });
});

describe('notices that name a button use that locale\'s own label', () => {
  // Both Soniox end-of-session notices tell the user to tap the session-start
  // button. They spell the label out rather than interpolating it, so nothing
  // stops a translation from naming a word that appears nowhere in the UI —
  // which is exactly what happened: 18 of 30 catalogs said "Start" (or a local
  // equivalent) while their button read "Start Session" / "Sessione starten" /
  // "セッション開始". Pin the two together so the next translation pass, or a
  // rename of the button itself, fails here instead of shipping.
  const NOTICES = ['mainPanel.sonioxSegmentEnded', 'mainPanel.sonioxConnectionLost'];

  it.each(NOTICES)('%s names mainPanel.startSession in every locale', (key) => {
    const offenders: string[] = [];
    for (const [lang, cat] of [['en', EN] as const, ...locales]) {
      const label = cat['mainPanel.startSession'];
      const notice = cat[key];
      if (typeof label !== 'string' || typeof notice !== 'string') continue; // key-parity is another test's job
      if (!notice.includes(label)) offenders.push(`${lang}: ${JSON.stringify(notice)} omits ${JSON.stringify(label)}`);
    }
    expect(offenders).toEqual([]);
  });
});

describe('the lost screen notice states the loss and sends nobody to a button', () => {
  // The notice is the same in the desktop app and the extension, and only the
  // desktop can choose again (its chip's card has the button; the extension
  // captures the meeting tab and has none). So the notice states what happened
  // and names no button, and the chip's lost word is a status, not the card's
  // instruction.
  it('notices.screen_context_lost never names screenContext.card.chooseAgain, and screenContext.chip.lost is not that button', () => {
    const offenders: string[] = [];
    for (const [lang, cat] of [['en', EN] as const, ...locales]) {
      const button = cat['screenContext.card.chooseAgain'];
      const notice = cat['notices.screen_context_lost'];
      if (typeof button !== 'string' || typeof notice !== 'string') continue; // key-parity is another test's job
      if (notice.toLocaleLowerCase().includes(button.toLocaleLowerCase())) offenders.push(`${lang}: ${JSON.stringify(notice)} names ${JSON.stringify(button)}`);
      if (cat['screenContext.chip.lost'] === button) offenders.push(`${lang}: the chip's lost word is the card's button`);
    }
    expect(offenders).toEqual([]);
  });
});

describe('the text-only warnings name the row they are about, as that locale labels it (#619)', () => {
  const ROWS: Record<string, string> = {
    'notices.speaker_tts_missing': 'audioPanel.otherHears',
    'notices.participant_tts_missing': 'audioPanel.iHear',
    'notices.participant_tts_over_budget': 'audioPanel.iHear',
  };

  it.each(Object.entries(ROWS))('%s names %s in every locale', (key, rowKey) => {
    const offenders: string[] = [];
    for (const [lang, cat] of [['en', EN] as const, ...locales]) {
      const row = cat[rowKey];
      const notice = cat[key];
      if (typeof row !== 'string' || typeof notice !== 'string') continue; // key-parity is another test's job
      if (!notice.toLocaleLowerCase().includes(row.toLocaleLowerCase())) offenders.push(`${lang}: ${JSON.stringify(notice)} omits ${JSON.stringify(row)}`);
    }
    expect(offenders).toEqual([]);
  });
});

describe('the three translation modes are named with one word each', () => {
  // The app names the same two conversation sides in six places: the mode
  // picker, the display-mode toggle, the per-bubble badge (which reads through
  // the display-mode keys), the logs panel, the conversation export and the
  // local-provider model group. Nothing but convention kept them in step, and
  // they drifted badly — en alone shipped "You"/"Others" in the picker,
  // "Speaker"/"Participant" on the badges and in the logs, "You"/"Other" in the
  // export, and "My"/"Other's" on the language labels: five vocabularies for
  // two concepts. Worse, "Speaker" meant BOTH the user's own channel and the
  // audio output device, so "Cannot enable Speaker" pointed at the wrong thing.
  //
  // The rule now: within a locale, every key naming a side says the *same
  // word*. Which word stays a per-locale choice (ja 自分/相手, de
  // Ich/Gegenüber, ru Я/Собеседник) — only the agreement is enforced.
  const SELF = [
    'modePicker.modeYou',
    'mainPanel.displayMode.speaker',
    'logsPanel.speakerClient',
    'mainPanel.export.speakerYou',
  ];
  const OTHER = [
    'modePicker.modeParticipants',
    'mainPanel.displayMode.participant',
    'logsPanel.participantClient',
    'mainPanel.export.speakerOther',
  ];
  // Both is named twice and drifted too: fil said "Pareho" in the picker and
  // "Parehas" on the display-mode toggle.
  const BOTH = [
    'modePicker.modeBoth',
    'mainPanel.displayMode.both',
  ];

  // Deliberately does NOT skip absent keys: a missing key must fail here rather
  // than shrink the set into a passing one. (Key parity is asserted above too,
  // but a test that reads as "these all agree" should not quietly pass when one
  // of them does not exist.)
  const agree = (cat: Record<string, string>, keys: string[]) => {
    const missing = keys.filter(k => typeof cat[k] !== 'string');
    expect(missing).toEqual([]);
    return new Set(keys.map(k => cat[k]));
  };

  it.each([['en', EN] as const, ...locales])(
    '%s uses one word each for "me", "the other side" and "both"',
    (_lang, cat) => {
      expect([...agree(cat, SELF)]).toHaveLength(1);
      expect([...agree(cat, OTHER)]).toHaveLength(1);
      expect([...agree(cat, BOTH)]).toHaveLength(1);
    },
  );

  it('the three words are always distinct', () => {
    const offenders: string[] = [];
    for (const [lang, cat] of [['en', EN] as const, ...locales]) {
      const [me, other, both] = [cat[SELF[0]], cat[OTHER[0]], cat[BOTH[0]]];
      if (new Set([me, other, both]).size !== 3) {
        offenders.push(`${lang}: ${JSON.stringify([me, other, both])}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  // The export header labels the two configured languages. It used to say
  // "Source"/"Target" while the settings screen that set them said
  // "My Language"/"Other's Language" — the reader had to map one to the other.
  // These are the same two fields, so they get the same two labels.
  it.each([
    ['mainPanel.export.headerSource', 'settings.sourceLanguage'],
    ['mainPanel.export.headerTarget', 'settings.targetLanguage'],
  ])('%s matches %s in every locale', (header, label) => {
    const offenders: string[] = [];
    for (const [lang, cat] of [['en', EN] as const, ...locales]) {
      // Require both to exist: two absent keys are `undefined === undefined`,
      // which would pass while saying nothing.
      if (typeof cat[header] !== 'string' || typeof cat[label] !== 'string') {
        offenders.push(`${lang}: missing ${typeof cat[header] !== 'string' ? header : label}`);
      } else if (cat[header] !== cat[label]) {
        offenders.push(`${lang}: ${JSON.stringify(cat[header])} != ${JSON.stringify(cat[label])}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('the region tooltip only names an API key where one exists', () => {
  // One region control serves two audiences. A BYOK account holds a separate
  // Soniox project per region and so a separate key — switching region swaps
  // the key field under it, which is worth saying. A Kizuna-managed account
  // has no key field at all: the backend leases a temporary one per stream.
  // The two shipped as ONE string that named the key, so every managed user
  // was told to mind a credential that does not exist for them.
  //
  // The component picks between these by `managed`; only this test sees the
  // catalogs, because the component tests assert t()'s inline English default
  // and would not notice a translation reintroducing the key on its own.
  //
  // "API" is the one token every catalog keeps in Latin script — the word for
  // "key" is translated everywhere, the initialism nowhere — so it is the only
  // thing that can be matched across all 30.
  it('managed copy names no key, in any locale', () => {
    const offenders: string[] = [];
    for (const [lang, cat] of [['en', EN] as const, ...locales]) {
      const s = cat['settings.sonioxRegionTooltip'];
      if (typeof s !== 'string') continue; // key parity is another test's job
      if (/API/i.test(s)) offenders.push(`${lang}: ${JSON.stringify(s)}`);
    }
    expect(offenders).toEqual([]);
  });

  it('BYOK copy does name one, in every locale', () => {
    const offenders: string[] = [];
    for (const [lang, cat] of [['en', EN] as const, ...locales]) {
      const s = cat['settings.sonioxRegionTooltipOwnKey'];
      if (typeof s !== 'string') continue;
      if (!/API/i.test(s)) offenders.push(`${lang}: ${JSON.stringify(s)}`);
    }
    expect(offenders).toEqual([]);
  });

  // Neither variant may say the region is where audio is KEPT. Soniox's
  // data-residency page speaks for Soniox's own retention; this app stores no
  // audio, and a tooltip claiming otherwise reads as our policy. The negative
  // is un-assertable across scripts — no shared token to match on — so this
  // pins en, where the sentence that carried the claim was written, and the
  // translations are derived from it.
  it.each(['settings.sonioxRegionTooltip', 'settings.sonioxRegionTooltipOwnKey'])(
    '%s does not claim en audio is stored',
    (key) => {
      expect(EN[key]).toBeTypeOf('string');
      expect(EN[key]).not.toMatch(/stor(ed|age|es)/i);
      // Positive half: dropping the claim must not drop the sentence.
      expect(EN[key]).toMatch(/processed/i);
    }
  );
});

describe('the agent-text help names no price', () => {
  // Owner decision 2026-11-05: the help says only that playing speech on this
  // computer adds a small charge — no figure and no currency, in any catalog.
  // The previous copy priced it ("a few US cents per hour of speech"), and
  // every translation carried that clause in its own words; the tokens below
  // are the ones those translations used, so a clause that comes back fails.
  // Whole words only, so "acrescenta" or "usłudze" do not read as a price.
  const word = (alternatives: string, flags = 'u') => new RegExp(`(?<!\\p{L})(?:${alternatives})(?!\\p{L})`, flags);
  const PRICE = [
    /\p{Nd}/u,
    /[$€£¥¢]/u,
    word('cents?|cent[ayi]|centów|centavos?|centimes?|centesim[oi]|cêntimos?|sen|sentti|senti|sentimo|dollar(?:cent|[os])?|dolar|dólar(?:es)?', 'iu'),
    word('USD?|ABD|США'),
    word('цент(?:ов|ів|а|ы|и)?', 'iu'),
    /セント|ドル|센트|달러|미화|美分|美元|سنت|دلار|دولار|סנט|דולר|सेंट|डॉलर|সেন্ট|ডলার|சென்ட்|டாலர்|సెంట్|డాలర్|เซนต์|ดอลลาร์/u,
  ];

  it('settings.sonioxAgentTextTooltip states no number and no currency, in every locale', () => {
    const offenders: string[] = [];
    for (const [lang, cat] of [['en', EN] as const, ...locales]) {
      const s = cat['settings.sonioxAgentTextTooltip'];
      if (typeof s !== 'string') continue; // key parity is another test's job
      if (PRICE.some((re) => re.test(s))) offenders.push(`${lang}: ${JSON.stringify(s)}`);
    }
    expect(offenders).toEqual([]);
  });
});
