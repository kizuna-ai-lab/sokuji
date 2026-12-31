// src/lib/textModel/optimizeTypes.ts
//
// Types of post-translation polish shared with the run contract, kept free of prompt and session imports so the
// run contract never closes an import cycle through `prompt.ts`.

import type { ReasoningAsk, TextModelTransport } from './client';
import type { TextModelService } from './service';

/** One sentence to polish, as data: for a service that writes the prompt itself (Kizuna AI). */
export interface OptimizeRequest {
  source: string;
  target: string;
  /** The user's instruction, or the default one. */
  instruction: string;
  background: string;
  terms: string[];
  /** [written, translation]. */
  translations: Array<[string, string]>;
  heard: string;
  text: string;
}

/** Kizuna AI as a run's optimizer: it chooses the model and holds the key. */
export interface HostedOptimizeTarget {
  polish(request: OptimizeRequest, signal: AbortSignal): Promise<string>;
}

/** Who polishes a run's translations. */
export type OptimizeTarget = TextModelOptimizeTarget | HostedOptimizeTarget;

/** Model and credentials of one run's optimizer, resolved once at Start. */
export interface TextModelOptimizeTarget {
  service: TextModelService;
  model: string;
  reasoning: Exclude<ReasoningAsk, 'default'>;
  maxTokens: number;
  temperature?: number;
  baseUrl?: string;
  apiKey?: string;
  /** Provider whose entry and account resolve the target, for naming the recipient in settings. */
  providerId?: string;
  /** Test seam; absent, the client's own transport for the service. */
  transport?: TextModelTransport;
}
