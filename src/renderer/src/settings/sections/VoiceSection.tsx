// Settings, section "Głos": the models on the disk, the voice that reads, how a conversation goes and the microphone.
import { useEffect, useLayoutEffect, useRef, useState, type SyntheticEvent } from 'react';
import {
  HEAR_MODELS, PAUSES, resolveVoice, SPEAKERS, SPEEDS, TALK_KEYS, TALK_MODES,
  type HearModelId, type Microphone, type SpeakerId, type VoiceFault, type VoicePack, type VoicePackId,
} from '../../../../shared/voice';
import type { MessageKey } from '../../../../shared/i18n';
import type { MicFault } from '../../agent/voice/io';
import { nameOfSpeech, saveVoice, SPEECH_LANGUAGES, useSpokenLanguage } from '../../agent/voice/language';
import { listMicrophones, MicError, openStream } from '../../agent/voice/mic';
import { openPlayer } from '../../agent/voice/player';
import { isComing, useVoicePacks, useVoiceStatus, watchVoiceStatus } from '../../agent/voice/voiceStatus';
import { faultWords, isBestSpeaker, megabytes, speakerWords } from '../../agent/voice/voiceWords';
import { SettingRow, SettingsGroup, SettingsRowSection } from '../../components/SettingRow';
import { useI18n } from '../../i18n';
import { keyLabel } from '../../platform';
import { useStore } from '../../store';
import { Badge, Button, Meter, Radio, SegmentedControl, Select, toast } from '../../ui';
import { requestConfirm } from '../../ui/ConfirmDialog';
import { Problem } from '../../ui/Problem';
import './voiceSection.css';

const CC_BY = 'https://creativecommons.org/licenses/by/4.0/';
const VOICE_LICENCE = 'https://huggingface.co/Supertone/supertonic-3/blob/3cadd1ee6394adea1bd021217a0e650ede09a323/LICENSE';

/** The names of the models themselves are the same in every language. */
const PACKS: Record<VoicePackId, { name: string; languages: number; licence: string; url: string }> = {
  'parakeet-ultra': { name: 'Parakeet TDT 0.6B Ultra', languages: 25, licence: 'CC BY 4.0', url: CC_BY },
  'parakeet-redux': { name: 'Parakeet TDT 0.6B Redux', languages: 25, licence: 'CC BY 4.0', url: CC_BY },
  'supertonic-3': { name: 'Supertonic 3', languages: 31, licence: 'OpenRAIL-M', url: VOICE_LICENCE },
};
const HEAR: Record<HearModelId, { title: MessageKey; text: MessageKey }> = {
  'parakeet-ultra': { title: 'Dokładny', text: 'Najlepiej rozumie polski. Na dysku {size}.' },
  'parakeet-redux': { title: 'Lżejszy', text: 'Mniejszy, robi trochę więcej błędów. Na dysku {size}.' },
};

/** The name of a model, what it knows and its licence. */
function PackFacts({ id }: { id: VoicePackId }) {
  const { tr } = useI18n();
  const { name, languages, licence, url } = PACKS[id];
  return (
    <div className="voice-facts">
      <span>{name}</span><span>{tr('Języki: {count}', { count: languages })}</span>
      <Button variant="link" inline size="sm" aria-label={`${tr('Licencja')}: ${licence}, ${name}`} testId={`voice-licence-${id}`} onClick={() => window.mc.openExternal(url)}>{licence}</Button>
    </div>
  );
}

/** What went wrong with the last download, under the row. */
function PackTrouble({ pack }: { pack: VoicePack | undefined }) {
  const { tr, language } = useI18n();
  if (!pack?.fault || pack.fault === 'cancelled' || pack.state !== 'absent') return null;
  const { key, params } = faultWords(pack.fault, { size: megabytes(pack.bytes - pack.done, language) });
  return <div className="setting-hint voice-trouble" role="status">{tr(key, params)}</div>;
}

