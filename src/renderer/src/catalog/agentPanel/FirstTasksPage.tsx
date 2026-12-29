/** The first tasks an empty chat with the agent offers. Each field saves by itself; those of an agent of a project are read. */
import { useEffect, useRef, useState } from 'react';
import { MAX_STARTER, MAX_STARTERS } from '../../agent/agentFace';
import { useI18n } from '../../i18n';
import { useUnsavedEdits } from '../../shell/unsavedEdits';
import { Field } from '../../ui/Field';
import { Textarea } from '../../ui/Textarea';
import { changeAgent } from '../agentFile';
import { fieldKeys, type FilePageProps } from './fileParts';
import { PanelPage } from './PanelPage';

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const linesOf = (starters: string): string[] => starters.split('\n').map((line) => line.trim()).filter(Boolean);
const PLACES = Array.from({ length: MAX_STARTERS }, (_, i) => i);

/** What is written in a field, and what the file said there when it began. */
interface Typed { text: string; was: string }

/** Puts one task in the place of the one it was: an empty one goes, and the rest moves up. That may have happened while this one was written, so its text finds it. */
export function withTask(starters: string, at: number, { text, was }: Typed): string {
  const lines = linesOf(starters);
  const found = lines.indexOf(was);
  lines[!was ? lines.length : found >= 0 ? found : Math.min(at, lines.length)] = text;
  return lines.filter(Boolean).join('\n');
}

export function FirstTasksPage({ agentRef, form, notice, isReadOnly, onBack }: Omit<FilePageProps, 'file' | 'entry'> & { isReadOnly: boolean }) {
  const { tr } = useI18n();
  const tasks = linesOf(form.starters);
  /** What is not in the file yet, by its place. */
  const [typed, setTyped] = useState<Readonly<Record<number, Typed>>>({});
  const now = useRef(typed);
  now.current = typed;
  useUnsavedEdits(Object.keys(typed).length > 0);

  /** Forgets what was typed; whether there was anything. `text`: only when it still says that; what was written since then goes on from it. */
  function forget(at: number, text = now.current[at]?.text): boolean {
    if (now.current[at] === undefined) return false;
    setTyped(({ [at]: last, ...others }) => (last === undefined || last.text === text ? others : { ...others, [at]: { ...last, was: oneLine(text!) } }));
    return true;
  }

  async function save(at: number): Promise<void> {
    const typed = now.current[at];
    if (typed === undefined) return;
    const { was } = typed;
    const text = oneLine(typed.text);
    // What was typed stays in the field when the file does not take it: the notice says why.
    if (text === was || await changeAgent(agentRef, (file) => ({ ...file, starters: withTask(file.starters, at, { text, was }) }))) forget(at, typed.text);
  }
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => () => { for (const at of PLACES) void latest.current(at); }, []);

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
            value={typed[at]?.text ?? tasks[at] ?? ''}
            rows={2}
            autoGrow
            maxRows={5}
            maxLength={MAX_STARTER}
            testId={`agent-panel-starter-${at + 1}`}
            onChange={(text) => setTyped((all) => ({ ...all, [at]: { text, was: all[at] ? all[at].was : tasks[at] ?? '' } }))}
            onBlur={() => void save(at)}
            onKeyDown={fieldKeys(() => void save(at), () => forget(at))}
          />
        </Field>
      ))}
      <p className="agent-panel__note is-edge">{tr('Pusty czat z tym agentem pokaże je do kliknięcia.')}</p>
    </PanelPage>
  );
}
