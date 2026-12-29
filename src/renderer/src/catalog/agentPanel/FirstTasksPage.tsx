/** The first tasks an empty chat with the agent offers. Each field saves by itself; those of an agent of a project are read. */
import { useEffect } from 'react';
import { MAX_STARTER, MAX_STARTERS } from '../../agent/agentFace';
import { useI18n } from '../../i18n';
import { Field } from '../../ui/Field';
import { Textarea } from '../../ui/Textarea';
import { dropTask, linesOf, saveTask, typeTask } from '../agentFile';
import { fieldKeys, type FilePageProps } from './fileParts';
import { PanelPage } from './PanelPage';

const PLACES = Array.from({ length: MAX_STARTERS }, (_, i) => i);

export function FirstTasksPage({ agentRef, file, form, notice, isReadOnly, onBack }: Omit<FilePageProps, 'entry'> & { isReadOnly: boolean }) {
  const { tr } = useI18n();
  const tasks = linesOf(form.starters);
  useEffect(() => () => { for (const at of PLACES) void saveTask(agentRef, at); }, [agentRef]);

  if (isReadOnly) {
    return (
      <PanelPage title={tr('Pierwsze zadania')} notice={notice} onBack={onBack}>
        <ol className="agent-panel__tasks">{tasks.map((task, at) => <li key={at}>{task}</li>)}</ol>
      </PanelPage>
    );
  }
  return (
    <PanelPage title={tr('Pierwsze zadania')} notice={notice} onBack={onBack}>
      {PLACES.map((at) => (
        <Field key={at} label={tr('Pierwsze zadanie {n}', { n: at + 1 })}>
          <Textarea
            value={file.tasks[at]?.text ?? tasks[at] ?? ''}
            rows={2}
            autoGrow
            maxRows={5}
            maxLength={MAX_STARTER}
            testId={`agent-panel-starter-${at + 1}`}
            onChange={(text) => typeTask(agentRef, at, text)}
            onBlur={() => void saveTask(agentRef, at)}
            onKeyDown={fieldKeys(() => void saveTask(agentRef, at), () => dropTask(agentRef, at))}
          />
        </Field>
      ))}
      <p className="agent-panel__note is-edge">{tr('Pusty czat z tym agentem pokaże je do kliknięcia.')}</p>
    </PanelPage>
  );
}
