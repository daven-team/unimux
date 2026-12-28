// "Publish to GitHub" of the Git panel (VS Code's and Cursor's "Publish Branch"): a small dialog with the repository name and
// its visibility, the GitHub sign-in it needs (the one unimux stored, the GitHub CLI's, or the device flow), and progress and
// errors inline. Main creates the repository, adds it as origin and pushes the branch; the token never comes here.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  folderBaseName, isValidRepoName, sanitizeRepoName, INVALID_NAME,
  type GithubAuthStatus, type GithubDeviceStart, type GithubPublishResult, type GithubResult,
} from '../../../shared/github';
import { newRequestId } from '../../../shared/gitUi';
import { gitErrorText } from '../../../shared/gitSummary';
import { useI18n } from '../i18n';
import { toast } from '../store';
import { Button, Callout, Dialog, Field, Icon, Input, SegmentedControl, Spinner, type MenuItem } from '../ui';
import './gitPublish.css';

/**
 * Takes the Commit button's place (GitChanges' commitSlot, under the message box) while there is nothing to commit and the
 * repository has no remote.
 */
export function GitPublishButton({ disabled, onClick }: { disabled: boolean; onClick(): void }) {
  const { tr } = useI18n();
  return (
    <Button variant="primary" icon="cloud-upload" disabled={disabled} onClick={onClick} title={tr('Utwórz repozytorium na GitHubie i wyślij do niego tę gałąź')}>{tr('Opublikuj na GitHubie')}</Button>
  );
}

interface Options {
  projectId: string;
  /** The folder the repository name is suggested from: the project folder (a worktree shares its repository). */
  folder: string;
  branch: string | null;
  opts: { worktree?: string };
  /** Names the folder the panel shows. The dialog belongs to the one it was opened for. */
  place: string;
  /** The panel has read the trust and the status of that folder. */
  isReady: boolean;
  /** Something changed in the repository (published, or created with a failed push): the panel reads it again. */
  onChanged(): void;
}

/** What the "..." menu of the Git panel needs to know for the GitHub entries. */
interface MenuState { hasRemote?: boolean; initial: boolean; branch: string | null; idle: boolean }

/**
 * The dialog and the "published" line of the Git panel. `open` shows the dialog; `menu` gives the "..." menu entries: "Publish to
 * GitHub" while the repository has no remote, and "Sign out of GitHub" while unimux keeps a sign-in (it also signs later pushes).
 */
export function useGitPublish({ projectId, folder, branch, opts, place, isReady, onChanged }: Options): { open(): void; menu(state: MenuState): MenuItem[]; dialog: ReactNode; notice: ReactNode } {
  const { tr, errorText } = useI18n();
  const [shown, setShown] = useState<{ place: string; branch: string | null; opts: { worktree?: string } } | null>(null);
  const [published, setPublished] = useState<GithubPublishResult | null>(null);
  /** The login of the sign-in unimux stored ('' when unknown), or null when there is none. */
  const [stored, setStored] = useState<string | null>(null);
  const readStored = useCallback(() => {
    window.mc.github.status({ local: true }).then((s) => setStored(s.source === 'stored' ? s.login ?? '' : null), () => undefined);
  }, []);
  useEffect(() => { readStored(); }, [readStored]);
  const open = () => setShown({ place, branch, opts });
  const isHere = shown?.place === place;
  const signOut = async () => {
    try { await window.mc.github.signOut(); toast(tr('Wylogowano z GitHuba.')); }
    catch (e) { toast(tr('Git: {error}', { error: errorText(String(e)) }), 'error'); }
    readStored();
  };
  const menu = (state: MenuState): MenuItem[] => [
    ...(state.hasRemote === false ? [{ id: 'publish', label: tr('Opublikuj na GitHubie'), icon: 'cloud-upload' as const, testId: 'git-menu-publish', shortcut: state.initial ? tr('najpierw commit') : undefined, disabled: !state.idle || state.initial || !state.branch, onSelect: open }] : []),
    ...(stored !== null ? [{ id: 'github-sign-out', label: tr('Wyloguj z GitHuba'), icon: 'close' as const, shortcut: stored || undefined, onSelect: () => void signOut() }] : []),
  ];
  const dialog = shown ? (
    <PublishDialog
      projectId={projectId} defaultName={sanitizeRepoName(folderBaseName(folder))} branch={isHere ? branch : shown.branch} opts={shown.opts}
      isHere={isHere} isReady={isReady} onClose={() => { setShown(null); readStored(); }} onChanged={onChanged}
      onPublished={(result) => { setPublished(result); onChanged(); }}
    />
  ) : null;
  const notice = published && (
    <div className="git-publish-notice" role="status">
      <Callout tone="ok" onDismiss={() => setPublished(null)} actions={<Button size="sm" onClick={() => window.mc.openExternal(published.htmlUrl)}>{tr('Otwórz na GitHubie')}</Button>}>
        {tr('Opublikowano na GitHubie: {name}', { name: published.fullName })}
      </Callout>
    </div>
  );
  return { open, menu, dialog, notice };
}

