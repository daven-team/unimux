/** Names an agent gets something by (skills, servers, other agents) as chips, with a list to add one from. */
import { useLayoutEffect, useRef } from 'react';
import { useI18n } from '../i18n';
import { Chip } from '../ui/Chip';
import { Field } from '../ui/Field';
import { Select } from '../ui/Select';
import './nameList.css';

export interface NameChoiceProps {
  names: readonly string[];
  /** What there is to choose from. */
  options: readonly string[];
  onChange: (names: string[]) => void;
  /** What the user calls it; else the name itself. */
  nameOf?: (name: string) => string;
  testId: string;
  /** Names the list to add from where no label stands over it. */
  ariaLabel?: string;
  /** The name that had the focus was removed, and nothing here can take it. */
  onEmptied?: () => void;
}

export function NameChoice({ names, options, onChange, nameOf = (name) => name, testId, ariaLabel, onEmptied }: NameChoiceProps) {
  const { tr } = useI18n();
  const left = options.filter((name) => !names.includes(name));
  const box = useRef<HTMLDivElement>(null);
  const removed = useRef<{ name: string; at: number } | null>(null);
  // The button goes with its name, maybe only after the file was written: the next one takes the focus, unless it is somewhere else by then.
  useLayoutEffect(() => {
    const last = removed.current;
    if (!last || names.includes(last.name)) return;
    removed.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const buttons = box.current!.querySelectorAll<HTMLElement>('.ui-chip__remove');
    const next = buttons[Math.min(last.at, buttons.length - 1)] ?? box.current!.querySelector<HTMLElement>('button');
    if (next) next.focus();
    else onEmptied?.();
  });
  return (
    <div ref={box} className="name-list">
      {names.length > 0 && (
        <div className="name-list__names">
          {names.map((name, at) => {
            const isKnown = options.includes(name);
            return (
              <Chip
                key={name}
                tone={isKnown ? 'neutral' : 'warning'}
                title={isKnown ? undefined : tr('Nie znaleziono: {name}', { name })}
                removeLabel={tr('Usuń: {name}', { name: nameOf(name) })}
                onRemove={() => { removed.current = { name, at }; onChange(names.filter((n) => n !== name)); }}
              >
                {nameOf(name)}
              </Chip>
            );
          })}
        </div>
      )}
      {left.length > 0 && (
        <Select value="" aria-label={ariaLabel} onChange={(e) => onChange([...names, e.target.value])} testId={`${testId}-add`}>
          <option value="" disabled>{tr('Dodaj…')}</option>
          {left.map((name) => <option key={name} value={name}>{nameOf(name)}</option>)}
        </Select>
      )}
    </div>
  );
}

interface NameListProps extends NameChoiceProps {
  label: string;
  hint?: string;
  /** Said when there is nothing to choose from. */
  none?: string;
}

export function NameList({ label, hint, none, ...choice }: NameListProps) {
  const isEmpty = choice.names.length === 0 && choice.options.length === 0;
  return <Field label={label} hint={isEmpty ? none : hint} testId={choice.testId}><NameChoice {...choice} /></Field>;
}
