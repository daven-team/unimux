/** The question before an agent or a chat goes for good: what goes, what stays and where, each line only when it is true. The
 *  lines come from what the backend counted (`RemovalFacts`), and the same list is carried out. */
import { Fragment, useState } from 'react';
import type { RemovalFacts } from '../../../shared/agentRemoval';
import type { ProviderId } from '../../../shared/providers';
import { formatBytes } from '../../../shared/sftpView';
import type { MessageKey, MessageParams } from '../../../shared/i18n';
import { useI18n } from '../i18n';
import { Checkbox } from '../ui/Checkbox';
import { SectionLabel } from '../ui/SectionLabel';
import './removalQuestion.css';

export interface RemovalAbout {
  /** One chat; else an agent. */
  isChat: boolean;
  /** The chats go to the archive. */
  keepsChats: boolean;
  /** Text waits in the fields of the chats, unsent: only this window knows. */
  hasTyped: boolean;
  /** Lines about the new chats that were begun and not sent. */
  typed: readonly string[];
  providerName: (id: ProviderId) => string;
  /** The names of the projects that are not in front of the user now. */
  elsewhere: (projectIds: readonly string[]) => string[];
  language: string;
}

/** `end`: what cannot be undone; `file`: what the bin still has. */
export interface RemovalText { end: string | null; now: string[]; file: string | null; goes: string[]; stays: string[] }

type Tr = (key: MessageKey, params?: MessageParams) => string;

/** All of them: the user agrees to each. */
const names = (rows: readonly { name: string }[]): string => rows.map(({ name }) => name).join(', ');

/** What the question says. */
export function removalText(facts: RemovalFacts, { isChat, keepsChats, hasTyped, typed, providerName, elsewhere, language }: RemovalAbout, tr: Tr): RemovalText {
  const { chats, archived, working, asking, queued, files, bytes, routines, workflows, paused, waits, cards, groups, providers, worktrees } = facts;
  const deletesChats = chats > 0 && !keepsChats;
  const kept = { count: files, size: formatBytes(bytes, language) };
  const lines = (...all: (string | false)[]): string[] => all.filter((line) => line !== false);
  const trees = (hasWork: boolean) => worktrees.filter((tree) => tree.hasWork === hasWork).map(({ path }) => path).join(', ');
  const has = (hasWork: boolean) => worktrees.some((tree) => tree.hasWork === hasWork);
  const history = providers.map(({ provider, sessions, history: end, place }) => {
    const about = { provider: providerName(provider), count: sessions };
    if (end === 'deleted') return tr('Historia rozmów w {provider}, sesje: {count}', about);
    if (end === 'archived') return tr('Historia rozmów w {provider}, sesje: {count}. Trafi do jego archiwum i zostanie na dysku.', about);
    if (!place) return tr('Historia rozmów w {provider}, sesje: {count}. unimux jej nie rusza.', about);
    return end === 'missing' ? tr('Historia rozmów w {provider}, sesje: {count}. unimux nie znalazł jej w {place} i niczego tam nie usunie.', { ...about, place })
      : tr('Historia rozmów w {provider}, sesje: {count}. Nie ma pewności, że nikt inny z niej nie korzysta: {place}', { ...about, place });
  });
  const others = isChat ? [] : elsewhere(facts.projects);
  const isGoing = (_: string, i: number) => providers[i].history === 'deleted';
  return {
    now: lines(
      working > 0 && (isChat ? tr('Agent pracuje teraz. Najpierw zostanie zatrzymany.') : tr('Czaty, w których agent teraz pracuje: {count}. Najpierw zostaną zatrzymane.', { count: working })),
      others.length > 0 && tr('Dotyczy to też czatów w innych projektach: {names}.', { names: others.join(', ') }),
      !deletesChats && queued > 0 && tr('Wiadomości w kolejce: {count}. Nie zostaną wysłane.', { count: queued }),
      asking > 0 && tr('Czaty czekające na Twoją odpowiedź: {count}. Ich pytania zostaną zamknięte.', { count: asking }),
    ),
    file: facts.file === undefined ? null : tr('Plik agenta trafi do kosza: {path}', { path: facts.file }),
    goes: lines(
      deletesChats && (isChat ? tr('Cała rozmowa w tym czacie')
        : archived > 0 ? tr('Czaty z tym agentem: {count}, w tym w archiwum: {archived}', { count: chats, archived }) : tr('Czaty z tym agentem: {count}', { count: chats })),
      deletesChats && files > 0 && (isChat ? tr('Pliki zapisane w tym czacie: {count} ({size})', kept) : tr('Pliki zapisane w czatach: {count} ({size})', kept)),
      deletesChats && queued > 0 && tr('Wiadomości w kolejce: {count}. Nie zostaną wysłane.', { count: queued }),
      deletesChats && hasTyped && (isChat ? tr('Niewysłany tekst w tym czacie') : tr('Niewysłany tekst w polach tych czatów')),
      ...typed,
      deletesChats && waits > 0 && tr('Zdarzenia, na które czekają czaty: {count}', { count: waits }),
      ...(deletesChats ? history.filter(isGoing) : []),
      deletesChats && has(false) && tr('Osobne kopie plików, w których nic nie przepadnie: {names}', { names: trees(false) }),
      routines.length > 0 && tr('Automatyzacje z ich historią: {names}', { names: names(routines) }),
      !isChat && tr('Ustawienia agenta w unimux: głos, model i miejsce na liście'),
    ),
    stays: lines(
      keepsChats && chats > 0 && tr('Czaty w archiwum, gdzie nadal możesz je czytać: {count}', { count: chats }),
      ...(deletesChats ? history.filter((line, i) => !isGoing(line, i)) : []),
      ...(deletesChats ? providers.filter((p) => p.history === 'deleted').map(({ provider }) => tr('Inne pliki, które {provider} trzyma na dysku, na przykład kopie do cofania zmian', { provider: providerName(provider) })) : []),
      deletesChats && providers.length > 0 && tr('Dane na serwerach dostawców AI. unimux nie ma do nich dostępu.'),
      deletesChats && has(true) && tr('Osobne kopie plików z pracą, której nie ma nigdzie indziej: {names}', { names: trees(true) }),
      workflows.length > 0 && tr('Przepływy pracy z krokiem tego agenta: {names}. Wybierz w nich innego agenta.', { names: names(workflows) }),
      paused.length > 0 && tr('Automatyzacje, które uruchamiają te przepływy: {names}. Zostaną wyłączone.', { names: names(paused) }),
      groups.length > 0 && tr('Grupy, już bez tego agenta: {names}', { names: groups.join(', ') }),
      cards > 0 && tr('Karty i strony tego agenta na pulpicie: {count}. Nikt ich już nie odświeży.', { count: cards }),
      tr('Pliki w Twoich projektach i statystyki użycia'),
    ),
    end: deletesChats
      ? isChat ? tr('Czatu nie da się przywrócić.') : routines.length > 0 ? tr('Czatów i automatyzacji nie da się przywrócić.') : tr('Czatów nie da się przywrócić.')
      : routines.length > 0 ? tr('Automatyzacji nie da się przywrócić.') : null,
  };
}

