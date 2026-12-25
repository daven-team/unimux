// One value of a table or of a result in the right panel: the whole text, and where the table can be edited, its new text.
import { useContext, useEffect, useState } from 'react';
import { isTruncated } from '../../../../shared/db';
import { formatDbValue, parseDbInput } from '../../../../shared/dbSql';
import { finishValue, setValueDraft, useOpenValues, type OpenValue } from '../../db/valueViewer';
import { useI18n } from '../../i18n';
import { DetailContext } from '../../shell/detailContext';
import { Button, Callout, Skeleton, Textarea } from '../../ui';
import './db.css';

const sameLines = (text: string): string => text.replace(/\r\n?/g, '\n');

function ValueForm({ owner, open: { target, draft } }: { owner: string; open: OpenValue }) {
  const { tr } = useI18n();
  const [full, setFull] = useState<{ value: string | null } | null>(() => (target.value == null || !isTruncated(target.value) ? { value: target.value ?? null } : null));
  const [error, setError] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  useEffect(() => {
    if (full || !target.load) return;
    let isAlive = true;
    void target.load().then((r) => {
      if (!isAlive) return;
      if (r.ok) setFull({ value: r.value }); else setError(r.error);
    });
    return () => { isAlive = false; };
  }, [target]); // eslint-disable-line react-hooks/exhaustive-deps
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
    if (r.value !== full?.value) target.onApply?.(r.value);
    finishValue(owner);
  };
  return (
    <div className="db-value" data-testid="db-value">
      {error ? <Callout tone="danger" className="db-bar">{error}</Callout>
        : !full ? <Skeleton className="db-value-wait" lines={4} />
          : full.value === null && !target.onApply ? <div data-testid="db-null" className="db-null big">NULL</div>
            : <Textarea className="db-value-text" value={text} readOnly={!target.onApply} spellCheck={false} aria-label={target.title} onChange={type} />}
      {inputError && <Callout tone="danger" className="db-bar">{inputError}</Callout>}
      <div className="db-value-foot">
        <span className="db-meta">{target.typeName}</span>
        <span className="db-space" />
        <Button size="sm" disabled={!full} onClick={() => window.mc.clipboardWrite(full?.value ?? '')}>{tr('Kopiuj')}</Button>
        {target.onApply && full && <>
          <Button size="sm" onClick={() => apply(true)}>{tr('Ustaw NULL')}</Button>
          {target.kind === 'json' && <Button size="sm" title={tr('Zapisz JSON bez wcięć')} onClick={() => apply(false, true)}>{tr('Zastosuj zwięźle')}</Button>}
          <Button variant="primary" size="sm" data-action="viewer-apply" onClick={() => apply(false)}>{tr('Zastosuj')}</Button>
        </>}
      </div>
    </div>
  );
}

export default function ValueDetail() {
  const detail = useContext(DetailContext);
  const open = useOpenValues((values) => (detail ? values[detail.owner] : undefined));
  return detail && open ? <ValueForm key={detail.id} owner={detail.owner} open={open} /> : null;
}
