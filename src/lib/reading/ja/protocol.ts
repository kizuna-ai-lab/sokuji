import type { JaToken } from './furigana';

export type ToReadingWorker =
  | { type: 'init'; model: ArrayBuffer }
  | { type: 'tokenize'; id: number; text: string };

export type FromReadingWorker =
  | { type: 'ready' }
  | { type: 'failed'; message: string }
  | { type: 'tokens'; id: number; tokens: JaToken[] | null };
