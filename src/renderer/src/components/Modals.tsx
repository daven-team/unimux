import { matchesShortcut, shortcutText } from '../shortcuts';
import { tr, useI18n } from '../i18n';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { describeLayout } from '../../../shared/layout';
import {
  deleteArchived, getProfile, PROJECT_COLORS, removeSnippet, uid, updateProject, upsertSnippet,
} from '../../../shared/state';
import { fuzzyFilter } from '../../../shared/fuzzy';
import { normalizePanelWidth } from '../../../shared/panels';
import { splitAddress } from '../../../shared/linkTrust';
import type { ProjectIcon, SessionInfo, Snippet } from '../../../shared/types';
import { restoreArchived, resumeSession } from '../actions';
import { closeDialog, closeModal, setUi, update, useStore, type Dialog } from '../store';
import { AuthModal } from './AuthModal';
import { closeInstall, InstallModal } from './InstallModal';
import { ChangelogModal } from './Changelog';
import { ConversationSearch } from './ConversationSearch';
import { ConvExportDialog } from './ConvExportDialog';
import { FindReplaceModal } from './FindReplace';
import { GridDialog } from './GridDialog';
import { BroadcastDialog } from './ssh/BroadcastDialog';
import { AgentPromptDialog } from './AgentPromptDialog';
import { DbConnectionEditor } from './db/DbConnectionEditor';
import { ProjectIconView } from './ProjectIcon';
import { FilePreview } from './FilePreview';
import { formatAgo } from '../../../shared/i18n';
import { CODE_LANGUAGES, codeLanguageLabel, normalizeCodeLanguage } from '../../../shared/codeLanguages';
import { fillSnippetVars, SNIPPET_BUILTINS } from '../../../shared/snippetVars';
import { LazyTextCodeEditor } from './LazyTextCodeEditor';
import { fillTokens } from './PanelEmpty';
import {
  Badge, Button, Callout, Checkbox, ConfirmDialog, Dialog as UiDialog, EmptyState, Field, Icon, IconButton, Input, Item, Kbd, PanelList, Select, Tabs, useLayer,
} from '../ui';
import './modals.css';

/**
 * The scrim of a dialog that is not on the Dialog primitive yet: the same layer stack as the primitives (Esc closes the top layer
 * only, so a question or a list opened from the dialog goes first), a press beside the dialog closes it. With `overDialogs` it is
 * on the layer of the Dialog primitive, after an already open one in the body, so it paints above the dialog it was opened from.
 */
function DialogScrim({ onEscape, onPressOutside, overDialogs = false, children }: { onEscape: () => void; onPressOutside: () => void; overDialogs?: boolean; children: ReactNode }) {
  const layer = useLayer(true, onEscape);
  const scrim = (
    <div data-testid="modal-overlay" className={overDialogs ? 'modals-scrim is-over-dialogs' : 'modals-scrim'} onMouseDown={(e) => { if (e.target === e.currentTarget && layer.wasTopAtPress(e.target)) onPressOutside(); }}>
      {children}
    </div>
  );
  return overDialogs ? createPortal(scrim, document.body) : scrim;
}

/** A named group of controls in a dialog (a palette, a preview); `end` sits at the right of the name. */
function Group({ label, end, children }: { label: string; end?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="modals-group">
      <div className="modals-group-head"><span id={id} className="modals-group-label">{label}</span>{end}</div>
      {children}
    </div>
  );
}

/** The dialogs on the Dialog primitive: they bring their own scrim and layer. */
const ON_DIALOG: ReadonlySet<string> = new Set(['history', 'snippet', 'project', 'grid', 'convExport', 'agentPrompt']);

