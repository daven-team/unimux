import { matchesShortcut } from '../shortcuts';
import { tr, useI18n } from '../i18n';
import { Suspense, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { describeLayout } from '../../../shared/layout';
import { deleteArchived, getProfile, PROJECT_COLORS, updateProject } from '../../../shared/state';
import { fuzzyFilter } from '../../../shared/fuzzy';
import { providerDisplayName } from '../../../shared/providers';
import { splitAddress } from '../../../shared/linkTrust';
import type { ProjectIcon, SessionInfo } from '../../../shared/types';
import { restoreArchived, resumeSession } from '../actions';
import { shownTitle } from '../agent/machineLine';
import { leaveSettings } from '../settings/openSettings';
import { closeDialog, closeModal, setUi, update, useStore, type Dialog } from '../store';
import { AuthModal } from './AuthModal';
import { InstallModal } from './InstallModal';
import { TerminalSearch } from './TerminalSearch';
import { PromptHistory } from './PromptHistory';
import { ConversationSearch } from './ConversationSearch';
import { ConvExportDialog } from './ConvExportDialog';
import { FindReplaceModal } from './FindReplace';
import { GridDialog } from './GridDialog';
import { lazyPart } from './lazyPart';
import { BroadcastDialog } from './ssh/BroadcastDialog';
import { AgentPromptDialog } from './AgentPromptDialog';
import { ProjectIconView } from './ProjectIcon';
import { SignInDialog } from '../providers/SignInDialog';
import { FilePreview } from './FilePreview';
import { formatAgo } from '../../../shared/i18n';
import { fillSnippetVars } from '../../../shared/snippetVars';
import { fillTokens } from './PanelEmpty';
import {
  Badge, Button, Callout, Checkbox, CodeBox, ConfirmDialog, Dialog as UiDialog, EmptyState, Field, Icon, Input, Item, Kbd, PanelList, SearchField, SegmentedControl, Swatches,
} from '../ui';
import { MoreButton } from '../ui/MoreButton';
import './modals.css';
import './updater.css';

export const NewsDialog = lazyPart(() => import('./news/NewsDialog').then((m) => ({ default: m.NewsDialog })));

/** A named group of controls in a dialog (a palette, a preview), named like the fields beside it. */
function Group({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="ui-field">
      <span id={id} className="ui-field__label">{label}</span>
      {children}
    </div>
  );
}

/** The open dialog of the app: every kind is on the Dialog primitive, which brings its own scrim and layer. */
export function Modals() {
  const modal = useStore((st) => st.ui.modal);
  const dialog = useStore((st) => st.ui.dialog);
  const install = useStore((st) => st.ui.install);

  return (
    <>
      {modal?.kind === 'history' && <HistoryModal projectId={modal.projectId} />}
      {modal?.kind === 'project' && <ProjectEditor key={modal.projectId} projectId={modal.projectId} />}
      {modal?.kind === 'grid' && <GridDialog projectId={modal.projectId} />}
      {modal?.kind === 'broadcast' && <BroadcastDialog key={modal.tabId} projectId={modal.projectId} tabId={modal.tabId} />}
      {modal?.kind === 'convExport' && <ConvExportDialog source={modal.source} back={modal.back} />}
      {modal?.kind === 'agentPrompt' && <AgentPromptDialog tabId={modal.tabId} />}
      {modal?.kind === 'search' && <FindReplaceModal key={modal.projectId} projectId={modal.projectId} />}
      {modal?.kind === 'file' && <FilePreview projectId={modal.projectId} relativePath={modal.relativePath} />}
      {modal?.kind === 'providerSignIn' && <SignInDialog key={`${modal.provider} ${modal.method}`} provider={modal.provider} method={modal.method} />}
      {modal?.kind === 'changelog' && <Suspense fallback={null}><NewsDialog /></Suspense>}
      {modal?.kind === 'terminalSearch' && <TerminalSearch />}
      {modal?.kind === 'promptHistory' && <PromptHistory />}
      {modal?.kind === 'conversations' && <ConversationSearch restore={!!modal.restore} />}
      {modal?.kind === 'auth' && <AuthModal key={`${modal.provider}:${JSON.stringify(modal.target)}`} provider={modal.provider} target={modal.target} />}
      {/* The install dialog opens over the sign-in dialog and the new grid dialog. */}
      {install && <InstallModal key={install.cli} cli={install.cli} />}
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
  const plain = !second && action?.primary && dialog.cancelLabel !== null && !action.danger && !action.side && !action.hint && !action.title && !dialog.check && !dialog.groups && !dialog.url;
  if (!plain) return <ChoiceDialog dialog={dialog} />;
  return (
    <ConfirmDialog
      open
      title={dialog.title}
      message={dialog.body}
      confirmLabel={action.label}
      cancelLabel={dialog.cancelLabel ?? undefined}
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
      closeLabel={dialog.closeLabel}
      testId="dialog-confirm"
      describedBy={dialog.body ? textId : undefined}
      initialFocus={cancel}
      footer={<>
        {dialog.actions.filter((a) => a.side === 'left').map((a) => (
          <Button key={a.value} testId={`confirm-action-${a.value}`} variant="ghost" className="modals-foot-left" title={a.title} data-value={a.value} onClick={() => dialog.onChoose(a.value, checked)}>{a.label}</Button>
        ))}
        {dialog.cancelLabel !== null && <Button ref={cancel} testId="confirm-cancel" onClick={closeDialog}>{dialog.cancelLabel ?? tr("Anuluj")}</Button>}
        {mainActions.map((a) => (
          <Button
            key={a.value}
            testId={a.testId ?? (a.value === okValue ? 'confirm-ok' : `confirm-action-${a.value}`)}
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
      {address && <CodeBox className="modals-confirm-url"><span className="modals-quiet">{address.before}</span><b>{address.host}</b><span className="modals-quiet">{address.after}</span></CodeBox>}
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
      footer={<>
        <Button onClick={closeDialog}>{tr("Anuluj")}</Button>
        <Button variant="primary" onClick={submit}>{tr("Wstaw")}</Button>
      </>}
    >
      <div className="modals-form">
        {dialog.fields.map((field, i) => (
          <Field key={field.name} className="modals-vars-field" label={field.name}>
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
        <Group label={tr("Do wysłania")}><CodeBox className="modals-vars-preview" label={tr("Do wysłania")}>{shown}</CodeBox></Group>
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
    if (project) void window.mc.listSessions(project.path).then((all) => setSessions(all.map((x) => ({ ...x, title: shownTitle(x.title) }))));
  }, [project?.path]);

  const openIds = useMemo(() => {
    const ids = new Set<string>();
    for (const p of s.projects) for (const t of p.tabs) for (const c of t.cells) if (c.session) ids.add(c.session.id);
    return ids;
  }, [s.projects]);

  if (!project) return null;
  const isActive = s.activeProjectId === projectId;
  const go = (show: () => void): void => { closeModal(); leaveSettings(); show(); };
  const list = fuzzyFilter(sessions ?? [], q, (x) => x.title, 300);
  const archive = fuzzyFilter(project.archive, q, (t) => t.name, 300);

  return (
    <UiDialog open onClose={closeModal} title={`${tr('Historia')} · ${project.name}`} size="xl" testId="dialog-history" className="modals-history">
      <SegmentedControl
        tabs
        wrap
        className="modals-history-tabs"
        ariaLabel={tr('Historia')}
        value={view}
        onChange={setView}
        options={[
          { value: 'sessions', label: `${tr("Czaty Claude / Codex")}${sessions ? ` (${sessions.length})` : ''}` },
          { value: 'archive', label: tr('Zamknięte siatki ({count})', { count: project.archive.length }) },
        ]}
      />
      <SearchField className="modals-history-search" autoFocus aria-label={tr("Szukaj")} placeholder={tr("Szukaj")} value={q} onChange={setQ} />
      {view === 'archive' && archive.length > 0 && (
        <PanelList ariaLabel={tr('Historia')} className="modals-history-list">
          {archive.map((t) => (
            <Item
              key={t.id}
              title={t.name}
              description={describeLayout(t.layout)}
              onClick={() => go(() => restoreArchived(projectId, t.id))}
              meta={<>
                {t.cells.slice(0, 6).map((c) => <CliBadge key={c.id} cli={getProfile(s, c.profileId).cli} />)}
                {t.cells.length > 6 && <span>+{t.cells.length - 6}</span>}
                <span>{formatAgo(language, t.closedAt)}</span>
              </>}
              actions={<MoreButton size="sm" label={`${tr('Więcej')}: ${t.name}`} items={[
                { id: 'restore', label: tr("Przywróć"), onSelect: () => go(() => restoreArchived(projectId, t.id)) },
                { separator: true },
                { id: 'forget', label: tr("Usuń z historii"), danger: true, onSelect: () => update((st) => deleteArchived(st, projectId, t.id)) },
              ]} />}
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
              onClick={isActive ? () => go(() => resumeSession(x, 'newTab')) : undefined}
              meta={<>
                {x.worktree && <Badge tone={x.worktree.exists ? 'accent' : 'neutral'} title={x.worktree.path}>
                  {x.worktree.exists ? tr('kopia {name}', { name: x.worktree.label }) : tr('kopia {name} (usunięta)', { name: x.worktree.label })}
                </Badge>}
                {openIds.has(x.id) && <Badge tone="accent">{tr("otwarta")}</Badge>}
                <span>{formatAgo(language, x.updatedAt)}</span>
              </>}
              actions={isActive && <MoreButton size="sm" label={`${tr('Więcej')}: ${x.title}`} items={[
                { id: 'newTab', label: tr("Nowa zakładka"), onSelect: () => go(() => resumeSession(x, 'newTab')) },
                { id: 'newCell', label: tr("Nowa komórka"), onSelect: () => go(() => resumeSession(x, 'newCell')) },
                ...(focused ? [{ id: 'cell', label: tr("W aktywnej"), onSelect: () => go(() => resumeSession(x, 'cell')) }] : []),
              ]} />}
            />
          ))}
        </PanelList>
      )}
      {view === 'sessions' && sessions && !sessions.length && <EmptyState icon="history" title={tr("Brak zapisanych rozmów Claude/Codex dla tego folderu.")} />}
      {(view === 'archive' ? !archive.length && project.archive.length > 0 : !list.length && !!sessions?.length) && <p className="modals-note" role="status">{tr('Nic nie pasuje')}</p>}
    </UiDialog>
  );
}

/** The agent of a conversation or a closed cell, in its colour; a plain shell stays neutral. */
function CliBadge({ cli }: { cli: string }) {
  const { tr } = useI18n();
  return cli === 'shell' ? <Badge>{tr('Terminal')}</Badge> : <Badge provider={cli}>{providerDisplayName(cli, {})}</Badge>;
}

// ── project editor ──────────────────────────────────────────────────────────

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
        <Group label={tr("Kolor")}>
          <Swatches ariaLabel={tr("Kolor")} colors={PROJECT_COLORS} value={color} onPick={setColor} />
        </Group>
      </div>
    </UiDialog>
  );
}
