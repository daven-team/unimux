/** The bar of a spoken conversation: whose it is, what goes on, and how to speak, to stop and to end it. */
import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { SPEEDS, type TalkMode, type VoiceSettings, resolveVoice } from '../../../../shared/voice';
import { canStop, phaseOf, secondsLeft, type TalkState } from '../../../../shared/voiceTalk';
import { updateSettings } from '../../../../shared/state';
import { useI18n } from '../../i18n';
import { getS, setUi, update, useStore } from '../../store';
import { Button } from '../../ui/Button';
import { openMenuAt } from '../../ui/ContextMenu';
import { cx } from '../../ui/cx';
import { IconButton } from '../../ui/IconButton';
import { Kbd } from '../../ui/Kbd';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { AgentAvatar } from '../AgentAvatar';
import { openDraft, openThread } from '../agentUi';
import { isDraftKey } from '../composerContent';
import { composerField } from '../composerField';
import { getThread } from '../threadIndex';
import { useAgent } from '../useAgent';
import { conversation, endTalk } from './talk';
import { useTalk } from './talkState';
import { faultKey, hintWords, stateWords } from './talkWords';
import '../../ui/Popover.css';
import './voiceTalk.css';

const change = (part: Partial<VoiceSettings>): void => update((st) => updateSettings(st, { voice: { ...st.settings.voice, ...part } }));

function Waveform() {
  const levels = useTalk((st) => st.levels);
  return (
    <svg className="voice-bar__wave" viewBox={`0 0 ${levels.length * 4 - 2} 16`} aria-hidden="true">
      {levels.map((level, i) => {
        const height = 2 + 14 * level;
        return <rect key={i} x={i * 4} y={(16 - height) / 2} width="2" height={height} rx="1" />;
      })}
    </svg>
  );
}

