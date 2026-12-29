/** Choosing the face of an agent: which character, and in which colour. The big face it makes stands beside it. */
import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { FACE_COLORS, FACE_IDS, type FaceId } from '../../../shared/agentFaces';
import { FacePicture } from '../agent/FacePicture';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { cx } from '../ui/cx';
import { segmentTarget } from '../ui/SegmentedControl';
import { FACE_LABELS } from './faceLabels';
import './facePicker.css';

export { FACE_LABELS } from './faceLabels';

interface ChoicesProps<T extends string> {
  label: string;
  value: T;
  options: readonly { value: T; label: string; picture: ReactNode; testId: string }[];
  className: string;
  onPick: (value: T) => void;
}

/** One tab stop; the arrows, Home and End move and choose. A click on the chosen one counts too: it may be only a suggestion yet. */
function Choices<T extends string>({ label, value, options, className, onPick }: ChoicesProps<T>) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const chosen = options.findIndex((option) => option.value === value);
  function onKeyDown(e: KeyboardEvent, index: number): void {
    const next = segmentTarget(e.key, index, options.length);
    if (next === null) return;
    e.preventDefault();
    buttons.current[next]?.focus();
    onPick(options[next].value);
  }
  return (
    <div role="radiogroup" aria-label={label} className={className}>
      {options.map((option, index) => (
        <Button
          key={option.value}
          ref={(el) => { buttons.current[index] = el; }}
          variant="ghost"
          role="radio"
          aria-checked={index === chosen}
          aria-label={option.label}
          title={option.label}
          tabIndex={index === Math.max(chosen, 0) ? 0 : -1}
          className={cx('face-picker__option', index === chosen && 'is-chosen')}
          testId={option.testId}
          onClick={() => onPick(option.value)}
          onKeyDown={(e) => onKeyDown(e, index)}
        >
          {option.picture}
        </Button>
      ))}
    </div>
  );
}

export interface FacePickerProps {
  face: FaceId;
  /** One of `FACE_COLORS`. A file with another one keeps it until the user picks a tint. */
  color: string;
  onFace: (face: FaceId) => void;
  onColor: (color: string) => void;
}

export function FacePicker({ face, color, onFace, onColor }: FacePickerProps) {
  const { tr } = useI18n();
  return (
    <div className="face-picker" data-testid="face-picker">
      <Choices
        label={tr('Postać')}
        value={face}
        className="face-picker__faces"
        options={FACE_IDS.map((id) => ({ value: id, label: tr(FACE_LABELS[id]), picture: <FacePicture face={id} color={color} size={36} />, testId: `face-${id}` }))}
        onPick={onFace}
      />
      <Choices
        label={tr('Kolor')}
        value={color}
        className="face-picker__colors"
        options={FACE_COLORS.map((value, i) => ({
          value,
          label: tr('Kolor {n}', { n: i + 1 }),
          picture: <svg className="face-picker__dot" viewBox="0 0 16 16" width={16} height={16} aria-hidden="true"><circle cx={8} cy={8} r={8} fill={value} /></svg>,
          testId: `face-color-${i + 1}`,
        }))}
        onPick={onColor}
      />
    </div>
  );
}
