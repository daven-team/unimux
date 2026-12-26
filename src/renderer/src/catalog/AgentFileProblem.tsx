/** The file of an agent: where it is, and what is wrong with it. */
import type { AgentEntry, CatalogProblem } from '../../../shared/catalog';
import { useI18n } from '../i18n';
import { Callout } from '../ui/Callout';
import { KEPT_IN } from './agentActions';
import { isReadable } from './agentForm';
import { problemText } from './problemText';
import './agentFile.css';

export function ProblemList({ problems }: { problems: readonly CatalogProblem[] }) {
  return <ul className="agent-file__problems">{problems.map((p, i) => <li key={i}>{problemText(p)}</li>)}</ul>;
}

/** Where the file is. */
export function FileLine({ entry }: { entry: AgentEntry }) {
  const { tr } = useI18n();
  if (entry.scope === 'builtin' || !entry.path) return null;
  return (
    <div className="agent-file__line">
      <span>{tr(KEPT_IN[entry.scope])}</span>
      <code title={entry.path}>{entry.path}</code>
    </div>
  );
}

/** A file that is broken. What was read of it is never offered as its content. */
export function BrokenFile({ entry }: { entry: AgentEntry }) {
  const { tr } = useI18n();
  return (
    <>
      <Callout tone="danger" title={tr('Nie można użyć pliku agenta')} testId="agent-editor-broken"><ProblemList problems={entry.problems} /></Callout>
      <p className="agent-file__advice">{isReadable(entry) ? tr('Zmień nazwę pliku, aby używać tego agenta.') : tr('Popraw plik w edytorze tekstu. Dopóki nie da się go odczytać, unimux niczego w nim nie zmienia.')}</p>
      <FileLine entry={entry} />
    </>
  );
}
