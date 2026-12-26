/** What a tool is called with, as it is: every field by its name, and a long text cut only until the user asks for all of it. */
import { useState } from 'react';
import { visibleText } from '../dashboard/scriptText';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import './inputFields.css';

/** Characters of one text drawn before "Pokaż całość". */
const TEXT_SHOWN = 4000;

/** `whole`: nothing is cut, for a text the user allows something by. `label` names what it is: the block takes the focus. */
export function LongText({ text, className, label, whole = false }: { text: string; className: string; label: string; whole?: boolean }) {
  const { tr, language } = useI18n();
  const [all, setAll] = useState(false);
  const cut = !whole && !all && text.length > TEXT_SHOWN;
  const count = (n: number): string => n.toLocaleString(language);
  return (
    <>
      {/* Focusable, so the keyboard can scroll it. */}
      <pre className={className} role="group" aria-label={label} tabIndex={0}>{cut ? `${visibleText(text.slice(0, TEXT_SHOWN))}…` : visibleText(text)}</pre>
      {cut && (
        <div className="input-cut" data-testid="input-cut">
          {tr('Widać {shown} z {total} znaków.', { shown: count(TEXT_SHOWN), total: count(text.length) })}{' '}
          <Button variant="ghost" size="sm" icon="chevron-down" testId="input-show-all" onClick={() => setAll(true)}>{tr('Pokaż całość')}</Button>
        </div>
      )}
    </>
  );
}

export type InputField = readonly [name: string, value: unknown];

const valueText = (value: unknown): string => (typeof value === 'string' && value !== '' ? value : JSON.stringify(value, null, 2) ?? '');

export function InputFields({ fields, whole }: { fields: readonly InputField[]; whole?: boolean }) {
  if (fields.length === 0) return null;
  return (
    <dl className="input-fields" data-testid="input-fields">
      {fields.map(([name, value], i) => (
        <div key={i} className="input-field">
          <dt>{visibleText(name)}</dt>
          <dd><LongText className="input-field__value" label={visibleText(name)} text={valueText(value)} whole={whole} /></dd>
        </div>
      ))}
    </dl>
  );
}
