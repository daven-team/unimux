import { useState } from 'react';
import { Field, Input } from '../ui';

/**
 * A text setting saved when it loses focus or on Enter. A text `parse` refuses (undefined) is not saved: it stays with
 * `error` under it until it is corrected or cleared. An empty text saves undefined (the setting goes back to its default).
 */
export function DraftField({ label, hint, error, saved, placeholder, parse, onSave, testId }: {
  label: string;
  hint?: string;
  error: string;
  saved: string | undefined;
  placeholder?: string;
  parse: (text: string) => string | undefined;
  onSave: (value: string | undefined) => void;
  testId: string;
}) {
  /** The text being typed; null = the saved value is shown. */
  const [draft, setDraft] = useState<string | null>(null);
  const typed = (draft ?? '').trim();
  const value = typed === '' ? undefined : parse(typed);
  const invalid = typed !== '' && value === undefined;
  const commit = () => {
    if (draft === null || invalid) return;
    if (value !== saved) onSave(value);
    setDraft(null);
  };
  return (
    <Field label={label} hint={hint} error={invalid ? error : null}>
      <Input
        value={draft ?? saved ?? ''}
        placeholder={placeholder}
        testId={testId}
        onChange={setDraft}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(); }}
      />
    </Field>
  );
}
