import { describe, expect, it } from 'vitest';
import { defaultState } from '../src/shared/state';
import { SOUND_MAX_BYTES } from '../src/shared/sound';
import { isPackChosen, readSoundPack, withSoundPack, type PackFile } from '../src/shared/soundPack';

const FOLDER = 'C:\\Users\\ala\\.config\\dding-dong\\packs\\moja';
const file = (name: string, patch: Partial<PackFile> = {}): PackFile => ({ name, path: `${FOLDER}\\${name}`, kind: 'file', size: 100, ...patch });
const FILES = ['manifest.json', 'complete.wav', 'error.wav', 'input-required.wav', 'session-start.wav'].map((name) => file(name));
const manifest = (events: unknown, patch: object = {}) => JSON.stringify({ name: 'moja', displayName: 'Moja paczka', events, ...patch });
const ALL = { 'task.complete': { files: ['complete.wav'] }, 'task.error': { files: ['error.wav'] }, 'input.required': { files: ['input-required.wav'] }, 'session.start': { files: ['session-start.wav'] } };

describe('readSoundPack', () => {
  it('gives each event of an agent the file the pack has for it', () => {
    expect(readSoundPack(FOLDER, manifest(ALL), FILES)).toEqual({
      folder: FOLDER, name: 'Moja paczka',
      sounds: { done: `${FOLDER}\\complete.wav`, attention: `${FOLDER}\\input-required.wav`, error: `${FOLDER}\\error.wav` },
    });
  });

  it('takes a name without a list, the first file of a list that is there, and a name in other letters', () => {
    const pack = readSoundPack(FOLDER, manifest({ 'task.complete': 'Complete.WAV', 'task.error': { files: ['gone.wav', 'error.wav'] } }), FILES);
    expect(pack?.sounds).toEqual({ done: `${FOLDER}\\complete.wav`, error: `${FOLDER}\\error.wav` });
  });

  it('has the name of its folder when it says none', () => {
    for (const patch of [{ displayName: undefined, name: undefined }, { displayName: '  ', name: 7 }]) expect(readSoundPack(FOLDER, manifest(ALL, patch), FILES)?.name).toBe('moja');
    expect(readSoundPack(FOLDER, `\ufeff${manifest(ALL, { displayName: '' })}`, FILES)?.name).toBe('moja');
  });

  it('leaves out what unimux could not play', () => {
    const files = [file('complete.wav', { size: SOUND_MAX_BYTES + 1 }), file('error.wav', { size: 0 }), file('input-required.wav', { kind: 'symlink' }), file('a.exe'), file('ok.mp3')];
    expect(readSoundPack(FOLDER, manifest({ ...ALL, 'task.error': { files: ['error.wav', '..\\x.wav', 'a.exe', 'ok.mp3'] } }), files)?.sounds).toEqual({ error: `${FOLDER}\\ok.mp3` });
  });

  it('is no pack without a sound for an agent, or when the file is broken', () => {
    for (const text of ['', '{', 'null', '[]', '{}', manifest(null), manifest([]), manifest({ 'session.start': { files: ['session-start.wav'] } }), manifest({ 'task.complete': { files: 'complete.wav' }, 'task.error': 3 })]) {
      expect(readSoundPack(FOLDER, text, FILES), text).toBeNull();
    }
  });
});

describe('a pack in the settings', () => {
  const { events } = defaultState('win32').settings.alerts;
  const pack = readSoundPack(FOLDER, manifest(ALL), FILES)!;

  it('sets the sounds it has and nothing else', () => {
    const quiet = { ...events, error: { notify: false, sound: { kind: 'off' as const } } };
    const { error: _, ...sounds } = pack.sounds;
    expect(withSoundPack(quiet, { ...pack, sounds })).toEqual({
      done: { ...events.done, sound: { kind: 'file', path: pack.sounds.done } },
      attention: { ...events.attention, sound: { kind: 'file', path: pack.sounds.attention } },
      error: quiet.error,
    });
  });

  it('is the chosen one as long as every event has its sound', () => {
    const chosen = withSoundPack(events, pack);
    expect([isPackChosen(pack, events), isPackChosen(pack, chosen)]).toEqual([false, true]);
    expect(isPackChosen(pack, { ...chosen, done: { notify: true, sound: { kind: 'system' } } })).toBe(false);
  });
});