type Phase = 'form' | 'device' | 'publishing' | 'done';
interface Problem { error: string; detail?: string; url?: string }

function PublishDialog({ projectId, defaultName, branch, opts, isHere, isReady, onClose, onChanged, onPublished }: {
  projectId: string; defaultName: string; branch: string | null; opts: { worktree?: string }; isHere: boolean; isReady: boolean;
  onClose(): void; onChanged(): void; onPublished(result: GithubPublishResult): void;
}) {
  const { tr, errorText } = useI18n();
  const [auth, setAuth] = useState<GithubAuthStatus | null>(null);
  const [checking, setChecking] = useState(true);
  const [name, setName] = useState(defaultName);
  const [isPrivate, setIsPrivate] = useState(true);
  const [phase, setPhase] = useState<Phase>('form');
  const [device, setDevice] = useState<GithubDeviceStart | null>(null);
  const [copied, setCopied] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [nameTaken, setNameTaken] = useState(false);
  const [result, setResult] = useState<GithubPublishResult | null>(null);
  /** The repository was created although a later step failed: publishing again would only meet the new remote. */
  const [created, setCreated] = useState(false);
  /** The device flow is being started (main asks GitHub for a code): the sign-in button waits, so a double click starts one flow. */
  const [starting, setStarting] = useState(false);
  const startingNow = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const flow = useRef<string | null>(null);

  const loadAuth = useCallback(async () => {
    setChecking(true);
    try {
      const status = await window.mc.github.status();
      if (alive.current) setAuth(status);
    } catch (e) { if (alive.current) setProblem({ error: String(e) }); }
    finally { if (alive.current) setChecking(false); }
  }, []);

  useEffect(() => {
    alive.current = true;
    void loadAuth();
    return () => {
      alive.current = false;
      // A sign-in still waiting for the browser ends with the dialog.
      if (flow.current) void window.mc.github.deviceCancel(flow.current);
    };
  }, [loadAuth]);

  const busy = phase === 'publishing';

  // The panel went on to another folder: nothing of this one is published any more. What is under way ends, and says how.
  const isLeft = !isHere && (phase === 'form' || phase === 'device');
  useEffect(() => { if (isLeft) onClose(); }, [isLeft]); // eslint-disable-line react-hooks/exhaustive-deps

  const failure = (res: Exclude<GithubResult<unknown>, { ok: true }>): Problem => ({ error: res.error, ...(res.detail ? { detail: res.detail } : {}), ...(res.url ? { url: res.url } : {}) });

  const signIn = async () => {
    if (startingNow.current) return;
    startingNow.current = true;
    setStarting(true);
    setProblem(null);
    setCopied(false);
    try {
      const started = await window.mc.github.deviceStart().finally(() => {
        startingNow.current = false;
        if (alive.current) setStarting(false);
      });
      if (!alive.current) { if (started.ok) void window.mc.github.deviceCancel(started.data.flowId); return; }
      // "cancelled": a newer start replaced this one in main.
      if (!started.ok) { if (started.code !== 'cancelled') setProblem(failure(started)); return; }
      flow.current = started.data.flowId;
      setDevice(started.data);
      setPhase('device');
      const done = await window.mc.github.deviceWait(started.data.flowId);
      if (!alive.current || flow.current !== started.data.flowId) return;
      flow.current = null;
      setDevice(null);
      setPhase('form');
      if (!done.ok && done.code !== 'cancelled') setProblem(failure(done));
      await loadAuth();
    } catch (e) { if (alive.current) { setPhase('form'); setProblem({ error: String(e) }); } }
  };

  const cancelSignIn = () => {
    if (flow.current) void window.mc.github.deviceCancel(flow.current);
    flow.current = null;
    setDevice(null);
    setPhase('form');
  };

  const copyAndOpen = () => {
    if (!device) return;
    window.mc.clipboardWrite(device.userCode);
    window.mc.openExternal(device.verificationUri);
    setCopied(true);
  };

  const signOut = async () => {
    setProblem(null);
    try { await window.mc.github.signOut(); }
    catch (e) { if (alive.current) setProblem({ error: String(e) }); }
    // A GitHub CLI sign-in may still be there.
    if (alive.current) await loadAuth();
  };

  const validName = isValidRepoName(name);
  const canPublish = isHere && isReady && phase === 'form' && !!auth?.signedIn && validName && !checking && !created;

  const publish = async () => {
    if (!canPublish) return;
    setProblem(null);
    setNameTaken(false);
    setPhase('publishing');
    try {
      const res = await window.mc.github.publish(projectId, { requestId: newRequestId(), name, private: isPrivate, ...opts });
      if (!alive.current) { onChanged(); return; }
      if (res.ok) { setResult(res.data); setPhase('done'); onPublished(res.data); return; }
      setPhase('form');
      setProblem(failure(res));
      if (res.code === 'exists') setNameTaken(true);
      // The repository exists on GitHub now (only the push or the remote failed): the panel shows the new remote.
      if (res.url) { setCreated(true); onChanged(); }
      // A refused sign-in was forgotten in main: show the sign-in choices again.
      if (res.code === 'auth') void loadAuth();
    } catch (e) {
      if (alive.current) { setPhase('form'); setProblem({ error: String(e) }); }
    }
  };

  const ghLink = <Button size="sm" icon="external" onClick={() => window.mc.openExternal('https://cli.github.com')}>cli.github.com</Button>;
  const account = (() => {
    if (checking && !auth) return <div className="gh-publish-account"><Spinner />{tr('Sprawdzam logowanie do GitHuba…')}</div>;
    if (auth?.signedIn) {
      return (
        <div className="gh-publish-account">
          <span className="gh-publish-account-name">
            {auth.login ? tr('Konto GitHub: {login}', { login: auth.login }) : tr('Zalogowano do GitHuba')}
            {auth.source === 'gh' && <span className="gh-publish-small"> · {tr('przez GitHub CLI')}</span>}
          </span>
          {auth.source === 'stored' && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void signOut()}>{tr('Wyloguj z GitHuba')}</Button>}
        </div>
      );
    }
    return (
      <div className="gh-publish-signin">
        <span>{tr('Nie jesteś zalogowany do GitHuba.')}</span>
        {auth?.deviceFlow ? (
          <div className="gh-publish-actions">
            <Button variant="primary" size="sm" loading={starting} onClick={() => void signIn()}>{tr('Zaloguj się do GitHuba')}</Button>
            {auth.storage === 'unavailable' && <span className="gh-publish-small">{tr('Logowanie zostanie zapamiętane tylko do zakończenia unimux (szyfrowanie systemowe jest niedostępne).')}</span>}
          </div>
        ) : (
          <>
            <span className="gh-publish-small">{tr('Zainstaluj GitHub CLI i zaloguj się poleceniem gh auth login, a potem sprawdź ponownie.')}</span>
            <div className="gh-publish-actions">
              {ghLink}
              <Button size="sm" loading={checking} onClick={() => void loadAuth()}>{tr('Sprawdź ponownie')}</Button>
            </div>
          </>
        )}
      </div>
    );
  })();

  // The detail is a message of ours (git's refusals, translated here) or git's or GitHub's own text (left as it is).
  const problemBox = problem && (
    <Callout tone="danger" actions={problem.url ? <Button size="sm" onClick={() => window.mc.openExternal(problem.url!)}>{tr('Otwórz na GitHubie')}</Button> : undefined}>
      {errorText(problem.error)}{problem.detail ? <div className="gh-publish-small gh-publish-detail">{gitErrorText(errorText(problem.detail))}</div> : null}
    </Callout>
  );

  let body: ReactNode;
  if (phase === 'device' && device) {
    body = (
      <div className="gh-publish-device">
        <span>{tr('Wpisz ten kod na stronie GitHuba:')}</span>
        <code className="gh-publish-code" aria-label={device.userCode}>{device.userCode}</code>
        <Button variant="primary" autoFocus onClick={copyAndOpen}>{tr('Kopiuj i otwórz {url}', { url: device.verificationUri.replace(/^https:\/\//, '') })}</Button>
        <span className="gh-publish-wait">{copied ? tr('Kod skopiowany. Wklej go na stronie GitHuba.') : null}</span>
        <span className="gh-publish-wait"><Spinner />{tr('Czekam na potwierdzenie w przeglądarce…')}</span>
      </div>
    );
  } else if (phase === 'done' && result) {
    body = (
      <div className="gh-publish-done">
        <strong><Icon name="ok" size={16} />{tr('Opublikowano na GitHubie: {name}', { name: result.fullName })}</strong>
        <code className="gh-publish-url">{result.htmlUrl}</code>
      </div>
    );
  } else {
    body = (
      <>
        <p className="gh-publish-lead">
          {tr('Na Twoim koncie GitHub powstanie nowe repozytorium. Gałąź {branch} zostanie do niego wysłana i będzie je śledzić.', { branch: branch ?? 'HEAD' })}
          {/* The first branch pushed to an empty repository becomes its default one: in a cell's worktree that is the cell's branch. */}
          {opts.worktree && <> {tr('Panel pokazuje worktree, więc gałąź {branch} zostanie domyślną gałęzią nowego repozytorium.', { branch: branch ?? 'HEAD' })}</>}
        </p>
        <Field label={tr('Nazwa repozytorium')} htmlFor="gh-publish-name" error={validName ? null : tr(INVALID_NAME)}>
          <Input
            ref={nameInput} className="gh-publish-mono" autoFocus maxLength={100} value={name} disabled={busy} invalid={!validName || nameTaken}
            onChange={(value) => { setName(value); setNameTaken(false); }}
            onKeyDown={(e) => { if (e.key === 'Enter') void publish(); }}
          />
        </Field>
        <div className="gh-publish-visibility">
          <span className="gh-publish-label" aria-hidden="true">{tr('Widoczność')}</span>
          <SegmentedControl
            ariaLabel={tr('Widoczność')} value={isPrivate ? 'private' : 'public'} disabled={busy} onChange={(value) => setIsPrivate(value === 'private')}
            options={[{ value: 'private', label: tr('Prywatne repozytorium') }, { value: 'public', label: tr('Publiczne repozytorium') }]}
          />
          <span className="gh-publish-small" role="status">{isPrivate ? tr('Widzisz je tylko Ty i osoby, które zaprosisz.') : tr('Każdy w internecie może je zobaczyć.')}</span>
        </div>
        {account}
        {busy && <div className="gh-publish-wait" role="status"><Spinner />{tr('Tworzę repozytorium na GitHubie i wysyłam gałąź {branch}…', { branch: branch ?? 'HEAD' })}</div>}
      </>
    );
  }

  return (
    <Dialog
      open onClose={onClose} title={tr('Opublikuj na GitHubie')} testId="dialog-git-publish" initialFocus={nameInput} dismissable={!busy}
      footer={<>
        {phase === 'device' && <Button testId="dialog-git-publish-cancel" onClick={cancelSignIn}>{tr('Anuluj')}</Button>}
        {phase === 'done' && result && <>
          <Button testId="dialog-git-publish-open-github" onClick={() => window.mc.openExternal(result.htmlUrl)}>{tr('Otwórz na GitHubie')}</Button>
          <Button variant="primary" testId="dialog-git-publish-ok" autoFocus onClick={onClose}>{tr('Zamknij')}</Button>
        </>}
        {(phase === 'form' || phase === 'publishing') && <>
          <Button testId="dialog-git-publish-cancel" disabled={busy} onClick={onClose}>{tr('Anuluj')}</Button>
          <Button variant="primary" icon="cloud-upload" testId="dialog-git-publish-publish" loading={busy} disabled={!canPublish} onClick={() => void publish()}>{tr('Opublikuj')}</Button>
        </>}
      </>}
    >
      <div className="gh-publish">
        {body}
        {problemBox}
      </div>
    </Dialog>
  );
}