export function Modals() {
  const modal = useStore((st) => st.ui.modal);
  const dialog = useStore((st) => st.ui.dialog);
  const install = useStore((st) => st.ui.install);

  // A running install is never dismissed by accident (its X asks to cancel).
  const leaveInstall = () => { if (!install?.locked) closeInstall(); };

  return (
    <>
      {modal?.kind === 'history' && <HistoryModal projectId={modal.projectId} />}
      {modal?.kind === 'snippet' && <SnippetEditor key={modal.snippetId ?? modal.projectId ?? 'new'} snippetId={modal.snippetId} projectId={modal.projectId} />}
      {modal?.kind === 'project' && <ProjectEditor key={modal.projectId} projectId={modal.projectId} />}
      {modal?.kind === 'grid' && <GridDialog projectId={modal.projectId} />}
      {modal?.kind === 'convExport' && <ConvExportDialog source={modal.source} back={modal.back} />}
      {modal?.kind === 'agentPrompt' && <AgentPromptDialog tabId={modal.tabId} />}
      {modal && !ON_DIALOG.has(modal.kind) && (
        <DialogScrim onEscape={closeModal} onPressOutside={closeModal}>
          {modal.kind === 'changelog' && <ChangelogModal />}
          {modal.kind === 'conversations' && <ConversationSearch restore={!!modal.restore} />}
          {modal.kind === 'search' && <FindReplaceModal key={modal.projectId} projectId={modal.projectId} />}
          {modal.kind === 'file' && <FilePreview projectId={modal.projectId} relativePath={modal.relativePath} />}
          {modal.kind === 'broadcast' && <BroadcastDialog key={modal.tabId} projectId={modal.projectId} tabId={modal.tabId} />}
          {modal.kind === 'dbConnection' && <DbConnectionEditor key={modal.connectionId ?? 'new'} connectionId={modal.connectionId} kind={modal.dbKind} />}
          {modal.kind === 'auth' && <AuthModal key={`${modal.provider}:${JSON.stringify(modal.target)}`} provider={modal.provider} target={modal.target} />}
        </DialogScrim>
      )}
      {/* The install dialog opens over the sign-in dialog and the new grid dialog. */}
      {install && <DialogScrim overDialogs onEscape={leaveInstall} onPressOutside={leaveInstall}><InstallModal key={install.cli} cli={install.cli} /></DialogScrim>}
      {dialog && <DialogView key={dialog.id} dialog={dialog} />}
    </>
  );
}

type ConfirmState = Extract<Dialog, { kind: 'confirm' }>;

function DialogView({ dialog }: { dialog: Dialog }) {
  if (dialog.kind === 'snippetVars') return <SnippetVarsDialog dialog={dialog} />;
  if (dialog.kind === 'prompt') return <PromptDialog dialog={dialog} />;
  const [action, second] = dialog.actions;
  // One plain main answer is the ConfirmDialog, focused on that answer. A removal keeps its own dialog: it opens on Cancel, so an
  // Enter typed as it appears never confirms it.
  const plain = !second && action?.primary && !action.danger && !action.side && !action.hint && !action.title && !dialog.check && !dialog.groups && !dialog.url;
  if (!plain) return <ChoiceDialog dialog={dialog} />;
  return (
    <ConfirmDialog
      open
      title={dialog.title}
      message={dialog.body}
      confirmLabel={action.label}
      cancelLabel={dialog.cancelLabel}
      onConfirm={() => dialog.onChoose(action.value, false)}
      onCancel={closeDialog}
    />
  );
}

/** A question with one line of text for an answer: Enter submits it. */
function PromptDialog({ dialog }: { dialog: Extract<Dialog, { kind: 'prompt' }> }) {
  const { tr } = useI18n();
  const [value, setValue] = useState(dialog.value);
  return (
    <UiDialog
      open
      onClose={closeDialog}
      title={dialog.title}
      size="sm"
      testId="dialog-prompt"
      footer={<>
        <Button testId="dialog-prompt-cancel" onClick={closeDialog}>{tr("Anuluj")}</Button>
        <Button testId="dialog-prompt-ok" variant="primary" onClick={() => dialog.onSubmit(value)}>OK</Button>
      </>}
    >
      <Input
        testId="dialog-prompt-input"
        autoFocus
        aria-label={dialog.title}
        value={value}
        placeholder={dialog.placeholder}
        onFocus={(e) => e.target.select()}
        onChange={setValue}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); dialog.onSubmit(value); } }}
      />
    </UiDialog>
  );
}

