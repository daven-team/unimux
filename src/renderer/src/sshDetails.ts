// What the SSH tool shows in the right panel: a saved host, key or identity, or the known hosts. What was typed into its form
// lives here, because the panel may be put away while it waits. Passwords, passphrases and private keys never do (D4): they
// stay in the form on the screen and go with it; here is only that one was typed.
import { create } from 'zustand';
import { ANY_WORK, type RightDetailKind } from '../../shared/rightPanel';
import { tr } from './i18n';
import { NO_PAGE } from './shell/railView';
import { leaveSettings } from './settings/openSettings';
import { closeDetail, frameNow, raiseRight, showDetail } from './shell/rightPanelStore';
import { markUnsaved } from './shell/unsavedEdits';
import { useSshStore } from './sshStore';
import { getS, setUi } from './store';

export type SshThingKind = 'sshHost' | 'sshKey' | 'sshIdentity';
export type SshDetail = { kind: SshThingKind; id: string } | { kind: 'sshKnownHosts' };

interface OpenDetail {
  kind: RightDetailKind;
  id: string;
  /** What its form holds without the secrets; null: nothing was changed. */
  draft: unknown;
  /** A secret stands in the form on the screen. */
  hasSecret: boolean;
}

export const useSshDetail = create<{ open: OpenDetail | null }>(() => ({ open: null }));

const UNSAVED = 'detail:ssh';
const KNOWN_HOSTS = 'known';

/** The name of the thing; null: it does not exist (any more). */
function nameOf(kind: RightDetailKind, id: string): string | null {
  if (kind === 'sshKnownHosts') return tr('Znane hosty');
  const list: ReadonlyArray<{ id: string; label: string }> = kind === 'sshHost' ? getS().sshHosts : kind === 'sshIdentity' ? getS().sshIdentities : useSshStore.getState().vault?.keys ?? [];
  return list.find((thing) => thing.id === id)?.label ?? null;
}

const isDirty = (): boolean => { const { open } = useSshDetail.getState(); return open !== null && (open.draft !== null || open.hasSecret); };

/** Opens a detail beside whatever is in the work; another one with unsaved changes is asked about first. */
export async function openSshDetail(target: SshDetail, isByKey = false): Promise<void> {
  const { kind } = target;
  const id = target.kind === 'sshKnownHosts' ? KNOWN_HOSTS : target.id;
  leaveSettings();
  if (frameNow().page !== null) setUi(NO_PAGE);
  // A detail of the work in front would lie over it.
  const { detail } = frameNow().view;
  if (detail && detail.owner !== ANY_WORK) {
    const isClosed = closeDetail(detail.owner);
    if (isClosed !== true && !await isClosed) return;
  }
  const isSame = (): boolean => { const { open } = useSshDetail.getState(); return open?.kind === kind && open.id === id; };
  if (nameOf(kind, id) === null) return;
  if (!isSame()) {
    const isFree = closeDetail(ANY_WORK);
    if (isFree !== true && !await isFree) return;
    useSshDetail.setState({ open: { kind, id, draft: null, hasSecret: false } });
  }
  show(kind, id);
  raiseRight(isByKey);
}

const show = (kind: RightDetailKind, id: string): void => showDetail({ kind, owner: ANY_WORK, id, title: nameOf(kind, id) ?? '' }, {
  isDirty,
  onClose: () => { markUnsaved(UNSAVED, false); useSshDetail.setState({ open: null }); },
});

/** The thing in the panel has another name now. */
export function retitleSshDetail(): void {
  const { open } = useSshDetail.getState();
  if (open && nameOf(open.kind, open.id) !== null) show(open.kind, open.id);
}

/** The detail while it is still the open one. */
export function openDetailOf({ kind, id }: { kind: RightDetailKind; id: string }): OpenDetail | null {
  const { open } = useSshDetail.getState();
  return open?.kind === kind && open.id === id ? open : null;
}

/** The form of a detail tells what it holds; an unknown field stays as it was. Once another one took its place it tells nothing. */
export function changeSshDetail(of: { kind: RightDetailKind; id: string }, change: Partial<Pick<OpenDetail, 'draft' | 'hasSecret'>>): void {
  const open = openDetailOf(of);
  if (!open || Object.entries(change).every(([key, value]) => open[key as keyof typeof change] === value)) return;
  useSshDetail.setState({ open: { ...open, ...change } });
  markUnsaved(UNSAVED, isDirty(), tr('Niezapisane zmiany: {name}', { name: nameOf(open.kind, open.id) ?? '' }));
}

/** It was saved, or the thing is gone: closes without a question. Another one that took its place stays. */
export function finishSshDetail(id: string): void {
  const { open } = useSshDetail.getState();
  if (open?.id !== id) return;
  useSshDetail.setState({ open: { ...open, draft: null, hasSecret: false } });
  void closeDetail(ANY_WORK);
}
