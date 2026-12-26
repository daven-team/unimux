/** What a tool is called with, as it is: every field by its name, and nothing is cut, because the user allows something by it. */
import { visibleText } from '../dashboard/scriptText';
import './inputFields.css';

/** `label` names what it is: the block takes the focus, so the keyboard can scroll it. */
export function LongText({ text, className, label }: { text: string; className: string; label: string }) {
  return <pre className={className} role="group" aria-label={label} tabIndex={0}>{visibleText(text)}</pre>;
}

export type InputField = readonly [name: string, value: unknown];

const valueText = (value: unknown): string => (typeof value === 'string' && value !== '' ? value : JSON.stringify(value, null, 2) ?? '');

export function InputFields({ fields }: { fields: readonly InputField[] }) {
  if (fields.length === 0) return null;
  return (
    <dl className="input-fields" data-testid="input-fields">
      {fields.map(([name, value], i) => (
        <div key={i} className="input-field">
          <dt>{visibleText(name)}</dt>
          <dd><LongText className="input-field__value" label={visibleText(name)} text={valueText(value)} /></dd>
        </div>
      ))}
    </dl>
  );
}
