// "Kontekst 32%" with a small Meter among the muted details of an agent cell's header; hidden while the usage is unknown.
import { useEffect } from 'react';
import { contextLevel, groupDigits, type ContextLevel } from '../../../shared/contextUsage';
import type { Cell } from '../../../shared/types';
import { loadContext, useContextStore } from '../contextStore';
import { useI18n } from '../i18n';
import { Meter } from '../ui/Meter';
import type { Tone } from '../ui/types';
import './contextMeter.css';

/** The bar's tone for a context level: only one that is nearly full (above 90 %) has a colour. */
const LEVEL_TONE: Record<ContextLevel, Tone> = { ok: 'neutral', warn: 'neutral', high: 'danger' };

export function ContextMeter({ cell }: { cell: Cell }) {
  const { tr } = useI18n();
  const usage = useContextStore((st) => st.usage[cell.id]);
  const session = cell.session ? `${cell.session.cli}:${cell.session.id}` : '';
  // A new conversation (or the first one bound to the cell) is read at once; later changes come from main's hooks.
  useEffect(() => { if (session) loadContext(cell.id); else useContextStore.getState().set(cell.id, null); }, [cell.id, session]);
  if (!usage || !session) return null;
  const level = contextLevel(usage.percent);
  const title = [
    tr('Kontekst rozmowy: {tokens} / {window} tokenów', { tokens: groupDigits(usage.tokens), window: groupDigits(usage.window) }),
    usage.model ? tr('Model: {model}', { model: usage.model }) : '',
    level === 'high' ? tr('Kontekst prawie pełny: agent wkrótce go skompaktuje.') : '',
  ].filter(Boolean).join('\n');
  return (
    <div data-testid={`context-meter-${cell.id}`} data-state={level} className="cell-meta-item context-meter" title={title}>
      {/* The text says the number; the bar is its picture. */}
      <Meter className="context-bar" value={Math.max(2, usage.percent)} tone={LEVEL_TONE[level]} size="sm" aria-hidden="true" />
      <span className="context-text">{tr('Kontekst {percent}%', { percent: usage.percent })}</span>
      {/* Narrow headers show the number alone (the word goes first, never the number). */}
      <span className="context-short">{usage.percent}%</span>
    </div>
  );
}