/** A question with several answers, a check, an address or a grouped list, or whose only answer removes something. */
function ChoiceDialog({ dialog }: { dialog: ConfirmState }) {
  const { tr } = useI18n();
  const [checked, setChecked] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const textId = useId();
  // Exactly one button is `confirm-ok`: the first primary action, else the last main (non-left) action.
  const mainActions = dialog.actions.filter((a) => a.side !== 'left');
  const okValue = (mainActions.find((a) => a.primary) ?? mainActions[mainActions.length - 1])?.value;
  const address = dialog.url ? splitAddress(dialog.url) : null;
  return (
    <UiDialog
      open
      onClose={closeDialog}
      title={dialog.title}
      testId="dialog-confirm"
      describedBy={dialog.body ? textId : undefined}
      initialFocus={cancel}
      footer={<>
        {dialog.actions.filter((a) => a.side === 'left').map((a) => (
          <Button key={a.value} testId={`confirm-action-${a.value}`} variant="ghost" className="modals-foot-left" title={a.title} data-value={a.value} onClick={() => dialog.onChoose(a.value, checked)}>{a.label}</Button>
        ))}
        <Button ref={cancel} testId="confirm-cancel" onClick={closeDialog}>{dialog.cancelLabel ?? tr("Anuluj")}</Button>
        {mainActions.map((a) => (
          <Button
            key={a.value}
            testId={a.value === okValue ? 'confirm-ok' : `confirm-action-${a.value}`}
            variant={a.danger ? 'danger' : a.primary ? 'primary' : 'secondary'}
            className="modals-confirm-action"
            autoFocus={a.primary}
            title={a.title}
            data-value={a.value}
            data-danger={a.danger || undefined}
            onClick={() => dialog.onChoose(a.value, checked)}
          >
            {a.label}{a.hint && <> <Kbd combo={a.hint} /></>}
          </Button>
        ))}
      </>}
    >
      {address && <div className="modals-confirm-url">{address.before}<b>{address.host}</b>{address.after}</div>}
      {dialog.body && <div id={textId} className="modals-confirm-text">{dialog.body}</div>}
      {dialog.groups && dialog.groups.length > 0 && (
        <ul data-testid="uw-groups" className="uw-groups">
          {dialog.groups.map((g) => (
            <li key={g.key} className={`uw-group uw-${g.tone}`} data-group={g.key}>
              <div className="uw-title">{g.title}</div>
              {g.names.length > 0 && <div className="uw-names">{g.names.join(', ')}</div>}
              <div className="uw-note">{g.note}</div>
            </li>
          ))}
        </ul>
      )}
      {dialog.check && <Checkbox testId="dialog-confirm-check" className="modals-confirm-check" checked={checked} onChange={setChecked} label={dialog.check} />}
    </UiDialog>
  );
}

/** The values of a snippet's variables before it is sent (snippetSend.ts): one field per variable and the text it gives. */
function SnippetVarsDialog({ dialog }: { dialog: Extract<Dialog, { kind: 'snippetVars' }> }) {
  const { tr } = useI18n();
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(dialog.fields.map((f) => [f.name, f.value])));
  // The built-ins are filled in per cell when sending; the preview keeps them as they are written.
  const shown = fillSnippetVars(dialog.text, { ...Object.fromEntries(dialog.builtins.map((name) => [name, `{{${name}}}`])), ...values });
  const submit = () => dialog.onSubmit(values);
  return (
    <UiDialog
      open
      onClose={closeDialog}
      title={dialog.title}
      testId="dialog-snippet-vars"
      className="modals-vars"
      footer={<>
        <Button onClick={closeDialog}>{tr("Anuluj")}</Button>
        <Button variant="primary" onClick={submit}>{tr("Wstaw")}</Button>
      </>}
    >
      <div className="modals-form">
        {dialog.fields.map((field, i) => (
          <Field key={field.name} label={field.name}>
            <Input autoFocus={i === 0} value={values[field.name] ?? ''} data-var={field.name}
              placeholder={field.fallback ? tr('Domyślnie: {value}', { value: field.fallback }) : undefined}
              onFocus={(e) => e.target.select()}
              onChange={(value) => setValues({ ...values, [field.name]: value })}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }} />
          </Field>
        ))}
        {dialog.builtins.length > 0 && (
          <p className="modals-note">
            {fillTokens(tr("Uzupełniane dla każdej komórki: {names}"), { names: <code>{dialog.builtins.map((name) => `{{${name}}}`).join(' ')}</code> })}
          </p>
        )}
        <Group label={tr("Do wysłania")}><pre className="modals-vars-preview">{shown}</pre></Group>
      </div>
    </UiDialog>
  );
}

