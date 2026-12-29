/** The bar of a spoken conversation: what goes on, and how to speak, to stop and to end it. In its chat it is a line over the message
 *  field; on every other page a small pill that also says whose it is, and says what is wrong in the place of what goes on. */
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { SPEEDS, type TalkMode, type VoiceSettings, resolveVoice } from '../../../../shared/voice';
import { canStop, phaseOf, secondsLeft, type TalkState } from '../../../../shared/voiceTalk';
import { updateSettings } from '../../../../shared/state';
import { useI18n } from '../../i18n';
import { getS, setUi, update, useStore } from '../../store';
import { Button } from '../../ui/Button';
import { Clip } from '../../ui/Clip';
import { openMenuAt } from '../../ui/ContextMenu';
import { cx } from '../../ui/cx';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import { Kbd } from '../../ui/Kbd';
import { SegmentedControl } from '../../ui/SegmentedControl';
import type { MenuItem } from '../../ui/types';
import { setAppMode } from '../../shell/appModeActions';
import { AgentAvatar } from '../AgentAvatar';
import { openDraft, openThread } from '../agentUi';
import { chatHost } from '../chatHost';
import { isDraftKey } from '../composerContent';
import { composerField } from '../composerField';
import { focusComposer } from '../focusComposer';
import { getThread } from '../threadIndex';
import { useAgent } from '../useAgent';
import { isBarMoving, useBarPlace } from './barPlace';
import { conversation, endTalk } from './conversation';
import { useTalk } from './talkState';
import { faultKey, hintWords, stateWords } from './talkWords';
import '../../ui/Card.css';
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

