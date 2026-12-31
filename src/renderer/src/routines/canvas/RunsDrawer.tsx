/** The runs of a flow at the right of it: the chosen one shows its states on the steps, and here what it did. */
import type { WorkflowRunState } from '../../../../shared/workflows';
import { useI18n } from '../../i18n';
import { IconButton, ItemButton } from '../../ui';
import { RunNote, RunSteps } from '../RunView';
import { RunState } from '../RunState';
import { runTime, workflowRunLook } from '../runText';

interface Props {
  /** The newest first; `null`: they could not be read. */
  runs: readonly WorkflowRunState[] | null;
  shownId: string | null;
  onShow: (runId: string | null) => void;
  onClose: () => void;
}

export function RunsDrawer({ runs, shownId, onShow, onClose }: Props) {
  const { tr, language } = useI18n();
  return (
    <aside className="flow-runs" aria-label={tr('Uruchomienia')} data-testid="flow-runs">
      <div className="flow-runs__head">
        <h3 className="flow-runs__title">{tr('Uruchomienia')}</h3>
        <IconButton icon="close" size="sm" label={tr('Zamknij')} testId="flow-runs-close" onClick={onClose} />
      </div>
      {!runs?.length
        ? <p className="automation-quiet">{tr(runs ? 'Nie ma jeszcze uruchomień' : 'Nie udało się wczytać uruchomień.')}</p>
        : (
          <ul className="flow-runs__list">
            {runs.map((run) => {
              const isShown = run.runId === shownId;
              return (
                <li key={run.runId}>
                  <ItemButton
                    density="line"
                    title={runTime(run.startedAt, language)}
                    meta={<RunState look={workflowRunLook(run)} status={run.status} />}
                    iconRight={isShown ? 'chevron-down' : 'chevron-right'}
                    aria-expanded={isShown}
                    testId={`flow-run-${run.runId}`}
                    onClick={() => onShow(isShown ? null : run.runId)}
                  />
                  {isShown && <div className="flow-runs__body"><RunNote run={run} /><RunSteps run={run} /></div>}
                </li>
              );
            })}
          </ul>
        )}
    </aside>
  );
}