// ── history ─────────────────────────────────────────────────────────────────

function HistoryModal({ projectId }: { projectId: string }) {
  const { tr, language } = useI18n();
  const s = useStore((st) => st.s);
  const focused = useStore((st) => st.ui.focusedCellId);
  const project = s.projects.find((p) => p.id === projectId);
  const [view, setView] = useState<'archive' | 'sessions'>('sessions');
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [q, setQ] = useState('');

  useEffect(() => {
    if (project) void window.mc.listSessions(project.path).then(setSessions);
  }, [project?.path]);

  const openIds = useMemo(() => {
    const ids = new Set<string>();
    for (const p of s.projects) for (const t of p.tabs) for (const c of t.cells) if (c.session) ids.add(c.session.id);
    return ids;
  }, [s.projects]);

  if (!project) return null;
  const isActive = s.activeProjectId === projectId;
  const list = fuzzyFilter(sessions ?? [], q, (x) => x.title, 300);
  const archive = fuzzyFilter(project.archive, q, (t) => t.name, 300);

  return (
    <UiDialog open onClose={closeModal} title={`${tr('Historia')} · ${project.name}`} size="xl" testId="dialog-history" className="modals-history">
      <Tabs
        ariaLabel={tr('Historia')}
        value={view}
        onChange={(id) => setView(id as typeof view)}
        tabs={[
          { id: 'sessions', label: `${tr("Czaty Claude / Codex")}${sessions ? ` (${sessions.length})` : ''}` },
          { id: 'archive', label: tr('Zamknięte gridy ({count})', { count: project.archive.length }) },
        ]}
      />
      <Input autoFocus aria-label={tr("Szukaj…")} placeholder={tr("Szukaj…")} value={q} onChange={setQ} />
      {view === 'archive' && archive.length > 0 && (
        <PanelList ariaLabel={tr('Historia')} className="modals-history-list">
          {archive.map((t) => (
            <Item
              key={t.id}
              title={t.name}
              description={describeLayout(t.layout)}
              meta={<>
                {t.cells.slice(0, 6).map((c) => <CliBadge key={c.id} cli={getProfile(s, c.profileId).cli} />)}
                {t.cells.length > 6 && <span>+{t.cells.length - 6}</span>}
                <span>{formatAgo(language, t.closedAt)}</span>
              </>}
              actions={<>
                <Button size="sm" variant="primary" onClick={() => { closeModal(); restoreArchived(projectId, t.id); }}>{tr("Przywróć")}</Button>
                <IconButton size="sm" icon="close" label={tr("Usuń z historii")} onClick={() => update((st) => deleteArchived(st, projectId, t.id))} />
              </>}
            />
          ))}
        </PanelList>
      )}
      {view === 'archive' && !project.archive.length && <EmptyState icon="history" title={tr("Zamknięte zakładki pojawią się tutaj razem z rozmowami, które w nich były.")} />}
      {view === 'sessions' && !sessions && <p className="modals-note">{tr("Wczytywanie…")}</p>}
      {view === 'sessions' && list.length > 0 && (
        <PanelList ariaLabel={tr("Czaty Claude / Codex")} className="modals-history-list">
          {list.map((x) => (
            <Item
              key={x.cli + x.id}
              media={<CliBadge cli={x.cli} />}
              title={<span title={x.title}>{x.title}</span>}
              meta={<>
                {x.worktree && <Badge tone={x.worktree.exists ? 'accent' : 'neutral'} title={x.worktree.path}>
                  {x.worktree.exists ? tr('worktree {name}', { name: x.worktree.label }) : tr('worktree {name} (usunięty)', { name: x.worktree.label })}
                </Badge>}
                {openIds.has(x.id) && <Badge tone="accent">{tr("otwarta")}</Badge>}
                <span>{formatAgo(language, x.updatedAt)}</span>
              </>}
              actions={<>
                {isActive && focused && <Button size="sm" onClick={() => { closeModal(); resumeSession(x, 'cell'); }}>{tr("W aktywnej")}</Button>}
                {isActive && <Button size="sm" onClick={() => { closeModal(); resumeSession(x, 'newCell'); }}>{tr("Nowa komórka")}</Button>}
                <Button size="sm" variant="primary" disabled={!isActive} onClick={() => { closeModal(); resumeSession(x, 'newTab'); }}>{tr("Nowa zakładka")}</Button>
              </>}
            />
          ))}
        </PanelList>
      )}
      {view === 'sessions' && sessions && !sessions.length && <EmptyState icon="history" title={tr("Brak zapisanych rozmów Claude/Codex dla tego folderu.")} />}
    </UiDialog>
  );
}

