/** Settings, page "Zapamiętane zgody": what the user allowed agents for good, each with a way to take that back. */
import type { Consent } from '../../../shared/chat';
import { visibleText } from '../dashboard/scriptText';
import { errorText, tr as say, useI18n } from '../i18n';
import { EntryList } from '../settings/EntryList';
import { toast, useStore } from '../store';
import { Skeleton } from '../ui';
import { Problem } from '../ui/Problem';
import { chatError } from './chatCall';
import { useConsents } from './useServiceList';

export function ConsentsPage() {
  const { tr } = useI18n();
  const projects = useStore((st) => st.s.projects);
  const { list: consents, isFailed, read } = useConsents();

  async function remove(id: string): Promise<void> {
    const error = await chatError(() => window.mc.chat.removeConsent(id));
    if (error !== null) toast(say('Nie udało się cofnąć zgody: {error}', { error: errorText(error) }), 'error');
    else read();
  }

  if (isFailed) return <Problem action={{ label: tr('Spróbuj ponownie'), onClick: read }}>{tr('Nie udało się wczytać tego widoku.')}</Problem>;
  if (consents === null) return <Skeleton lines={3} />;

  const consentOf = (id: string): Consent => consents.find((consent) => consent.id === id)!;
  const nameOf = (consent: Consent): string => {
    switch (consent.kind) {
      case 'command': return visibleText(consent.command);
      case 'commands': return `${consent.rule} ...`;
      case 'edits': return tr('Zmiany plików projektu');
      case 'toolCall': return visibleText(`${consent.name} ${JSON.stringify(consent.input)}`);
      default: return visibleText(consent.name);
    }
  };
  /** The project, and the folder in it when that is another one. */
  const placeOf = (consent: Consent): string => {
    const project = projects.find(({ id }) => id === consent.projectId)?.name ?? consent.root;
    return visibleText('folder' in consent && consent.folder !== '.' ? `${project}, ${consent.folder}` : project);
  };
  return (
    <EntryList entries={consents.map(({ id }) => id)} testId="consent" empty={{ icon: 'shield', title: tr('Brak zapamiętanych zgód') }}
      removeLabel={(id) => tr('Cofnij zgodę: {name}', { name: nameOf(consentOf(id)) })} onRemove={(id) => void remove(id)}>
      {(id) => {
        const consent = consentOf(id);
        const isCommand = consent.kind === 'command' || consent.kind === 'commands' || consent.kind === 'toolCall';
        return <div className="consent">
          {isCommand ? <code>{nameOf(consent)}</code> : <span>{nameOf(consent)}</span>}
          <span className="consent__place">{placeOf(consent)}</span>
        </div>;
      }}
    </EntryList>
  );
}
