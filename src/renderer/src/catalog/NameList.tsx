/** Names an agent gets something by (skills, servers, other agents) as chips, with a list to add one from. */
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
  testId: string;
  /** Names the list to add from where no label stands over it. */
  ariaLabel?: string;
}

export function NameChoice({ names, options, onChange, testId, ariaLabel }: NameChoiceProps) {
  const { tr } = useI18n();
  const left = options.filter((name) => !names.includes(name));
  return (
    <>
      {names.length > 0 && (
        <div className="name-list__names">
          {names.map((name) => {
            const isKnown = options.includes(name);
            return (
              <Chip
                key={name}
                tone={isKnown ? 'neutral' : 'warning'}
                title={isKnown ? undefined : tr('Nie znaleziono: {name}', { name })}
                removeLabel={tr('Usuń: {name}', { name })}
                onRemove={() => onChange(names.filter((n) => n !== name))}
              >
                {name}
              </Chip>
            );
          })}
        </div>
      )}
      {left.length > 0 && (
        <Select value="" aria-label={ariaLabel} onChange={(e) => onChange([...names, e.target.value])} testId={`${testId}-add`}>
          <option value="" disabled>{tr('Dodaj…')}</option>
          {left.map((name) => <option key={name} value={name}>{name}</option>)}
        </Select>
      )}
    </>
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