/** The state of a model at the end of its row, and the one thing to do with it. */
function PackState({ id, pack, download }: { id: VoicePackId; pack: VoicePack | undefined; download: MessageKey }) {
  const { tr, language } = useI18n();
  if (!pack) return null;
  const { name } = PACKS[id];
  const percent = Math.min(99, Math.floor(100 * pack.done / Math.max(1, pack.bytes)));

  const remove = async (): Promise<void> => {
    const isSure = await requestConfirm({
      title: tr('Usunąć z dysku {name}?', { name }), message: tr('Możesz pobrać to ponownie, gdy będzie potrzebne.'), confirmLabel: tr('Usuń'), tone: 'danger',
    });
    if (!isSure) return;
    const answer = await window.mc.voice.remove(id).catch(() => ({ ok: false, fault: 'engine' }) as const);
    if (answer.ok) return;
    const { key, params } = faultWords(answer.fault);
    toast({ tone: 'danger', text: tr(key, params) });
  };

  if (pack.state === 'ready') {
    return <>
      <span className="voice-state">{tr('Gotowy')}</span>
      <Button variant="ghost" aria-label={`${tr('Usuń')}: ${name}`} testId={`voice-remove-${id}`} onClick={() => void remove()}>{tr('Usuń')}</Button>
    </>;
  }
  if (isComing(pack)) {
    const isChecking = pack.state === 'checking';
    return <>
      {!isChecking && <Meter className="voice-meter" size="sm" value={percent} label={`${tr(download)}: ${name}`} />}
      <span className="voice-state">{isChecking ? tr('Sprawdzam pliki') : new Intl.NumberFormat(language, { style: 'percent' }).format(percent / 100)}</span>
      <Button variant="ghost" aria-label={`${tr('Anuluj')}: ${name}`} testId={`voice-stop-${id}`} onClick={() => void window.mc.voice.cancelFetch(id)}>{tr('Anuluj')}</Button>
    </>;
  }
  const label = tr(pack.fault === 'damaged' ? 'Pobierz jeszcze raz' : pack.fault && pack.fault !== 'cancelled' ? 'Spróbuj ponownie' : 'Pobierz');
  return <Button aria-label={`${label}: ${name}`} title={tr(download)} testId={`voice-fetch-${id}`} onClick={() => void window.mc.voice.fetch(id).catch(() => undefined)}>{label}</Button>;
}

/** A voice says a sentence, which needs the files first. */
function useSample() {
  const { tr } = useI18n();
  const [now, setNow] = useState<{ speaker: SpeakerId; isPlaying: boolean } | null>(null);
  const round = useRef(0);
  const player = useRef<ReturnType<typeof openPlayer> | null>(null);
  const stop = (): void => {
    round.current += 1;
    player.current?.close();
    player.current = null;
    setNow(null);
  };
  // Nobody hears a voice of a page that is closed.
  useEffect(() => () => {
    round.current += 1;
    player.current?.close();
  }, []);

  const play = async (speaker: SpeakerId): Promise<void> => {
    stop();
    const mine = round.current;
    const isGone = (): boolean => mine !== round.current;
    setNow({ speaker, isPlaying: false });
    // Opened by the click itself: a page may make no sound without one.
    const mouth = player.current = openPlayer();
    const ask = () => window.mc.voice.sample(speaker).catch(() => ({ ok: false, fault: 'engine' }) as const);
    let sound = await ask();
    if (!sound.ok && sound.fault === 'missing' && !isGone()) {
      const loaded = await window.mc.voice.fetch('supertonic-3').catch(() => ({ ok: false, fault: 'engine' }) as const);
      // The row of the voice says why.
      if (!loaded.ok) return isGone() ? undefined : stop();
      if (!isGone()) sound = await ask();
    }
    if (isGone()) return;
    if (!sound.ok) {
      stop();
      if (sound.fault === 'cancelled') return;
      const { key, params } = faultWords(sound.fault);
      toast({ tone: 'danger', text: tr(key, params) });
      return;
    }
    setNow({ speaker, isPlaying: true });
    await mouth.add(sound).catch(() => undefined);
    if (!isGone()) stop();
  };
  return { now, play, stop };
}

function Speakers({ speaker, isLoading }: { speaker: SpeakerId; isLoading: boolean }) {
  const { tr } = useI18n();
  const { now, play, stop } = useSample();
  return (
    <div className="voice-speakers" role="radiogroup" aria-label={tr('Głos, który czyta odpowiedzi')}>
      {SPEAKERS.map((id) => {
        const { key, params } = speakerWords(id);
        const name = tr(key, params);
        const isMine = now?.speaker === id;
        const label = tr(isMine && now.isPlaying ? 'Przestań czytać' : 'Odsłuchaj');
        return (
          <div key={id} className="voice-speaker">
            <Radio className="voice-radio" name="voice-speaker" checked={speaker === id} label={<Named name={name} isBest={isBestSpeaker(id)} />} testId={`voice-speaker-${id}`} onChange={() => saveVoice({ speaker: id })} />
            <Button
              variant="ghost" icon={isMine && now.isPlaying ? 'stop' : 'volume'} loading={isMine && !now.isPlaying && !isLoading} disabled={isMine && isLoading} keepsFocus
              aria-label={`${label}: ${name}`} testId={`voice-sample-${id}`} onClick={() => (isMine && now.isPlaying ? stop() : void play(id))}
            >
              {label}
            </Button>
          </div>
        );
      })}
    </div>
  );
}

function Named({ name, isBest }: { name: string; isBest: boolean }) {
  const { tr } = useI18n();
  return <span className="voice-name">{name}{isBest && <Badge className="voice-best">{tr('Zalecany')}</Badge>}</span>;
}

