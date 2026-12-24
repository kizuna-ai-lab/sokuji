// src/components/providers/ProviderOption.tsx
//
// One provider as an <option> the way today's provider picker draws it: the
// icon, the name in large type, a short credit or note on the same line, and
// a description under it (owner, 2026-11-15: keep the picker's design). Where
// the select cannot draw rich options (Chrome below 135), the option is text.
import type { ComponentType } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import type { AnyProvider } from '../../lib/provider/types';
import { localInferenceRetiring, providerNameKey } from '../../providers/nameKey';

export interface ProviderOptionModel {
  id: string;
  /** `providers.<id>.name` (`providerNameKey`) */
  name: string;
  /** The engine credited for a hosted provider ("Powered by Soniox"). */
  vendor?: string;
  /** The vendor joins the name where only text can be drawn: the two hosted providers are both named "KizunaAI". */
  vendorInText?: boolean;
  /** A short note where there is no vendor (`providers.<id>.note`). */
  note?: string;
  description?: string;
  icon?: ComponentType<{ size?: string | number }>;
  /** Shown after the name and the option cannot be chosen: it cannot be combined with the other stages as they are. */
  blocked?: string;
  /**
   * Shown after the name, the option still a choice: what it needs before a session can start on it (a key, a
   * sign-in, an address), set up once it is chosen (owner, 2026-11-22). Not shown beside a `blocked` reason.
   */
  needs?: string;
  /**
   * Shown after the name, the option still a choice: the engine is no longer updated (owner, 2026-12-09: the
   * WASM/WebGPU engine, wherever the native one is offered). People who run on it keep it until they switch.
   */
  retiring?: string;
  recommended?: boolean;
  /** The saved key it uses, masked: on the service chosen, since there may be several. */
  usedKey?: string;
  /** The list's last line (owner, 2026-12-08): no choice, it says where the services left out come from. */
  footer?: boolean;
}

export function useOptionModel(): (id: string, provider?: AnyProvider) => ProviderOptionModel {
  const { t } = useTranslation();
  return (id, provider) => {
    if (provider?.kind === 'online') {
      // An online service's one line (`providers.<id>.note`, Bing's and Edge's) is its description (owner,
      // 2026-11-15): it says what it is, it credits no engine.
      return { id, icon: provider.icon, name: t(providerNameKey(id), id), description: t(`providers.${id}.note`, '') || undefined };
    }
    // Only the two local providers have a note of their own (the online services' line is their description, above):
    // what separates them from a service in the cloud, so both carry it.
    const note = id === 'local_inference' || id === 'local_native' ? t('providers.local_inference.note', 'Free · offline') : undefined;
    const retiring = id === 'local_inference' && localInferenceRetiring() ? t('providers.local_inference.retiring', 'No longer updated') : undefined;
    return {
      id,
      name: t(providerNameKey(id), id),
      vendor: provider?.vendor,
      vendorInText: provider?.kind === 'managed',
      // KizunaAI is the one-stop service (owner, 2026-12-08): that is its note, beside the credit to its engine.
      note: provider?.kind === 'managed' ? t('providers.oneStop', 'One-stop · no key') : provider?.vendor ? undefined : note,
      description: t(`providers.${id}.description`, '') || undefined,
      icon: provider?.icon,
      ...(retiring ? { retiring } : {}),
    };
  };
}

/**
 * The option's text where only text can be drawn: the hosted providers carry their engine, since both are named
 * "KizunaAI"; an engine no longer updated says so after its name, before what it needs or why it cannot be combined.
 */
export function optionText(m: ProviderOptionModel, recommend: (name: string) => string = (name) => name): string {
  const own = m.usedKey ? `${m.name} · ${m.usedKey}` : m.name;
  const base = m.vendor && m.vendorInText ? `${m.name} (${m.vendor})` : own;
  const named = m.recommended ? recommend(base) : base;
  const tagged = m.retiring ? `${named} (${m.retiring})` : named;
  const note = m.blocked || m.needs;
  return note ? `${tagged} (${note})` : tagged;
}

/** The value of a list's last line, which is no choice. */
export const FOOTER_VALUE = '__footer__';

export function ProviderOption({ model: m, rich, recommendedLabel }: { model: ProviderOptionModel; rich: boolean; recommendedLabel?: string }) {
  const { t } = useTranslation();
  // A value no choice has: with no line-up stored the select's own value is '', which must not match this disabled note.
  if (m.footer) return <option value={FOOTER_VALUE} disabled className="provider-select__more">{m.name}</option>;
  if (!rich) {
    const recommend = (name: string) => t('simpleSettings.recommendedOption', '{{name}} ({{label}})', { name, label: recommendedLabel });
    return <option value={m.id} disabled={Boolean(m.blocked)}>{optionText(m, recommend)}</option>;
  }
  const Icon = m.icon;
  return (
    <option value={m.id} disabled={Boolean(m.blocked)}>
      {Icon && (
        <span className="provider-select__icon">
          <Icon size={20} />
        </span>
      )}
      <span className="provider-select__text">
        <span className="provider-name-line">
          <span className="provider-select__name">{m.name}</span>
          {m.vendor ? (
            <span className="powered-by">
              <Trans i18nKey="providers.poweredBy" values={{ name: m.vendor }} components={{ brand: <span className="powered-by-vendor" /> }} />
            </span>
          ) : null}
          {m.note && <span className="powered-by">{m.note}</span>}
          {m.usedKey && <bdi className="key-mask">{m.usedKey}</bdi>}
          {m.recommended && recommendedLabel && <em className="provider-recommended">{recommendedLabel}</em>}
          {m.retiring && <em className="provider-retiring">{m.retiring}</em>}
          {m.blocked ? <em className="provider-blocked">{m.blocked}</em> : m.needs && <em className="provider-needs">{m.needs}</em>}
        </span>
        {m.description && <span className="provider-select__description">{m.description}</span>}
      </span>
    </option>
  );
}
