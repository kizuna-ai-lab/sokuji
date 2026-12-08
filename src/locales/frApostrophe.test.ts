// The French file writes its apostrophes curly (’) in the screens the session page brought; these strings must too.
import { describe, it, expect } from 'vitest';
import fr from './fr/translation.json';

const strings: Array<[string, string]> = [
  ['notices.lineup_face_to_face_transcribing_only', fr.notices.lineup_face_to_face_transcribing_only],
  ['settingsPage.audio.flow.switchOtherHears', fr.settingsPage.audio.flow.switchOtherHears],
  ['settingsPage.audio.flow.switchIHear', fr.settingsPage.audio.flow.switchIHear],
  ['settingsPage.audio.flow.groupTheirs', fr.settingsPage.audio.flow.groupTheirs],
  ['settingsPage.flow.changeTheirAudio', (fr.settingsPage as unknown as { flow: { changeTheirAudio: string } }).flow.changeTheirAudio],
];

describe('fr apostrophes on the session page strings', () => {
  it.each(strings)('%s uses ’', (_key, value) => {
    expect(value).not.toContain("'");
    expect(value).toContain('’');
  });
});
