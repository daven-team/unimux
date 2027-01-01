/** What an agent did in the programs of this computer: it is here also when its chat is gone. */
import { useState } from 'react';
import { controlLabel, type LoggedStep } from '../../../shared/control';
import { visibleText } from '../dashboard/scriptText';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';

export function ControlSteps({ id }: { id: string }) {
  const { tr } = useI18n();
  const [steps, setSteps] = useState<readonly LoggedStep[] | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const toggle = () => {
    if (isOpen) return setIsOpen(false);
    void window.mc.control.steps(id).catch(() => []).then((found) => { setSteps(found); setIsOpen(true); });
  };
  return (
    <div className="team-control">
      <Button variant="ghost" size="sm" iconRight={isOpen ? 'chevron-down' : 'chevron-right'} aria-expanded={isOpen} testId={`control-steps-${id}`} onClick={toggle}>
        {tr(isOpen ? 'Ukryj kroki' : 'Pokaż kroki')}
      </Button>
      {isOpen && steps && (steps.length === 0 ? <p className="team-note">{tr('Tych kroków już nie ma.')}</p> : (
        <ol className="team-control-steps">
          {steps.map((step, i) => {
            const label = controlLabel(step);
            const words = visibleText('text' in label ? label.text : tr(label.key, label.params));
            return <li key={i}>{words}</li>;
          })}
        </ol>
      ))}
    </div>
  );
}
