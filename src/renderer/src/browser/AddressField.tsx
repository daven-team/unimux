// The address field of the browser: an address opens, other words are searched for (shared/browserAddress.ts). Nothing leaves the
// computer before Enter.
import { useId, useRef, useState, type Ref } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { readAddress, shownAddress, type AddressProblem } from '../../../shared/browserAddress';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Icon } from '../ui/Icon';
import { Input } from '../ui/Input';

const PROBLEMS: Readonly<Record<Exclude<AddressProblem, 'empty'>, MessageKey>> = {
  scheme: 'Tutaj otwierają się tylko strony internetowe.', words: 'To nie jest adres strony.',
};

export interface AddressFieldProps {
  /** What is open; '' for a tab with nothing in it. */
  url: string;
  isSecure: boolean;
  /** Rejects when it could not be opened. */
  onOpen: (url: string) => Promise<unknown>;
  /** Esc in a field with nothing to undo. */
  onLeave?: () => void;
  disabled?: boolean;
  autoFocus?: boolean;
  size?: 'sm' | 'lg';
  ref?: Ref<HTMLInputElement>;
}

export function AddressField({ url, isSecure, onOpen, onLeave, disabled = false, autoFocus, size = 'sm', ref }: AddressFieldProps) {
  const { tr } = useI18n();
  const engine = useStore((st) => st.s.settings.browserSearch) ?? 'duckduckgo';
  /** Null while nobody writes: the page may change its address then, and never under the hands of the user. */
  const [text, setText] = useState<string | null>(null);
  const [problem, setProblem] = useState<MessageKey | null>(null);
  const isOpening = useRef(false);
  const problemId = useId();
  const go = async (input: HTMLInputElement): Promise<void> => {
    const address = readAddress(text ?? url, engine);
    if ('problem' in address) { setProblem(address.problem === 'empty' ? null : PROBLEMS[address.problem]); return; }
    if (isOpening.current) return;
    isOpening.current = true;
    setProblem(null);
    try {
      await onOpen(address.url);
      setText(null);
      input.blur();
    } catch {
      setProblem('Nie udało się otworzyć strony.');
    } finally {
      isOpening.current = false;
    }
  };
  return (
    <div className="browser-address">
      {url && !isSecure && text === null && (
        <span className="browser-address__warning" role="img" aria-label={tr('Połączenie z tą stroną nie jest szyfrowane')} title={tr('Połączenie z tą stroną nie jest szyfrowane')}><Icon name="warning" size={14} /></span>
      )}
      <Input
        ref={ref} size={size} testId="browser-address" autoFocus={autoFocus} data-first-focus={url ? undefined : ''}
        aria-label={tr('Adres strony')} placeholder={tr(engine === 'off' ? 'Wpisz adres' : 'Szukaj albo wpisz adres')}
        invalid={problem !== null} aria-describedby={problem ? problemId : undefined} autoComplete="off" readOnly={disabled}
        value={text ?? shownAddress(url)}
        onFocus={(e) => { if (disabled) return; const field = e.currentTarget; setText(url); requestAnimationFrame(() => field.select()); }}
        onBlur={() => { if (!isOpening.current) { setText(url ? null : text); setProblem(null); } }}
        onChange={(value) => { setText(value); setProblem(null); }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || disabled) return;
          if (e.key === 'Enter') { e.preventDefault(); void go(e.currentTarget); return; }
          if (e.key !== 'Escape') return;
          const hasChanged = text !== null && text !== url;
          if (!hasChanged && !onLeave) return;
          e.preventDefault();
          e.stopPropagation();
          if (hasChanged) { setText(url); setProblem(null); } else onLeave!();
        }}
      />
      {problem && <span id={problemId} role="alert" className="browser-address__problem">{tr(problem)}</span>}
    </div>
  );
}
