import { describe, expect, it } from 'vitest';
import { resolveAppearance, normalizeAppearance } from '../src/shared/appearance';
import { firstStepsOf } from '../src/shared/chat';
import { normalizeState } from '../src/shared/state';
import { hearModelOf, normalizeVoice, packOfHear, resolveVoice, speechLanguage, VOICE_DEFAULTS, type SpeechLanguage } from '../src/shared/voice';

describe('the settings of the voice', () => {
  it('fall back one by one', () => {
    expect(normalizeVoice({ hearModel: 'parakeet-redux', speaker: 'f9', mode: 'free', speed: 3, pauseMs: 800, talkKey: 'F5', more: 1 })).toEqual({ hearModel: 'parakeet-redux', mode: 'free', pauseMs: 800 });
    for (const nothing of [undefined, null, 5, [], {}, { speaker: 'x' }]) expect(normalizeVoice(nothing)).toBeUndefined();
  });

  it('keep a microphone with an id, and its name as far as it goes', () => {
    expect(normalizeVoice({ microphone: { id: 'a', label: 'b'.repeat(200), more: 1 } })).toEqual({ microphone: { id: 'a', label: 'b'.repeat(120) } });
    for (const microphone of [{ id: '', label: 'b' }, { id: 'a'.repeat(201), label: 'b' }, { label: 'b' }, 'a']) expect(normalizeVoice({ microphone })).toBeUndefined();
  });

  it('have the defaults for what is not there', () => {
    expect(resolveVoice(undefined)).toEqual(VOICE_DEFAULTS);
    expect(normalizeVoice({ hearModel: 'quick' })).toEqual({ hearModel: 'quick' });
    // As in Rust (`the_small_model_has_other_files_for_other_languages_and_is_the_first_choice_for_polish`).
    const of = (language: SpeechLanguage, languages: string[] = []) => [hearModelOf(undefined, language, { languages }), packOfHear('quick', language, { languages })];
    expect([of('pl', ['de-DE']), of('auto', ['uk', 'pl-PL', 'en-US'])]).toEqual([['quick', 'quick-pl'], ['quick', 'quick-pl']]);
    expect([of('en', ['pl-PL']), of('auto')]).toEqual([['parakeet-ultra', 'quick-en'], ['parakeet-ultra', 'quick-en']]);
    expect((['es', 'pt', 'de', 'fr'] as const).map((language) => of(language)[1])).toEqual(['quick-es-pt', 'quick-es-pt', 'quick-de-fr', 'quick-de-fr']);
    expect(packOfHear('parakeet-redux', 'pl')).toBe('parakeet-redux');
    expect(resolveVoice({ speed: 1.5, microphone: { id: 'a', label: 'b' } })).toEqual({ ...VOICE_DEFAULTS, speed: 1.5, microphone: { id: 'a', label: 'b' } });
  });

  it('keep a language of ours, or that the model finds out by itself', () => {
    expect(['auto', 'pl', 'pt', 'uk', 'PL', 5].map((language) => normalizeVoice({ language })?.language)).toEqual(['auto', 'pl', 'pt', undefined, undefined, undefined]);
    expect('language' in resolveVoice({})).toBe(false);
  });

  it('are saved with the state', () => {
    const saved = (settings: object) => normalizeState({ version: 1, projects: [], settings }, 'win32')!.settings;
    expect(saved({ voice: { speaker: 'm2', speed: 9 } }).voice).toEqual({ speaker: 'm2' });
    expect('voice' in saved({})).toBe(false);
  });

  it('survive a save of 1.2.8, which spreads the settings it does not know', () => {
    const voice = { speaker: 'm2', mode: 'free' };
    // As `normalize_settings` of v1.2.8 does: everything saved first, its own fields over it.
    const by128 = { ...{ voice, appearance: { theme: 'dark', startAnimation: false } }, language: 'pl', fontSize: 14 };
    expect(normalizeState({ version: 1, projects: [], settings: by128 }, 'win32')!.settings.voice).toEqual(voice);
  });
});

describe('the language the user speaks', () => {
  const of = (languages?: string[], navigator: string[] = ['en-US']) => speechLanguage(undefined, { languages }, navigator);

  it('is the one they chose', () => {
    expect(speechLanguage({ language: 'de' }, { languages: ['pl'] }, ['fr'])).toBe('de');
    expect(speechLanguage({ language: 'auto' }, { languages: ['pl'] }, ['fr'])).toBe('auto');
  });

  it('is else the first of Windows that is one of ours, whatever the app speaks', () => {
    expect(of(['pl'])).toBe('pl');
    expect(of(['uk', 'pl'])).toBe('pl');
    expect(of(['en-GB', 'pl-PL'])).toBe('en');
    // The region stands last in the list.
    expect(of(['uk', 'de-AT'])).toBe('de');
    expect(of(['uk', 'cs-CZ'])).toBe('auto');
  });

  it('without the list of Windows counts only the first of the browser, which adds English by itself', () => {
    for (const status of [undefined, null, {}, { languages: [] }]) {
      expect(speechLanguage({}, status, ['pt-BR', 'en'])).toBe('pt');
      expect(speechLanguage({}, status, ['uk', 'en-US', 'en'])).toBe('auto');
      expect(speechLanguage({}, status, [])).toBe('auto');
    }
  });
});

describe('the switches for what moves and for the first steps', () => {
  it('are on until they are turned off', () => {
    expect(normalizeAppearance({ startAnimation: true, movingFaces: false })).toEqual({ movingFaces: false });
    expect(resolveAppearance(undefined)).toMatchObject({ startAnimation: true, movingFaces: true });
    expect(resolveAppearance({ startAnimation: false })).toMatchObject({ startAnimation: false, movingFaces: true });
    expect([undefined, {}, { firstSteps: true }, { firstSteps: false }].map((agentMode) => firstStepsOf({ agentMode }))).toEqual([true, true, true, false]);
  });
});