/** Speaks while it is held, with the pointer or with Space and Enter, and says what goes on meanwhile. */
function HoldButton({ state }: { state: TalkState }) {
  const { tr } = useI18n();
  const hotkey = useTalk((st) => st.hotkey);
  const button = useRef<HTMLButtonElement>(null);
  const phase = phaseOf(state);
  const isOff = phase === 'opening' || phase === 'stopped';
  const isDown = phase === 'hearing';
  const isLive = isDown && state.isLive;
  const isHeld = useRef(false);
  const press = (is: boolean): void => {
    if (is === isHeld.current || is && isOff) return;
    isHeld.current = is;
    conversation()?.press(is);
  };
  // The button that began the conversation is gone, and the focus with it.
  useEffect(() => {
    if (document.activeElement === document.body) button.current?.focus({ preventScroll: true });
    return () => press(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const isKey = ({ key }: KeyboardEvent): boolean => key === ' ' || key === 'Enter';
  return (
    <Button
      ref={button} icon={isLive ? undefined : 'mic'} className={cx('voice-bar__speak', isDown && 'is-down')} testId="voice-hold"
      aria-label={tr('Przytrzymaj i mów')} aria-disabled={isOff} aria-pressed={isDown} aria-keyshortcuts={hotkey?.replace('Ctrl', 'Control')}
      onPointerDown={(e: PointerEvent<HTMLButtonElement>) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        press(true);
      }}
      onPointerUp={() => press(false)}
      onLostPointerCapture={() => press(false)}
      onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => {
        if (!isKey(e)) return;
        e.preventDefault();
        if (!e.repeat) press(true);
      }}
      onKeyUp={(e: KeyboardEvent<HTMLButtonElement>) => {
        if (!isKey(e)) return;
        e.preventDefault();
        press(false);
      }}
      onBlur={() => press(false)}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className="voice-bar__now">
        {isLive && <Waveform />}
        {tr(stateWords(state) ?? 'Przytrzymaj i mów')}
        {phase === 'ready' && hotkey && <Kbd combo={hotkey} className="voice-bar__key" />}
      </span>
    </Button>
  );
}

function Notice({ state }: { state: TalkState }) {
  const { tr } = useI18n();
  const microphone = useTalk((st) => st.microphone);
  const seconds = secondsLeft(state);
  const { fault, hint } = state;
  const words = hint && hintWords(hint, microphone);
  const text = fault ? tr(faultKey(fault)) : seconds !== null ? tr('Nagranie zatrzyma się za {seconds} s', { seconds }) : words ? tr(words.key, words.params) : '';
  return (
    <>
      {/* The seconds are for the eye: a screen reader would say every one of them. */}
      <span className="sr-only" role={fault ? 'alert' : 'status'}>{seconds === null && text}</span>
      {text && (
        <div className="voice-bar__notice" data-testid="voice-notice">
          <span aria-hidden={seconds === null || undefined}>{text}</span>
          {fault === 'micDenied' && <Button size="sm" testId="voice-settings" onClick={() => void window.mc.voice.openMicrophoneSettings()}>{tr('Otwórz ustawienia')}</Button>}
          {fault && fault !== 'noEngine' && <Button size="sm" testId="voice-retry" onClick={() => conversation()?.dispatch({ type: 'retry' })}>{tr('Spróbuj ponownie')}</Button>}
        </div>
      )}
    </>
  );
}

function openChatOf(): void {
  const { key, agentRef, projectId } = useTalk.getState();
  if (key === null) return;
  setUi({ settingsActive: false });
  if (isDraftKey(key)) openDraft(agentRef, projectId);
  else openThread(key);
}

export function VoiceBar() {
  const { tr, language } = useI18n();
  const chat = useTalk((st) => st.key);
  const state = useTalk((st) => st.state);
  const agentRef = useTalk((st) => st.agentRef);
  const agent = useAgent(agentRef, getThread(chat ?? '')?.provider);
  const speed = useStore((st) => resolveVoice(st.s.settings.voice).speed);
  if (!state) return null;
  const phase = phaseOf(state);
  const isHold = state.mode === 'hold';
  const key = stateWords(state);
  const words = key ? tr(key) : agent.name;
  const times = (value: number): string => `${new Intl.NumberFormat(language).format(value)}x`;
  const dispatch = conversation()?.dispatch;
  const pickSpeed = (at: HTMLElement): void => openMenuAt(at, [
    { header: tr('Szybkość czytania') },
    ...SPEEDS.map((value) => ({ id: `speed-${value}`, label: times(value), checked: value === resolveVoice(getS().settings.voice).speed, onSelect: () => change({ speed: value }) })),
  ]);
  return (
    <section className="ui-popover voice-bar" aria-label={tr('Rozmowa: {name}', { name: agent.name })} data-testid="voice-bar" data-state={phase}>
      <div className="voice-bar__row">
        <IconButton icon={<AgentAvatar agent={agent} size="live" />} size="lg" label={`${agent.name} - ${tr('Otwórz czat')}`} testId="voice-chat" onClick={openChatOf} />
        <span className="sr-only" role="status" data-testid="voice-state">{words}</span>
        {phase === 'needsYou' ? (
          <Button icon="hand" className="voice-bar__speak" title={tr('Otwórz czat')} testId="voice-needs-you" onClick={openChatOf}>{words}</Button>
        ) : isHold ? <HoldButton state={state} /> : (
          <>
            <span className="voice-bar__now voice-bar__state" title={words} aria-hidden="true">
              {phase === 'hearing' && <Waveform />}
              <span className="voice-bar__words">{words}</span>
            </span>
            <IconButton
              icon={state.isMuted ? 'mic-off' : 'mic'} label={tr(state.isMuted ? 'Włącz mikrofon' : 'Wycisz mikrofon')} disabled={state.fault !== null} testId="voice-mute"
              onClick={() => dispatch?.({ type: 'mute', isMuted: !state.isMuted })}
            />
          </>
        )}
        <SegmentedControl<TalkMode>
          value={state.mode} ariaLabel={tr('Sposób mówienia')} testId="voice-mode"
          options={[{ value: 'hold', label: tr('Przytrzymuję'), testId: 'voice-mode-hold' }, { value: 'free', label: tr('Ciągle'), testId: 'voice-mode-free' }]}
          onChange={(mode) => change({ mode })}
        />
        <Button variant="ghost" className="voice-bar__speed" aria-haspopup="menu" aria-label={`${tr('Szybkość czytania')}: ${times(speed)}`} title={tr('Szybkość czytania')} testId="voice-speed" onClick={(e) => pickSpeed(e.currentTarget)}>{times(speed)}</Button>
        <IconButton icon="stop" label={tr(state.isReading ? 'Przestań czytać' : 'Zatrzymaj')} disabled={!canStop(state)} testId="voice-stop" onClick={() => dispatch?.({ type: 'stop' })} />
        <IconButton
          icon="close" label={tr('Zakończ rozmowę')} testId="voice-end"
          onClick={() => {
            endTalk();
            composerField()?.focus();
          }}
        />
      </div>
      <Notice state={state} />
    </section>
  );
}