/** The keys that open a list. */
const OPENS = new Set(['Enter', ' ', 'ArrowDown', 'ArrowUp', 'Home', 'End']);

/** The list is read when the user opens it: before that the page may not know the names, and the microphone stays closed. */
function MicrophoneRow({ chosen }: { chosen: Microphone | undefined }) {
  const { tr } = useI18n();
  const [list, setList] = useState<readonly Microphone[]>([]);
  const [isReading, setIsReading] = useState(false);
  const [fault, setFault] = useState<MicFault | VoiceFault | null>(null);
  const place = useRef<HTMLDivElement>(null);
  /** The list was just read: the next press opens it. */
  const isRead = useRef(false);
  const isAlive = useRef(true);
  useEffect(() => {
    isAlive.current = true;
    return () => { isAlive.current = false; };
  }, []);

  const read = async (): Promise<void> => {
    setIsReading(true);
    let why: MicFault | VoiceFault | null = null;
    const opened = await window.mc.voice.open('microphones', 'auto').catch(() => ({ ok: false, fault: 'engine' }) as const);
    if (opened.ok) {
      try {
        const stream = await openStream(undefined);
        try {
          const found = await listMicrophones();
          if (isAlive.current) setList(found);
        } finally {
          for (const track of stream.getTracks()) track.stop();
        }
      } catch (error) {
        why = error instanceof MicError ? error.why : 'engine';
      }
      void window.mc.voice.close(opened.session);
    } else why = opened.fault;
    if (!isAlive.current) return;
    setFault(why);
    // Without a list there is nothing to choose, but a chosen one can still be given up.
    isRead.current = why === null || chosen !== undefined;
    setIsReading(false);
  };

  // With the whole list there the select opens, and finds its place for all of it.
  useLayoutEffect(() => {
    if (!isReading && isRead.current) place.current?.querySelector('button')?.click();
    isRead.current = false;
  }, [isReading]);

  const hold = (event: SyntheticEvent): void => {
    const trigger = place.current?.querySelector('button');
    if (isRead.current || !trigger?.contains(event.target as Node) || trigger.getAttribute('aria-expanded') === 'true') return;
    event.preventDefault();
    event.stopPropagation();
    if (!isReading) void read();
  };

  const title = tr('Mikrofon');
  // The same device may have another id than when it was chosen.
  const others = list.filter(({ id, label }) => id !== chosen?.id && label !== chosen?.label);
  const words = fault && faultWords(fault);
  return (
    <SettingRow
      rowId="microphone" title={title} htmlFor="settings-microphone"
      hint={words && <>
        <span role="status">{tr(words.key, words.params)}</span>
        {fault === 'micDenied' && <> <Button variant="link" inline testId="voice-mic-settings" onClick={() => void window.mc.voice.openMicrophoneSettings()}>{tr('Otwórz ustawienia')}</Button></>}
      </>}
    >
      <div ref={place} className="voice-microphone" aria-busy={isReading || undefined} onClickCapture={hold} onKeyDownCapture={(event) => { if (OPENS.has(event.key)) hold(event); }}>
        <Select
          id="settings-microphone" aria-label={title} value={chosen?.id ?? ''} testId="settings-microphone"
          onChange={({ target: { value } }) => {
            const found = list.find(({ id }) => id === value);
            if (value === '' || found) saveVoice({ microphone: found });
          }}
        >
          <option value="">{tr('Systemowy')}</option>
          {chosen && <option value={chosen.id}>{chosen.label}</option>}
          {others.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </Select>
      </div>
    </SettingRow>
  );
}

function LanguageRow() {
  const { tr } = useI18n();
  const language = useSpokenLanguage();
  const title = tr('Język mowy');
  return (
    <SettingRow
      rowId="voice-language" title={title} htmlFor="settings-voice-language"
      hint={tr(language === 'auto' ? 'Rozpoznaje język sam. Przy krótkich zdaniach częściej się myli.' : 'W tym języku unimux słucha. Angielskie słowa w zdaniu też zrozumie.')}
    >
      <Select id="settings-voice-language" aria-label={title} value={language} testId="settings-voice-language" onChange={({ target: { value } }) => saveVoice({ language: SPEECH_LANGUAGES.find((one) => one === value) })}>
        {SPEECH_LANGUAGES.map((one) => <option key={one} value={one}>{nameOfSpeech(one)}</option>)}
      </Select>
    </SettingRow>
  );
}

export function VoiceSection() {
  const { tr, language } = useI18n();
  const voice = resolveVoice(useStore((st) => st.s.settings.voice));
  const packs = useVoicePacks();
  const isMissing = useVoiceStatus((st) => st.status?.isThere === false);
  useEffect(watchVoiceStatus, []);
  const packOf = (id: VoicePackId): VoicePack | undefined => packs.find((pack) => pack.id === id);
  const sizeOf = (id: VoicePackId): string => megabytes(packOf(id)?.bytes ?? 0, language);
  const number = new Intl.NumberFormat(language);
  const spoken = packOf('supertonic-3');
  if (isMissing) return <Problem testId="voice-missing">{tr('Tej wersji unimuxa brakuje części, która obsługuje głos.')}</Problem>;

  return <>
    <SettingsGroup><LanguageRow /></SettingsGroup>

    <SettingsRowSection rowId="hearModel">
      <SettingsGroup title={tr('Rozpoznawanie mowy')}>
        <div className="ui-card__rows" role="radiogroup" aria-label={tr('Rozpoznawanie mowy')}>
          {HEAR_MODELS.map((id) => (
            <div key={id} className="setting-row" data-testid={`voice-model-${id}`} data-state={packOf(id)?.state}>
              <div className="voice-copy">
                <Radio
                  className="voice-radio" name="voice-hear-model" checked={voice.hearModel === id} label={<Named name={tr(HEAR[id].title)} isBest={id === 'parakeet-ultra'} />}
                  description={packs.length > 0 && tr(HEAR[id].text, { size: sizeOf(id) })} testId={`voice-hear-${id}`} onChange={() => saveVoice({ hearModel: id })}
                />
                <div className="voice-under"><PackFacts id={id} /><PackTrouble pack={packOf(id)} /></div>
              </div>
              <div className="setting-control voice-control"><PackState id={id} pack={packOf(id)} download="Pobierz model" /></div>
            </div>
          ))}
        </div>
      </SettingsGroup>
    </SettingsRowSection>

    <SettingsRowSection rowId="speaker">
      <SettingsGroup title={tr('Głos, który czyta odpowiedzi')}>
        <Speakers speaker={voice.speaker} isLoading={spoken !== undefined && isComing(spoken)} />
        <div className="setting-row" data-testid="voice-model-supertonic-3" data-state={spoken?.state}>
          <div className="voice-copy">
            <div className="voice-shared">{spoken && tr('Na dysku {size}, wspólne dla wszystkich głosów.', { size: sizeOf('supertonic-3') })}</div>
            <PackFacts id="supertonic-3" />
            <PackTrouble pack={spoken} />
          </div>
          <div className="setting-control voice-control"><PackState id="supertonic-3" pack={spoken} download="Pobierz głos" /></div>
        </div>
      </SettingsGroup>
    </SettingsRowSection>

    <SettingsGroup title={tr('Rozmowa')}>
      <SettingRow rowId="talkMode" title={tr('Sposób mówienia')}>
        <SegmentedControl
          wrap ariaLabel={tr('Sposób mówienia')} testId="settings-talk-mode" value={voice.mode}
          options={TALK_MODES.map((value) => ({ value, label: tr(value === 'hold' ? 'Przytrzymuję' : 'Ciągle') }))} onChange={(mode) => saveVoice({ mode })}
        />
      </SettingRow>
      {voice.mode === 'hold' ? (
        <SettingRow rowId="talkKey" title={tr('Klawisz mówienia')} htmlFor="settings-talk-key">
          <Select id="settings-talk-key" aria-label={tr('Klawisz mówienia')} value={voice.talkKey} testId="settings-talk-key" onChange={({ target: { value } }) => saveVoice({ talkKey: TALK_KEYS.find((key) => key === value) })}>
            {TALK_KEYS.map((key) => <option key={key} value={key}>{keyLabel(key)}</option>)}
          </Select>
        </SettingRow>
      ) : (
        <SettingRow rowId="pauseMs" title={tr('Wyślij po ciszy')}>
          <SegmentedControl
            wrap ariaLabel={tr('Wyślij po ciszy')} testId="settings-pause" value={String(voice.pauseMs)}
            options={PAUSES.map((ms) => ({ value: String(ms), label: `${number.format(ms / 1000)} s` }))} onChange={(value) => saveVoice({ pauseMs: PAUSES.find((ms) => String(ms) === value) })}
          />
        </SettingRow>
      )}
      <SettingRow rowId="speed" title={tr('Szybkość czytania')}>
        <SegmentedControl
          wrap ariaLabel={tr('Szybkość czytania')} testId="settings-speed" value={String(voice.speed)}
          options={SPEEDS.map((speed) => ({ value: String(speed), label: `${number.format(speed)}x` }))} onChange={(value) => saveVoice({ speed: SPEEDS.find((speed) => String(speed) === value) })}
        />
      </SettingRow>
      <MicrophoneRow chosen={voice.microphone} />
    </SettingsGroup>
  </>;
}
