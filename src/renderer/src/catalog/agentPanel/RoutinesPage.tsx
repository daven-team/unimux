/** The automations that give their work to this agent, each with its switch, and a new one with the agent chosen. */
import type { RoutineView } from '../../../../shared/routines';
import { describeSchedule } from '../../../../shared/scheduleText';
import { useI18n } from '../../i18n';
import { usePaused } from '../../pause';
import { someStart, useWakes, WAKES } from '../../routines/automations';
import { openRoutine, openRoutineEditor } from '../../routines/openRuns';
import { setRoutineEnabled, setRoutinesOn, useRoutineData, useRoutinesOn } from '../../routines/routineActions';
import { Button } from '../../ui/Button';
import { useConfirm } from '../../ui/ConfirmDialog';
import { Icon } from '../../ui/Icon';
import { Item } from '../../ui/Item';
import { PanelList } from '../../ui/Panel';
import { Problem } from '../../ui/Problem';
import { RowCard } from '../../ui/RowCard';
import { Switch } from '../../ui/Switch';
import { PanelPage } from './PanelPage';

/** Those of one agent; `null` until they were read. */
export function useAgentRoutines(agentRef: string): { routines: readonly RoutineView[] | null; failed: boolean; reload: () => void } {
  const { data, failed, reload } = useRoutineData(() => window.mc.routines.list(), '');
  return { routines: data?.filter(({ target }) => target.kind === 'agent' && target.agentRef === agentRef) ?? null, failed, reload };
}

function RoutineItem({ routine }: { routine: RoutineView }) {
  const { tr, language } = useI18n();
  const confirm = useConfirm();
  const { id, name, schedule, enabled } = routine;
  const wakes = useWakes({ id, startsItself: true });
  async function turn(isOn: boolean): Promise<void> {
    // The first one that may start by itself: the user hears what that means, as on the page of the automations.
    const isFirst = isOn && wakes;
    if (isFirst && !await confirm({ title: tr('Wznowić „{name}”?', { name }), message: tr(WAKES), confirmLabel: tr('Wznów') })) return;
    if (await setRoutineEnabled(routine, isOn) && isFirst) setRoutinesOn(true);
  }
  return (
    <Item
      density="setting" keepsActions title={name} description={describeSchedule(schedule, tr, language)} testId={`agent-panel-routine-${id}`} onClick={() => openRoutine(id)}
      actions={<Switch checked={enabled} label={name} testId={`agent-panel-routine-on-${id}`} onChange={(isOn) => void turn(isOn)} />}
    />
  );
}

export function RoutinesPage({ agentRef, onBack }: { agentRef: string; onBack: () => void }) {
  const { tr } = useI18n();
  const { routines, failed, reload } = useAgentRoutines(agentRef);
  const isHeld = usePaused();
  const mayStart = useRoutinesOn();
  const isPaused = routines !== null && someStart({ routines, workflows: [] }) && (isHeld || !mayStart);
  return (
    <PanelPage title={tr('Automatyzacje')} onBack={onBack}>
      {routines && routines.length > 0 && (
        <RowCard><PanelList ariaLabel={tr('Automatyzacje')}>{routines.map((routine) => <RoutineItem key={routine.id} routine={routine} />)}</PanelList></RowCard>
      )}
      {routines?.length === 0 && <p className="agent-panel__note is-edge">{tr('Ten agent nie ma jeszcze automatyzacji')}</p>}
      {!routines && failed && <Problem action={{ label: tr('Spróbuj ponownie'), onClick: reload }}>{tr('Coś poszło nie tak')}</Problem>}
      {isPaused && <p className="agent-panel__note"><Icon name="pause" size={12} /> {tr('Automatyzacje są wstrzymane.')}</p>}
      <Button icon="plus" testId="agent-panel-routine-new" onClick={() => openRoutineEditor({ agentRef })}>{tr('Nowa automatyzacja')}</Button>
    </PanelPage>
  );
}
