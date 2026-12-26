/** The editor of a skill: a new one from a name and what it teaches, a copy under another name, or the file as it is. */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { CatalogResult } from '../../../shared/catalog';
import type { MessageKey } from '../../../shared/i18n';
import type { SkillEntry, SkillScope } from '../../../shared/skills';
import { LazyTextCodeEditor } from '../components/LazyTextCodeEditor';
import { useI18n } from '../i18n';
import { useUnsavedEdits } from '../shell/unsavedEdits';
import { matchesShortcut } from '../shortcuts';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { useConfirm } from '../ui/ConfirmDialog';
import { Dialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { Input } from '../ui/Input';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Textarea } from '../ui/Textarea';
import { request } from './agentActions';
import { copyName, NAME_PROBLEM } from './agentForm';
import { plainName } from './newAgent';
import { saySkillError, SKILL_ERRORS, skillProblemText } from './skillActions';
import { SkillReaders } from './SkillCopies';
import { descriptionFrom, isSkillName, newSkillText, realProblems, withSkillName } from './skillsView';

export type SkillEditorTarget =
  | { kind: 'new' }
  | { kind: 'edit' | 'copy'; skillRef: string };

export interface SkillEditorProps {
  target: SkillEditorTarget;
  /** The project whose skills the page shows; `null` without one that has a folder. */
  projectId: string | null;
  /** The skills there are, in step with their files. */
  skills: readonly SkillEntry[];
  /** What the page calls a skill. */
  titleOf: (skill: SkillEntry) => string;
  /** Shows what a person has to decide about the skill. */
  onLook: (skillRef: string) => void;
  onClose: () => void;
}

/** What the form starts from. */
interface Source { entry: SkillEntry | null; text: string }
type Failure = Extract<CatalogResult<object>, { ok: false }>;

const SCOPE_LABELS: Record<SkillScope, MessageKey> = { user: 'Wszystkie projekty', project: 'Ten projekt' };

interface FormProps extends Omit<SkillEditorProps, 'target'> {
  kind: SkillEditorTarget['kind'];
  source: Source;
  /** Something typed or a save on its way: the file is not read again under it. */
  hold: { current: boolean };
  onReload: () => void;
}