/** The agent of a conversation or a closed cell, in its colour; a plain shell stays neutral. */
function CliBadge({ cli }: { cli: string }) {
  return cli === 'shell' ? <Badge>{cli}</Badge> : <Badge provider={cli}>{cli}</Badge>;
}

const SNIPPET_EMOJIS = ['🔍', '🧪', '🐛', '✨', '📝', '🚀', '♻️', '🔒', '📦', '🎨', '⚡', '🧹', '💬', '📊', '🛠️', '✅', '🔥', '🧠', '📋'];

// ── snippet editor ──────────────────────────────────────────────────────────

function SnippetEditor({ snippetId, projectId }: { snippetId: string | null; projectId?: string }) {
  const { tr } = useI18n();
  const s = useStore((st) => st.s);
  const existing = s.snippets.find((x) => x.id === snippetId);
  const [draft, setDraft] = useState<Snippet>(existing ?? { id: uid(), name: '', text: '', autoSend: false, projectId });
  const project = s.projects.find((p) => p.id === s.activeProjectId);
  const language = normalizeCodeLanguage(draft.language) ?? 'shell';
  const save = () => {
    if (!draft.text.trim()) return;
    // Shell is the default and is not stored.
    const { language: _language, ...rest } = draft;
    const saved: Snippet = language === 'shell' ? rest : { ...rest, language };
    update((st) => upsertSnippet(st, { ...saved, name: draft.name.trim() || draft.text.trim().split('\n')[0].slice(0, 40) }));
    closeModal();
  };
  return (
    <UiDialog
      open
      onClose={closeModal}
      title={existing ? tr("Edytuj snippet") : tr("Nowy snippet")}
      testId="dialog-snippet"
      footer={<>
        {existing && <Button variant="danger" className="modals-foot-left" onClick={() => { update((st) => removeSnippet(st, existing.id)); closeModal(); }}>{tr("Usuń")}</Button>}
        <Button onClick={closeModal}>{tr("Anuluj")}</Button>
        <Button variant="primary" onClick={save}>{tr("Zapisz")} {shortcutText('modal.save') && <Kbd combo={shortcutText('modal.save')} />}</Button>
      </>}
    >
      <div className="modals-form">
        <Field label={tr("Nazwa")}>
          <Input autoFocus value={draft.name} placeholder={tr("np. Review zmian")} onChange={(name) => setDraft({ ...draft, name })} />
        </Field>
        <Group label={tr("Treść promptu")} end={(
          <Select className="modals-snippet-language" value={language} aria-label={tr("Język snippetu")} title={tr("Język snippetu")}
            onChange={(e) => setDraft({ ...draft, language: e.target.value })}>
            {CODE_LANGUAGES.map((l) => <option key={l.id} value={l.id}>{l.id === 'text' ? tr("Zwykły tekst") : codeLanguageLabel(l.id)}</option>)}
          </Select>
        )}>
          <LazyTextCodeEditor className="modals-snippet-code" value={draft.text} language={language} markVariables ariaLabel={tr("Treść promptu")}
            onChange={(text) => setDraft((d) => ({ ...d, text }))} onKeyDown={(e) => { if (matchesShortcut('modal.save', e)) { e.preventDefault(); e.stopPropagation(); save(); } }} />
          <p className="modals-note">
            {fillTokens(tr("Zmienne: {example} pyta o wartość przy wysyłaniu, {builtins} wstawia aplikacja."), {
              example: <code>{`{{${tr("nazwa")}:${tr("domyślna")}}}`}</code>,
              builtins: <code>{SNIPPET_BUILTINS.map((name) => `{{${name}}}`).join(' ')}</code>,
            })}
          </p>
        </Group>
        <Group label={tr("Kolor")}>
          <div className="modals-colors">
            <button type="button" title={tr("Bez koloru")} aria-label={tr("Bez koloru")} aria-pressed={!draft.color} onClick={() => setDraft({ ...draft, color: undefined })} />
            {PROJECT_COLORS.map((c) => (
              <button key={c} type="button" style={{ background: c }} aria-label={tr('Kolor {color}', { color: c })} aria-pressed={draft.color === c} onClick={() => setDraft({ ...draft, color: c })} />
            ))}
          </div>
        </Group>
        <Group label={tr("Ikona")}>
          <div className="modals-icons">
            <button type="button" title={tr("Bez ikony")} aria-label={tr("Bez ikony")} aria-pressed={!draft.icon} onClick={() => setDraft({ ...draft, icon: undefined })}><Icon name="close" size={14} /></button>
            {SNIPPET_EMOJIS.map((e) => (
              <button key={e} type="button" aria-label={tr('Ikona {icon}', { icon: e })} aria-pressed={draft.icon === e} onClick={() => setDraft({ ...draft, icon: e })}>{e}</button>
            ))}
          </div>
        </Group>
        <Checkbox checked={draft.autoSend} onChange={(autoSend) => setDraft({ ...draft, autoSend })} label={tr("Od razu wyślij (Enter po wklejeniu)")} />
        {project && (
          <Checkbox checked={!!draft.projectId} onChange={(only) => setDraft({ ...draft, projectId: only ? project.id : undefined })}
            label={tr('Tylko w projekcie „{name}”', { name: project.name })} />
        )}
      </div>
    </UiDialog>
  );
}

