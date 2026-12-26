// One value of a table or of a result in the right panel: the whole text, and where the table can be edited, its new text.
import { useContext, useEffect, useRef, useState } from 'react';
import { formatDbValue, parseDbInput } from '../../../../shared/dbSql';
import { finishValue, setValueDraft, setWholeValue, useOpenValues, type OpenValue } from '../../db/valueViewer';
import { useI18n } from '../../i18n';
import { DetailContext } from '../../shell/detailContext';
import { RightHead } from '../../shell/RightHead';
import { Button, Skeleton, Textarea } from '../../ui';
import { Problem } from '../../ui/Problem';
import { useCodeHighlight } from '../../useCodeHighlight';
import './db.css';

const sameLines = (text: string): string => text.replace(/\r\n?/g, '\n');

/**
 * The text of a value, right on the panel. JSON has its colours under the text box, whose own letters are not drawn then; both
 * wrap at the same places because they have the same box, font and room for a scroll bar.
 */
export function ValueText({ text, isJson, onChange, label, testId }: { text: string; isJson: boolean; onChange?: (text: string) => void; label: string; testId?: string }) {
  const highlight = useCodeHighlight(isJson)?.highlightHtml;
  const colours = useRef<HTMLPreElement>(null);
  return (
    <div className={`db-value-text ${highlight ? 'is-coloured' : ''}`}>
      {highlight && <pre ref={colours} className="code-hl" aria-hidden="true" dangerouslySetInnerHTML={{ __html: `${highlight(sameLines(text), 'json')}\n` }} />}
      <Textarea testId={testId} value={text} readOnly={!onChange} spellCheck={false} aria-label={label} onChange={onChange ?? (() => {})}
        onScroll={(e) => { if (colours.current) colours.current.scrollTop = e.currentTarget.scrollTop; }} />
    </div>
  );
}

function ValueForm({ owner, open: { target, draft, full } }: { owner: string; open: OpenValue }) {
  const { tr } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const load = (): void => {
    setError(null);
    void target.load?.().then((r) => { if (r.ok) setWholeValue(owner, target, r.value); else setError(r.error); });
  };
  useEffect(() => { if (!full) load(); }, [target]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = full ? formatDbValue(full.value, target.kind, { pretty: true }) ?? '' : '';
  const text = draft ?? shown;
  const type = (value: string): void => {
    setInputError(null);
    // Line breaks that the text box made its own are no edit.
    setValueDraft(owner, sameLines(value) === sameLines(shown) ? null : value);
  };
  const apply = (asNull: boolean, compact = false) => {
    // Unchanged text (also a re-indented JSON view) stages nothing.
    if (!asNull && full && full.value !== null && draft === null) { finishValue(owner); return; }
    let typed = text;
    if (compact) { try { typed = JSON.stringify(JSON.parse(text)); } catch { /* checked below */ } }
    const r = parseDbInput(target.kind, typed, { asNull, typeName: target.typeName });
    if (!r.ok) { setInputError(tr(r.error)); return; }
    const refused = r.value !== full?.value ? target.onApply?.(r.value) : null;
    if (refused) setInputError(refused); else finishValue(owner);
  };
  const isKnown = !!full || draft !== null;
  const isEditable = !!target.onApply && isKnown;
  return (
    <div className="db-value" data-testid="db-value">
      <RightHead remark={target.typeName} more={[
        { id: 'viewer-copy', label: tr('Kopiuj'), disabled: !isKnown, onSelect: () => window.mc.clipboardWrite(draft ?? full?.value ?? '') },
        ...(isEditable ? [{ id: 'viewer-null', label: tr('Ustaw NULL'), onSelect: () => apply(true) }] : []),
        ...(isEditable && target.kind === 'json' ? [{ id: 'viewer-compact', label: tr('Zastosuj zwięźle'), onSelect: () => apply(false, true) }] : []),
      ]} />
      {error && <Problem className="db-problem" action={{ id: 'viewer-retry', label: tr('Spróbuj ponownie'), onClick: load }}>{error}</Problem>}
      {!isKnown ? !error && <Skeleton className="db-value-wait" lines={4} />
        : full?.value === null && !target.onApply ? <div data-testid="db-null" className="db-value-wait db-null">NULL</div>
          : <ValueText text={text} isJson={target.kind === 'json'} label={target.title} onChange={target.onApply && type} />}
      {inputError && <Problem className="db-problem">{inputError}</Problem>}
      {isEditable && (
        <div className="db-value-foot" data-keeps-clear="">
          <Button variant="ghost" data-action="viewer-undo" disabled={draft === null} onClick={() => { setInputError(null); setValueDraft(owner, null); }}>{tr('Cofnij')}</Button>
          <Button variant="primary" data-action="viewer-apply" onClick={() => apply(false)}>{tr('Zastosuj')}</Button>
        </div>
      )}
    </div>
  );
}

export default function ValueDetail() {
  const detail = useContext(DetailContext);
  const open = useOpenValues((values) => (detail ? values[detail.owner] : undefined));
  return detail && open ? <ValueForm key={detail.id} owner={detail.owner} open={open} /> : null;
}
