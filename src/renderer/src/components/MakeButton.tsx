import { Button } from '../ui/Button';
import './makeButton.css';

/** The button over a list that makes one more of what the list has. It stands over what scrolls and stays where it is. */
export function MakeButton({ label, title, testId, onClick }: { label: string; title?: string; testId: string; onClick: () => void }) {
  return (
    <div className="make-button">
      <Button variant="primary" size="lg" icon="plus" title={title ?? label} testId={testId} onClick={onClick}>{label}</Button>
    </div>
  );
}