// ── project editor ──────────────────────────────────────────────────────────

const EMOJIS = ['📁', '🚀', '🤖', '⚡', '🔥', '🎯', '💎', '🧠', '🛠️', '🌐', '📦', '🎮', '🧪', '📊', '💬', '🔒', '🎨', '🦄', '🐙', '☕'];

/** Downscales an image file to a 96×96 PNG data URL (keeps state.json small). */
function readIcon(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const size = 96;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx || !img.width || !img.height) throw new Error(tr("Nie udało się odczytać obrazka"));
        const scale = Math.max(size / img.width, size / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
        resolve(canvas.toDataURL('image/png'));
      } catch (error) {
        reject(error);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(tr("Nie udało się wczytać obrazka. Wybierz plik PNG, JPG, GIF, WebP lub SVG."))); };
    img.src = url;
  });
}

function ProjectEditor({ projectId }: { projectId: string }) {
  const { tr } = useI18n();
  const project = useStore((st) => st.s.projects.find((p) => p.id === projectId));
  const listWidth = useStore((st) => normalizePanelWidth(st.s.sidebarWidth, 'sidebar'));
  const [name, setName] = useState(project?.name ?? '');
  const [color, setColor] = useState(project?.color ?? PROJECT_COLORS[0]);
  const [icon, setIcon] = useState<ProjectIcon | undefined>(project?.icon);
  const [path, setPath] = useState(project?.path ?? '');
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  if (!project) return null;
  const save = () => {
    if (!name.trim() || uploading) return;
    update((st) => updateProject(st, projectId, { name: name.trim(), color, icon, path }));
    if (path !== project.path) setUi((ui) => {
      const missingPaths = { ...ui.missingPaths };
      delete missingPaths[projectId];
      return { missingPaths };
    });
    closeModal();
  };
  const preview = { name, color, icon };
  return (
    <UiDialog
      open
      onClose={closeModal}
      title={tr("Edytuj projekt")}
      testId="dialog-project"
      onKeyDown={(e) => { if (matchesShortcut('modal.save', e)) { e.preventDefault(); save(); } }}
      footer={<>
        <Button variant="ghost" className="modals-foot-left" onClick={async () => {
          try {
            const selected = await window.mc.pickFolder();
            if (selected) setPath(selected);
          } catch {
            setError(tr("Nie udało się otworzyć wyboru folderu."));
          }
        }}>{tr("Zmień folder…")}</Button>
        <Button onClick={closeModal}>{tr("Anuluj")}</Button>
        <Button variant="primary" disabled={!name.trim() || uploading} onClick={save}>{tr("Zapisz")}</Button>
      </>}
    >
      <div className="modals-form">
        <input ref={fileInput} hidden type="file" accept="image/*" disabled={uploading} aria-label={tr("Wgraj własną ikonę")} onChange={async (e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (!file) return;
          setUploading(true);
          setError('');
          try {
            setIcon({ kind: 'image', dataUrl: await readIcon(file) });
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : tr("Nie udało się wczytać ikony."));
          } finally {
            setUploading(false);
          }
        }} />
        <div className="modals-project-head">
          <span className="modals-avatar">
            <button type="button" title={tr("Kliknij, aby wybrać własną ikonę")} aria-label={tr("Wybierz własną ikonę projektu")} disabled={uploading} onClick={() => fileInput.current?.click()}>
              <ProjectIconView project={preview} size="xl" />
              <span className="modals-avatar-edit"><Icon name="edit" size={12} /></span>
            </button>
          </span>
          <div className="modals-project-main">
            <Field label={tr("Nazwa")} htmlFor="project-name">
              <Input autoFocus value={name} onChange={setName} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }} />
            </Field>
            <span className="modals-project-path" title={path}>{path}</span>
            <div className="modals-project-actions">
              <Button size="sm" disabled={uploading} onClick={() => fileInput.current?.click()}>{uploading ? tr("Wczytywanie…") : tr("Wgraj własną ikonę") + '…'}</Button>
              {icon && <Button size="sm" variant="ghost" onClick={() => setIcon(undefined)}>{tr("Użyj inicjału")}</Button>}
            </div>
          </div>
        </div>
        {error && <Callout tone="danger">{error}</Callout>}
        <Group label={tr("Podgląd na liście projektów")}>
          {/* As wide as the list of the sidebar (the dialog renders outside the parts that carry its width). */}
          <div className="modals-project-sample" style={{ width: listWidth }}>
            <Item selected media={<><Icon name="grip" size={12} /><ProjectIconView project={preview} /></>} title={name.trim() || tr("Nazwa projektu")} />
          </div>
        </Group>
        <Group label={tr("Kolor")}>
          <div className="modals-colors">
            {PROJECT_COLORS.map((c) => (
              <button key={c} type="button" style={{ background: c }} title={c} aria-label={tr('Kolor {color}', { color: c })} aria-pressed={c === color} onClick={() => setColor(c)} />
            ))}
          </div>
        </Group>
        <Group label={tr("Ikona")}>
          <div className="modals-icons">
            <button type="button" title={tr("Inicjał projektu")} aria-label={tr("Inicjał projektu")} aria-pressed={!icon} onClick={() => setIcon(undefined)}>{name.trim().charAt(0).toUpperCase() || '?'}</button>
            {EMOJIS.map((e) => (
              <button key={e} type="button" title={tr('Ikona {icon}', { icon: e })} aria-label={tr('Ikona {icon}', { icon: e })} aria-pressed={icon?.kind === 'emoji' && icon.value === e} onClick={() => setIcon({ kind: 'emoji', value: e })}>{e}</button>
            ))}
          </div>
        </Group>
      </div>
    </UiDialog>
  );
}
