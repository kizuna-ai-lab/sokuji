// The desktop tour's "how the other side hears you" step names the virtual microphone as meeting apps list it and
// names Google Meet beside Teams and Zoom; the face-to-face scenario sends video calls to the two-way one. A user on
// Google Meet followed the guide without picking Sokuji's microphone, and another picked face-to-face for a call.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const LOCALES = join(__dirname);
const codes = readdirSync(LOCALES).filter((name) => statSync(join(LOCALES, name)).isDirectory()).sort();
const read = (code: string) => JSON.parse(readFileSync(join(LOCALES, code, 'translation.json'), 'utf8'));
const routing = (code: string) => read(code).tour.steps['output-routing'];
const scenarios = (code: string) => read(code).setup.scenarios;

describe('meeting app copy, in every interface language', () => {
  it('covers the 30 interface languages', () => {
    expect(codes).toHaveLength(30);
  });

  it.each(codes)('%s: the Windows and macOS step names both virtual microphones and Google Meet', (code) => {
    const text: string = routing(code).content_electronOther;
    expect(text).toContain('CABLE Output (VB-Audio Virtual Cable)');
    expect(text).toContain('SokujiVirtualAudio');
    expect(text).toContain('Google Meet');
    expect(text).not.toMatch(/VB-Cable\)/); // the old "you need a virtual audio cable (for example VB-Cable)"
  });

  it.each(codes)('%s: the Linux step names Sokuji_Virtual_Mic and Google Meet', (code) => {
    const text: string = routing(code).content_electronLinux;
    expect(text).toContain('Sokuji_Virtual_Mic');
    expect(text).toContain('Google Meet');
  });

  it.each(codes)('%s: face-to-face sends video calls to the two-way conversation, by its own name', (code) => {
    const s = scenarios(code);
    expect(s['face-to-face-voice'].desc).toContain(s['two-way-voice'].title);
  });

  it.each(codes.filter((c) => c !== 'en'))('%s: is translated, not left in English', (code) => {
    expect(routing(code).content_electronOther).not.toBe(routing('en').content_electronOther);
    expect(routing(code).content_electronLinux).not.toBe(routing('en').content_electronLinux);
    expect(scenarios(code)['face-to-face-voice'].desc).not.toBe(scenarios('en')['face-to-face-voice'].desc);
  });
});
