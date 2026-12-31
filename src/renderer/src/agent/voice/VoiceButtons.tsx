/** The buttons of the composer that listen, a conversation and dictation, and the line of the first download. */
import { useEffect, useState, type ReactNode } from 'react';
import type { VoiceUse } from '../../../../shared/voice';
import { useFeature } from '../../features';
import { useI18n } from '../../i18n';
import { TWICE_MS } from '../../twice';
import { Button } from '../../ui/Button';
import { IconButton } from '../../ui/IconButton';
import { Meter } from '../../ui/Meter';
import { Spinner } from '../../ui/Spinner';
import { chatHost } from '../chatHost';
import { PAGE_DRAFT, useComposerContent } from '../composerContent';
import { composerFieldOf } from '../composerField';
import { isJustSent } from '../sendMessage';
import { useThread } from '../threadIndex';
import { useDictation } from './dictationState';
import { cancelPrepare } from './prepare';
import { finishDictation, startDictation, useVoice } from './start';
import { useVoiceLoad } from './voiceLoad';
import { isComing, useVoicePacks } from './voiceStatus';
import './voiceApp.css';

export interface VoiceButtonsProps {
  /** The key of the composer. */
  id: string;
  /** Nothing is written: only then a conversation can begin. */
  isEmpty: boolean;
  /** Stands before the two buttons. */
  children?: ReactNode;
}

/** Models that are on the disk are loaded in less than this: no line for them. */
const LINE_AFTER_MS = 500;

function VoiceDownload({ id, use }: { id: string; use: VoiceUse }) {
  const { tr, language } = useI18n();
  const { isLoading, part, words, said } = useVoiceLoad(use);
  return (
    <div className="voice-load" data-testid="voice-load">
      {!isLoading && <Spinner />}
      <span className="voice-load__words">{words}</span>
      {isLoading && <span className="voice-load__short" aria-hidden="true">{new Intl.NumberFormat(language, { style: 'percent' }).format(part)}</span>}
      {isLoading && <Meter className="voice-load__meter" size="sm" value={100 * part} label={tr('Pobierz głos')} />}
      <span className="sr-only" role="status">{said}</span>
      <Button
        variant="ghost" size="md" testId="voice-load-cancel"
        onClick={() => {
          cancelPrepare();
          composerFieldOf(id)?.focus();
        }}
      >
        {tr('Anuluj')}
      </Button>
    </div>
  );
}

type Act = 'begin' | 'end' | 'dictate' | 'insert';
let last: { act: Act; at: number } | null = null;

/** What a button does. The second click of two is not about what the button became meanwhile. */
const once = (act: Act, run: () => void) => (): void => {
  const now = performance.now();
  if (last && last.act !== act && now - last.at < TWICE_MS && isSameButton(last.act, act)) return;
  last = { act, at: now };
  run();
};
const isTalkAct = (act: Act): boolean => act === 'begin' || act === 'end';
const isSameButton = (a: Act, b: Act): boolean => isTalkAct(a) === isTalkAct(b);

/** What one waits for stands before the buttons, which keep their places in every state: one that can do nothing now is disabled. */
function Buttons({ id, isEmpty, children }: VoiceButtonsProps) {
  const { tr } = useI18n();
  const { starting = false, due = false } = useComposerContent(id);
  const isGroup = useThread(id)?.channelId !== undefined;
  const talk = useVoice((voice) => voice.talk);
  const isDictated = useVoice((voice) => voice.dictation === id);
  const isRecording = useDictation((st) => st.phase === 'recording');
  const use = useVoice(({ loading }) => (loading?.key === id ? loading.use : null));
  const isComingNow = useVoicePacks().some(isComing);
  const [isLate, setIsLate] = useState(false);
  useEffect(() => {
    setIsLate(false);
    if (use === null) return undefined;
    const timer = setTimeout(() => setIsLate(true), LINE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [use]);
  // The line stays until the end: between the last file and the models it would be gone for a moment.
  useEffect(() => { if (use !== null && isComingNow) setIsLate(true); }, [use, isComingNow]);
  const line = use !== null && (isLate || isComingNow) ? use : null;
  const isTalkHere = talk === id;
  const isOff = use !== null || starting || due || talk !== null;
  const { isSmall, startTalk, endTalk } = chatHost();
  /** Not on the second click of two on the button that sent, whose place this one may have taken. */
  const begin = (run: (key: string) => void) => (): void => { if (!isJustSent()) run(id); };
  return (
    <>
      {line !== null && <VoiceDownload id={id} use={line} />}
      {children}
      {/* What is written on the page of all threads goes away with it: there is nobody to talk to. */}
      {startTalk && !isGroup && id !== PAGE_DRAFT && (
        <IconButton
          icon="audio-lines" label={tr(isTalkHere ? 'Zakończ rozmowę' : 'Rozpocznij rozmowę głosową')} pressed={isTalkHere}
          disabled={!isTalkHere && (isOff || isDictated || !isEmpty)} className="voice-talk" testId="voice-talk"
          onClick={isTalkHere ? once('end', () => endTalk?.()) : once('begin', begin(startTalk))}
        />
      )}
      {isDictated ? (
        <IconButton key="mic" icon="check" label={tr('Wstaw tekst')} disabled={!isRecording} testId="voice-insert" onClick={once('insert', () => void finishDictation(id, 'write'))} />
      ) : (
        <IconButton
          key="mic" icon="mic" label={tr(talk !== null ? 'Najpierw zakończ rozmowę głosową.' : 'Dyktuj')} disabled={isOff} aria-keyshortcuts={isSmall ? undefined : 'Control+Shift+Y'}
          testId="voice-dictate" onClick={once('dictate', begin(startDictation))}
        />
      )}
    </>
  );
}

export function VoiceButtons(props: VoiceButtonsProps) {
  return useFeature('voice') ? <Buttons {...props} /> : props.children;
}
