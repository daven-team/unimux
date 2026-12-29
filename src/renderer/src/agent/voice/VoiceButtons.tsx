/** The buttons of the composer that listen: a conversation and dictation, or the line of the first download in their place. */
import { useEffect, useState, type ReactNode } from 'react';
import type { VoiceUse } from '../../../../shared/voice';
import { useFeature } from '../../features';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { IconButton } from '../../ui/IconButton';
import { Meter } from '../../ui/Meter';
import { Spinner } from '../../ui/Spinner';
import { chatHost } from '../chatHost';
import { useComposerContent } from '../composerContent';
import { composerFieldOf } from '../composerField';
import { isJustSent } from '../sendMessage';
import { useThread } from '../threadIndex';
import { cancelPrepare } from './prepare';
import { startDictation, useVoice } from './start';
import { useVoiceLoad } from './voiceLoad';
import { isComing, useVoicePacks } from './voiceStatus';
import './voiceApp.css';

export interface VoiceButtonsProps {
  /** The key of the composer. */
  id: string;
  /** Nothing is written: only then a conversation is offered. */
  isEmpty: boolean;
  /** Stands before the microphone. The conversation comes and goes on the other side of it, so nothing here moves under the pointer. */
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

function Buttons({ id, isEmpty, children }: VoiceButtonsProps) {
  const { tr } = useI18n();
  const { starting = false, due = false } = useComposerContent(id);
  const isGroup = useThread(id)?.channelId !== undefined;
  const isTalking = useVoice((voice) => voice.talk !== null);
  const use = useVoice(({ loading }) => (loading?.key === id ? loading.use : null));
  const isComingNow = useVoicePacks().some(isComing);
  const [isLate, setIsLate] = useState(false);
  useEffect(() => {
    setIsLate(false);
    if (use === null) return undefined;
    const timer = setTimeout(() => setIsLate(true), LINE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [use]);
  // The line stays until the end: between the last file and the models the buttons would be back for a moment.
  useEffect(() => { if (use !== null && isComingNow) setIsLate(true); }, [use, isComingNow]);
  const line = use !== null && (isLate || isComingNow) ? use : null;
  const isOff = use !== null || starting || due;
  const { startTalk } = chatHost();
  /** Not on the second click of two on the button that sent, which stood here a moment ago. */
  const press = (begin: (key: string) => void) => () => { if (!isJustSent()) begin(id); };
  return (
    <>
      {line === null && startTalk && isEmpty && !isGroup && !isTalking && (
        <IconButton icon="audio-lines" label={tr('Rozpocznij rozmowę głosową')} disabled={isOff} className="voice-talk" testId="voice-talk" onClick={press(startTalk)} />
      )}
      {children}
      {line !== null ? <VoiceDownload id={id} use={line} /> : (
        <IconButton
          icon="mic" label={tr(isTalking ? 'Najpierw zakończ rozmowę głosową.' : 'Dyktuj')} disabled={isOff || isTalking} aria-keyshortcuts={chatHost().isSmall ? undefined : 'Control+Shift+Y'}
          testId="voice-dictate" onClick={press(startDictation)}
        />
      )}
    </>
  );
}

export function VoiceButtons(props: VoiceButtonsProps) {
  return useFeature('voice') ? <Buttons {...props} /> : props.children;
}