interface RemovalQuestionProps {
  facts: RemovalFacts;
  about: Omit<RemovalAbout, 'keepsChats' | 'language'>;
  /** The user agreed to less than there is now. */
  isChanged: boolean;
  /** What the user chose the last time, and hears of every change. */
  keepsChats: boolean;
  onKeepChats: (keeps: boolean) => void;
}

/** A line that may go on in the next row after a part of a path, not in the middle of a name. */
const Line = ({ text }: { text: string }) => text.split(/(?<=[\\/])/).map((part, i) => <Fragment key={i}>{part}<wbr /></Fragment>);

function Lines({ title, lines }: { title: string; lines: readonly string[] }) {
  if (lines.length === 0) return null;
  return (
    <section className="removal-question__part">
      <SectionLabel as="h3" className="removal-question__label">{title}</SectionLabel>
      <ul>{lines.map((line) => <li key={line}><Line text={line} /></li>)}</ul>
    </section>
  );
}

export function RemovalQuestion({ facts, about, isChanged, keepsChats, onKeepChats }: RemovalQuestionProps) {
  const { tr, language } = useI18n();
  const [chosen, setKeeps] = useState(keepsChats);
  const keeps = chosen || facts.onlyArchive === true;
  const text = removalText(facts, { ...about, keepsChats: keeps, language }, tr);
  return (
    <div className="removal-question" data-testid="removal-question">
      {isChanged && <p className="removal-question__changed" role="alert" data-testid="removal-changed">{tr('Od otwarcia tego pytania coś się zmieniło. Nic jeszcze nie usunięto, sprawdź listę jeszcze raz.')}</p>}
      {text.end && <p className="removal-question__end">{text.end}</p>}
      {text.now.map((line) => <p key={line}>{line}</p>)}
      {!about.isChat && facts.chats > 0 && (
        facts.onlyArchive ? <p>{tr('Lista czatów była uszkodzona, więc czaty tego agenta trafią tylko do archiwum.')}</p>
          : <Checkbox testId="removal-keep-chats" checked={keeps} label={tr('Zostaw czaty w archiwum')} onChange={(next) => { setKeeps(next); onKeepChats(next); }} />
      )}
      {text.file && <p><Line text={text.file} /></p>}
      <Lines title={tr('Zniknie na stałe')} lines={text.goes} />
      <Lines title={tr('Zostanie')} lines={text.stays} />
    </div>
  );
}