/** Speaks while it is held, with the pointer or with Space and Enter, and says what goes on meanwhile. `note`: said in the place of that. */
function HoldButton({ state, note, isSmall }: { state: TalkState; note: string; isSmall: boolean }) {
  const { tr } = useI18n();
  const hotkey = useTalk((st) => st.hotkey);
  const button = useRef<HTMLButtonElement>(null);
  const phase = phaseOf(state);
  const isOff = phase === 'opening' || phase === 'stopped';
  const isDown = phase === 'hearing';
  const isLive = isDown && state.isLive;
  const isHeld = useRef(false);
  const pointer = useRef<number | null>(null);
  const press = (is: boolean): void => {
    if (is === isHeld.current || is && isOff) return;
    isHeld.current = is;
    conversation()?.press(is);
  };
  const hold = (): void => {
    if (pointer.current !== null) button.current?.setPointerCapture?.(pointer.current);
  };
  const release = (): void => {
    pointer.current = null;
    press(false);
  };
  // The button that began the conversation is gone, and the focus with it.
  useEffect(() => {
    if (document.activeElement === document.body) button.current?.focus({ preventScroll: true });
    return () => press(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A bar that goes to another place loses the pointer that holds it.
  useLayoutEffect(() => { hold(); }, [isSmall]);
  const isKey = ({ key }: KeyboardEvent): boolean => key === ' ' || key === 'Enter';
  return (
    <Button
      ref={button} size={isSmall ? 'sm' : 'md'} icon={isLive ? undefined : 'mic'} className={cx('voice-bar__speak', isDown && 'is-down')} testId="voice-hold"
      title={note || (isSmall && hotkey ? `${tr('Przytrzymaj i mów')} (${hotkey})` : undefined)}
      aria-label={tr('Przytrzymaj i mów')} aria-disabled={isOff} aria-pressed={isDown} aria-keyshortcuts={hotkey?.replace('Ctrl', 'Control')}
      onPointerDown={(e: PointerEvent<HTMLButtonElement>) => {
        if (e.button !== 0) return;
        pointer.current = e.pointerId;
        hold();
        press(true);
      }}
      onPointerUp={release}
      onLostPointerCapture={(e: PointerEvent<HTMLButtonElement>) => {
        if (e.buttons === 0) release();
        else hold();
      }}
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
      // A pointer holds it wherever the focus goes.
      onBlur={() => { if (!isBarMoving() && pointer.current === null) press(false); }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className="voice-bar__now">
        {isLive && <Waveform />}
        {note ? <span className="voice-bar__note" data-testid="voice-notice">{note}</span> : <span className="voice-bar__words">{tr(stateWords(state) ?? 'Przytrzymaj i mów')}</span>}
        {phase === 'ready' && hotkey && !isSmall && <Kbd combo={hotkey} className="voice-bar__key" />}
      </span>
    </Button>
  );
}

/** What went wrong, or what the user should know; '' when there is nothing to say. */
function useNote(state: TalkState): string {
  const { tr } = useI18n();
  const microphone = useTalk((st) => st.microphone);
  const seconds = secondsLeft(state);
  if (state.fault) return tr(faultKey(state.fault));
  if (seconds !== null) return tr('Nagranie zatrzyma się za {seconds} s', { seconds });
  const words = state.hint && hintWords(state.hint, microphone);
  return words ? tr(words.key, words.params) : '';
}

function openChatOf(): void {
  const { key, agentRef, projectId } = useTalk.getState();
  if (key === null) return;
  setUi({ settingsActive: false, isServerGridFront: false });
  setAppMode('agent');
  // The right panel may lie over the chat.
  chatHost().bringForward(() => (isDraftKey(key) ? openDraft(agentRef, projectId) : openThread(key)), () => undefined);
}

export function VoiceBar() {
  const state = useTalk((st) => st.state);
  return state && <Bar state={state} />;
}

function Bar({ state }: { state: TalkState }) {
  const { tr, language } = useI18n();
  const isSmall = useBarPlace(({ isInChat }) => !isInChat);
  const chat = useTalk((st) => st.key);
  const agentRef = useTalk((st) => st.agentRef);
  const agent = useAgent(agentRef, getThread(chat ?? '')?.provider);
  const speed = useStore((st) => resolveVoice(st.s.settings.voice).speed);
  const note = useNote(state);
  const phase = phaseOf(state);
  const { fault, mode } = state;
  const key = stateWords(state);
  const words = key ? tr(key) : agent.name;
  const size = isSmall ? 'sm' : 'md';
  const dispatch = conversation()?.dispatch;

  // In its chat the button of the composer stops the work.
  const isStoppable = isSmall ? canStop(state) : state.isReading;
  const bar = useRef<HTMLElement>(null);
  const stop = useRef<HTMLButtonElement>(null);
  // The button goes once there is nothing to stop: the keyboard goes on beside it.
  useLayoutEffect(() => {
    if (!isStoppable && document.activeElement === stop.current) bar.current?.querySelector<HTMLElement>('.voice-bar__speak, .voice-bar__mute')?.focus();
  }, [isStoppable]);
  // The name that led here has stayed on the other page.
  useEffect(() => {
    if (!isSmall && document.activeElement === document.body) focusComposer();
  }, [isSmall]);

  const times = (value: number): string => `${new Intl.NumberFormat(language).format(value)}x`;
  const speeds = (): MenuItem[] => [
    { header: tr('Szybkość czytania') },
    ...SPEEDS.map((value) => ({ id: `speed-${value}`, label: times(value), checked: value === resolveVoice(getS().settings.voice).speed, onSelect: () => change({ speed: value }) })),
  ];
  const modes: { value: TalkMode; label: string; testId: string }[] = [
    { value: 'hold', label: tr('Przytrzymuję'), testId: 'voice-mode-hold' }, { value: 'free', label: tr('Ciągle'), testId: 'voice-mode-free' },
  ];
  const openAll = (at: HTMLElement): void => openMenuAt(at, [
    { header: tr('Sposób mówienia') },
    ...modes.map(({ value, label }) => ({ id: `mode-${value}`, label, checked: value === mode, onSelect: () => change({ mode: value }) })),
    ...speeds(),
  ]);

  const toSettings = fault === 'micDenied' && <Button size="sm" testId="voice-settings" onClick={() => void window.mc.voice.openMicrophoneSettings()}>{tr('Otwórz ustawienia')}</Button>;
  const canRetry = fault !== null && fault !== 'noEngine';
  const retry = (): void => dispatch?.({ type: 'retry' });
  let now: ReactNode;
  if (phase === 'needsYou' && isSmall) now = <Button size="sm" icon="hand" className="voice-bar__speak" title={tr('Otwórz czat')} testId="voice-needs-you" onClick={openChatOf}>{words}</Button>;
  else if (mode === 'hold' && phase !== 'needsYou' && !(fault && isSmall)) now = <HoldButton state={state} note={isSmall ? note : ''} isSmall={isSmall} />;
  else {
    now = (
      <span className="voice-bar__now voice-bar__state" aria-hidden="true">
        {phase === 'hearing' && <Waveform />}
        {phase === 'needsYou' && <Icon name="hand" />}
        {isSmall && note ? <span className="voice-bar__note" title={note} data-testid="voice-notice">{note}</span> : <Clip className="voice-bar__words">{words}</Clip>}
      </span>
    );
  }
  return (
    <section ref={bar} className={cx('voice-bar', isSmall ? 'ui-popover is-small' : 'ui-card')} aria-label={tr('Rozmowa: {name}', { name: agent.name })} data-testid="voice-bar" data-state={phase} data-place={isSmall ? 'foot' : 'chat'} data-keeps-clear={isSmall ? '' : undefined}>
      <div className="voice-bar__row">
        {isSmall && (
          <Button variant="ghost" size="sm" className="voice-bar__who" aria-label={`${agent.name} - ${tr('Otwórz czat')}`} title={tr('Otwórz czat')} testId="voice-chat" onClick={openChatOf}>
            <AgentAvatar agent={agent} />
            <span className="voice-bar__words">{agent.name}</span>
          </Button>
        )}
        <span className="sr-only" role="status" data-testid="voice-state">{words}</span>
        {/* The seconds are for the eye: a screen reader would say every one of them. */}
        <span className="sr-only" role={fault ? 'alert' : 'status'}>{secondsLeft(state) === null && note}</span>
        {now}
        {isSmall && toSettings}
        {isSmall && canRetry && <IconButton icon="refresh" size="sm" label={tr('Spróbuj ponownie')} testId="voice-retry" onClick={retry} />}
        {/* It keeps its room, so what stands beside it does not move. A pill that says what is wrong needs that room. */}
        {(isStoppable || !isSmall || !fault) && (
          <IconButton
            ref={stop} icon="stop" size={size} label={tr(state.isReading ? 'Przestań czytać' : 'Zatrzymaj')} disabled={!isStoppable} className="voice-bar__stop" testId="voice-stop"
            onClick={() => dispatch?.({ type: 'stop' })}
          />
        )}
        {mode === 'free' && phase !== 'needsYou' && !(fault && isSmall) && (
          <IconButton
            icon={state.isMuted ? 'mic-off' : 'mic'} size={size} label={tr(state.isMuted ? 'Włącz mikrofon' : 'Wycisz mikrofon')} disabled={fault !== null} className="voice-bar__mute" testId="voice-mute"
            onClick={() => dispatch?.({ type: 'mute', isMuted: !state.isMuted })}
          />
        )}
        {!isSmall && (
          <>
            <div className="voice-bar__wide"><SegmentedControl<TalkMode> value={mode} ariaLabel={tr('Sposób mówienia')} testId="voice-mode" options={modes} onChange={(value) => change({ mode: value })} /></div>
            <Button variant="ghost" className="voice-bar__wide voice-bar__speed" aria-haspopup="menu" aria-label={`${tr('Szybkość czytania')}: ${times(speed)}`} title={tr('Szybkość czytania')} testId="voice-speed" onClick={(e) => openMenuAt(e.currentTarget, speeds())}>{times(speed)}</Button>
            <IconButton icon="sliders" label={tr('Ustawienia rozmowy')} aria-haspopup="menu" className="voice-bar__narrow" testId="voice-options" onClick={(e) => openAll(e.currentTarget)} />
          </>
        )}
        <IconButton
          icon="close" size={size} label={tr('Zakończ rozmowę')} testId="voice-end"
          onClick={() => {
            endTalk();
            composerField()?.focus();
          }}
        />
      </div>
      {!isSmall && note && (
        <div className="voice-bar__notice" data-testid="voice-notice">
          <span aria-hidden="true">{note}</span>
          {toSettings}
          {canRetry && <Button size="sm" testId="voice-retry" onClick={retry}>{tr('Spróbuj ponownie')}</Button>}
        </div>
      )}
    </section>
  );
}
