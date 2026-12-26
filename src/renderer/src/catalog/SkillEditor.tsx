/** The editor of a skill: what it teaches in plain words, for a new one, a copy or one written so, or the file as it is. */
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
import { copyName } from './agentForm';
import { skillNameOf } from './newAgent';
import { sayFailedCopies, saySkillError, SKILL_ERRORS, skillProblemText } from './skillActions';
import { SkillReaders, type CopyQuestion } from './SkillCopies';
import { realProblems, skillFileOf, withSkillName, writtenIn } from './skillsView';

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
  onLook: (skillRef: string, about: CopyQuestion) => void;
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
  const namesIn = (scope: SkillScope) => skills.filter((skill) => skill.scope === scope).map((skill) => skill.name);
  const [initial] = useState(() => {
    const written = kind === 'new' ? '' : writtenIn(source.text);
    if (kind !== 'copy' || !source.entry) return { name: '', scope: 'user' as SkillScope, file: source.text, written };
    const { name: from, scope } = source.entry;
    const name = copyName(from, namesIn(scope));
    return { name, scope, file: withSkillName(source.text, name), written };
  });
  /** The whole file is shown: its head says more than what the user wrote, or they asked for it. */
  const [isFile, setFile] = useState(initial.written === null);
  const [form, setForm] = useState({ name: initial.name, scope: initial.scope, text: initial.written ?? initial.file });
  const [isBusy, setBusy] = useState(false);
  const [isTried, setTried] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const lessonField = useRef<HTMLTextAreaElement>(null);
  const body = useRef<HTMLDivElement>(null);

  const isSameText = form.text === (isFile ? initial.file : initial.written);
  const isDirty = !isSameText || form.name !== initial.name || form.scope !== initial.scope;
  hold.current = isDirty || isBusy;
  useUnsavedEdits(isDirty);
  const change = (part: Partial<typeof form>) => setForm((now) => ({ ...now, ...part }));
  // The name of the folder, by which the agents call it.
  const folderOf = (name: string) => skillNameOf(name, namesIn(form.scope));
  const plain = isEdit ? source.entry!.name : folderOf(form.name);
  const rename = (name: string) => change({ name, ...(isFile && folderOf(name) ? { text: withSkillName(form.text, folderOf(name)) } : {}) });

  const isNameWrong = plain === '';
  /** What is written; `null` without a word of what the skill is for. */
  function fileText(): string | null {
    if (isEdit && isSameText) return source.text;
    return isFile ? (isEdit ? form.text : withSkillName(form.text, plain)) : skillFileOf(plain || 'skill', form.text);
  }
  const text = fileText();
  const isLessonMissing = text === null;

  function showFile(): void {
    change({ text: text ?? initial.file });
    setFile(true);
    // The button goes with the field.
    body.current?.closest<HTMLElement>('[data-testid="skill-editor"]')?.focus();
  }

  async function save(): Promise<void> {
    if (isBusy) return;
    setTried(true);
    if (isNameWrong || text === null) {
      (isNameWrong ? nameField : lessonField).current?.focus();
      return;
    }
    setBusy(true);
    const skillRef = isEdit ? source.entry!.skillRef : form.scope === 'project' ? `project:${projectId}:${plain}` : `user:${plain}`;
    const result = await request(() => window.mc.skills.save(skillRef, text, isEdit ? source.entry!.hash : null));
    setBusy(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    sayFailedCopies(result.entry);
    onClose();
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
      size={isFile ? 'xl' : 'lg'}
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
      <div ref={body} className={isFile ? 'catalog-skill-editor__form' : 'catalog-skill-editor__form is-short'}>
        {notice}
        {!isEdit && (
          <div className="catalog-skill-editor__pair">
            <Field label={tr('Nazwa')} hint={plain !== '' && plain !== form.name ? tr('Agenci zobaczą ją jako: {name}', { name: plain }) : undefined} error={isTried && isNameWrong ? tr('Podaj nazwę') : null}>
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
        {!isFile ? (
          <Field className="catalog-skill-editor__lesson" label={tr('Czego ma nauczyć agenta?')} error={isTried && isLessonMissing ? tr('Napisz, czego ma nauczyć agenta') : null}>
            <Textarea ref={lessonField} value={form.text} onChange={(text) => change({ text })} rows={8} autoGrow maxRows={18} placeholder={tr('Kiedy po nią sięgnąć i co wtedy zrobić')} testId="skill-editor-text" />
          </Field>
        ) : (
          <div className="catalog-skill-editor__text">
            <span className="ui-field__label" aria-hidden="true">{tr('Instrukcje')}</span>
            <LazyTextCodeEditor value={form.text} language="markdown" onChange={(text) => change({ text })} ariaLabel={tr('Instrukcje')} onKeyDown={onKeyDown} />
          </div>
        )}
        {!isFile && kind !== 'new' && <Button variant="link" size="sm" className="catalog-skill-editor__whole" onClick={showFile} testId="skill-editor-file">{tr('Pokaż cały plik')}</Button>}
        {live && <SkillReaders skill={live} onLook={(about) => onLook(live.skillRef, about)} />}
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
