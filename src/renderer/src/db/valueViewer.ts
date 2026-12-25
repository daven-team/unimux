// The values open in the right panel, one per database tab. They live here and not in the tab: a tab leaves the screen when
// another one is chosen, and what was typed into its value waits for it.
import { create } from 'zustand';
import type { DbValue, DbValueKind } from '../../../shared/db';
import { markUnsaved } from '../shell/unsavedEdits';
import { closeDetail, dropDetail, fileKey, raiseRight, showDetail } from '../shell/rightPanelStore';

export interface ValueTarget {
  title: string;
  kind: DbValueKind;
  typeName: string;
  value: DbValue | undefined;
  /** Reads the whole value of a shortened one. */
  load?: () => Promise<{ ok: true; value: string | null } | { ok: false; error: string }>;
  onApply?: (value: string | null) => void;
}

export interface OpenValue {
  target: ValueTarget;
  /** The result it comes from: a new run takes it away. */
  source: object | null;
  /** The text as it was typed, once it differs from the value. */
  draft: string | null;
}

/** By `fileKey` of the tab. */
export const useOpenValues = create<Record<string, OpenValue>>(() => ({}));

function forget(owner: string): void {
  markUnsaved(`value:${owner}`, false);
  useOpenValues.setState(({ [owner]: _gone, ...others }) => others, true);
}

let seq = 0;

/** Opens a value; one with a typed text that would be lost is asked about first. */
export async function openValue(tabId: string, target: ValueTarget, { source = null, isByKey = false }: { source?: object | null; isByKey?: boolean } = {}): Promise<void> {
  const owner = fileKey(tabId);
  const isFree = closeDetail(owner);
  if (isFree !== true && !await isFree) return;
  useOpenValues.setState({ [owner]: { target, source, draft: null } });
  showDetail({ kind: 'dbValue', owner, id: String(++seq), title: target.title }, {
    isDirty: () => useOpenValues.getState()[owner]?.draft != null,
    onClose: () => forget(owner),
  });
  raiseRight(isByKey);
}

export function setValueDraft(owner: string, draft: string | null): void {
  const open = useOpenValues.getState()[owner];
  if (!open || open.draft === draft) return;
  useOpenValues.setState({ [owner]: { ...open, draft } });
  markUnsaved(`value:${owner}`, draft !== null);
}

/** The value was taken over: it closes without a question. */
export function finishValue(owner: string): void {
  setValueDraft(owner, null);
  void closeDetail(owner);
}

/** A value of a result that a new run replaced has nothing behind it any more. */
export function dropStaleValue(tabId: string, sources: readonly object[]): void {
  const owner = fileKey(tabId);
  const open = useOpenValues.getState()[owner];
  if (!open?.source || sources.includes(open.source)) return;
  dropDetail(owner);
  forget(owner);
}
