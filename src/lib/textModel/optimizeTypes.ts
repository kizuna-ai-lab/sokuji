// src/lib/textModel/optimizeTypes.ts
//
// Types of post-translation polish shared with the run contract, kept free of prompt and session imports so the
// run contract never closes an import cycle through `prompt.ts`.

import type { ReasoningAsk, TextModelTransport } from './client';
import type { TextModelService } from './service';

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
