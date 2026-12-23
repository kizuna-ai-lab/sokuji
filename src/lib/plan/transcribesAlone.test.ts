import { describe, expect, it } from 'vitest';
import { RELEASED } from '../../providers/registry';
import { transcribesAlone, transcriptionAloneUnit } from './transcribesAlone';

const provider = (id: string) => RELEASED.find((p) => p.id === id)!;

describe('transcribesAlone', () => {
  it.each(['soniox', 'kizunaai_soniox', 'local_inference', 'local_native', 'gemini_transcribe'])('%s transcribes alone', (id) => expect(transcribesAlone(provider(id))).toBe(true));
  it.each(['kizunaai_qwen', 'openai', 'gemini', 'qwen_livetranslate', 'palabraai', 'volcengine_ast2'])('%s does not', (id) => expect(transcribesAlone(provider(id))).toBe(false));

  it('gives the unit that occupies the transcription alone, under the settings it is asked with', () => {
    const soniox = provider('soniox');
    const unit = transcriptionAloneUnit(soniox, soniox.settings.defaults);
    expect(unit?.occupies(soniox.settings.defaults, new Set(['transcription']))).toEqual(['transcription']);
  });
});