function SkillForm({ kind, source, projectId, skills, titleOf, hold, onReload, onLook, onClose }: FormProps) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const isEdit = kind === 'edit';
  const [initial] = useState(() => {
    if (kind !== 'copy' || !source.entry) return { name: '', scope: 'user' as SkillScope, text: source.text };
    const { name: from, scope } = source.entry;
    const name = copyName(from, skills.filter((skill) => skill.scope === scope).map((skill) => skill.name));
    return { name, scope, text: withSkillName(source.text, name) };
  });
  const [form, setForm] = useState(initial);
  const [isBusy, setBusy] = useState(false);
  const [isTried, setTried] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const lessonField = useRef<HTMLTextAreaElement>(null);

  const isDirty = (Object.keys(form) as (keyof typeof form)[]).some((key) => form[key] !== initial[key]);
  hold.current = isDirty || isBusy;
  useUnsavedEdits(isDirty);
  const change = (part: Partial<typeof form>) => setForm((now) => ({ ...now, ...part }));
  // The name of the folder, by which the agents call it.
  const plain = plainName(form.name);
  const rename = (name: string) => setForm((now) => ({ ...now, name, text: kind === 'copy' && plainName(name) ? withSkillName(now.text, plainName(name)) : now.text }));

  const isNameWrong = !isEdit && !isSkillName(plain);
  const description = kind === 'new' ? descriptionFrom(form.text) : '';
  const isLessonMissing = kind === 'new' && description === '';

  async function save(): Promise<void> {
    if (isBusy) return;
    setTried(true);
    if (isNameWrong || isLessonMissing) {
      (isNameWrong ? nameField : lessonField).current?.focus();
      return;
    }
    setBusy(true);
    const skillRef = isEdit ? source.entry!.skillRef : form.scope === 'project' ? `project:${projectId}:${plain}` : `user:${plain}`;
    const text = kind === 'new' ? newSkillText(plain, description, form.text) : form.text;
    const result = await request(() => window.mc.skills.save(skillRef, text, isEdit ? source.entry!.hash : null));
    setBusy(false);
    if (result.ok) onClose();
    else setFailure(result);
  }

  async function close(): Promise<void> {
    const mayDiscard = !isDirty || await confirm({
      title: tr('Odrzucić niezapisane zmiany?'),
      message: tr('Zmiany w tej umiejętności nie zostały zapisane.'),
      confirmLabel: tr('Odrzuć zmiany'),
      tone: 'danger',
    });
    if (mayDiscard) onClose();
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (!matchesShortcut('modal.save', e.nativeEvent)) return;
    e.preventDefault();
    e.stopPropagation();
    void save();
  }

  const problems = failure ? failure.problems ?? [] : isEdit ? realProblems(source.entry!) : [];
  const problemList = problems.length > 0 && <ul className="catalog-skill__problems">{problems.map((p, i) => <li key={i}>{skillProblemText(p)}</li>)}</ul>;
  let notice: ReactNode = null;
  if (failure?.code === 'conflict') {
    notice = (
      <Callout tone="warning" title={tr('Plik zmienił się poza unimux.')} actions={<Button size="sm" onClick={onReload} testId="skill-editor-reload">{tr('Wczytaj ponownie')}</Button>} testId="skill-editor-conflict">
        {tr('Twoje zmiany nie są zapisane. Wczytanie pliku je odrzuci.')}
      </Callout>
    );
  } else if (failure) {
    notice = <Callout tone="danger" title={tr(SKILL_ERRORS[failure.code])} testId="skill-editor-error">{problemList || undefined}</Callout>;
  } else if (problemList) {
    notice = <Callout tone="warning" testId="skill-editor-problems">{problemList}</Callout>;
  }

  const live = isEdit ? skills.find(({ skillRef }) => skillRef === source.entry!.skillRef) ?? source.entry! : null;

  return (
    <Dialog
      open
      size={kind === 'new' ? 'lg' : 'xl'}
      onClose={() => void close()}
      dismissable={!isBusy}
      title={live ? titleOf(live) : tr('Nowa umiejętność')}
      testId="skill-editor"
      className="catalog-skill-editor"
      initialFocus={isEdit ? 'dialog' : nameField}
      onKeyDown={onKeyDown}
      footer={(
        <>
          <Button disabled={isBusy} onClick={() => void close()} testId="skill-editor-cancel">{tr('Anuluj')}</Button>
          <Button variant="primary" loading={isBusy} onClick={() => void save()} testId="skill-editor-save">{tr('Zapisz')}</Button>
        </>
      )}
    >
      <div className={kind === 'new' ? 'catalog-skill-editor__form is-new' : 'catalog-skill-editor__form'}>
        {notice}
        {!isEdit && (
          <div className="catalog-skill-editor__pair">
            <Field label={tr('Nazwa')} hint={plain !== '' && plain !== form.name ? plain : undefined} error={isTried && isNameWrong ? tr(plain === '' ? 'Podaj nazwę' : NAME_PROBLEM) : null}>
              <Input ref={nameField} value={form.name} onChange={rename} testId="skill-editor-name" />
            </Field>
            {projectId && (
              <div className="catalog-skill-editor__scope">
                <span className="ui-field__label">{tr('Miejsce')}</span>
                <SegmentedControl
                  ariaLabel={tr('Miejsce')}
                  value={form.scope}
                  options={(['user', 'project'] as const).map((value) => ({ value, label: tr(SCOPE_LABELS[value]), testId: `skill-editor-scope-${value}` }))}
                  onChange={(scope: SkillScope) => change({ scope })}
                />
              </div>
            )}
          </div>
        )}
        {kind === 'copy' && <p className="catalog-skill-editor__hint">{tr('Kopia ma tylko plik SKILL.md, bez innych plików umiejętności.')}</p>}
        {kind === 'new' ? (
          <Field className="catalog-skill-editor__lesson" label={tr('Czego ma nauczyć agenta?')} error={isTried && isLessonMissing ? tr('Napisz, czego ma nauczyć agenta') : null}>
            <Textarea ref={lessonField} value={form.text} onChange={(text) => change({ text })} rows={8} autoGrow maxRows={18} placeholder={tr('Kiedy po nią sięgnąć i co wtedy zrobić')} testId="skill-editor-text" />
          </Field>
        ) : (
          <div className="catalog-skill-editor__text">
            <span className="ui-field__label" aria-hidden="true">{tr('Instrukcje')}</span>
            <LazyTextCodeEditor value={form.text} language="markdown" onChange={(text) => change({ text })} ariaLabel={tr('Instrukcje')} onKeyDown={onKeyDown} />
          </div>
        )}
        {live && <SkillReaders skill={live} onLook={() => onLook(live.skillRef)} />}
      </div>
    </Dialog>
  );
}

export function SkillEditor({ target, ...props }: SkillEditorProps) {
  const { onClose } = props;
  const skillRef = target.kind === 'new' ? null : target.skillRef;
  const [source, setSource] = useState<Source | null>(skillRef === null ? { entry: null, text: '' } : null);
  const [reads, setReads] = useState(0);
  const hold = useRef(false);
  // Open also while the form is away for a new read of the file.
  useUnsavedEdits(false);

  useEffect(() => {
    if (skillRef === null) return;
    let isClosed = false;
    let lastRead = 0;
    const read = async () => {
      const id = ++lastRead;
      const result = await request(() => window.mc.skills.read(skillRef));
      if (isClosed || id !== lastRead || hold.current) return;
      if (result.ok) {
        setSource({ entry: result.entry, text: result.text });
        return;
      }
      saySkillError(result.code);
      onClose();
    };
    hold.current = false;
    void read();
    // A copy is made of the file as it was when it was asked for.
    const off = target.kind === 'edit' ? window.mc.on('skills:changed', () => { if (!hold.current) void read(); }) : null;
    return () => {
      isClosed = true;
      off?.();
    };
  }, [skillRef, target.kind, reads]);

  if (source === null) return null;
  const reload = () => {
    setSource(null);
    setReads((n) => n + 1);
  };
  // Another file on the disk fills the form anew.
  return <SkillForm {...props} key={source.entry?.hash ?? 'new'} kind={target.kind} source={source} hold={hold} onReload={reload} />;
}
