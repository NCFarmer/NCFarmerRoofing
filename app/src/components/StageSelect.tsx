import { MAIN_STAGES, SIDE_STAGES, STAGE_LABELS, type Stage } from '../../../shared/constants';
import { cx, inputClass } from './ui';

export function StageSelect({
  value,
  onChange,
  disabled,
  label = 'Stage',
  compact,
  id,
}: {
  value: Stage;
  onChange: (s: Stage) => void;
  disabled?: boolean;
  label?: string;
  compact?: boolean;
  id?: string;
}) {
  // Keeps the board's drag and tap handlers from firing when the dropdown is used.
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <select
      id={id}
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as Stage)}
      onClick={stop}
      onMouseDown={stop}
      onPointerDown={stop}
      onTouchStart={stop}
      onKeyDown={stop}
      className={cx(inputClass, compact && 'py-1 text-sm')}
    >
      <optgroup label="Pipeline">
        {MAIN_STAGES.map((s) => (
          <option key={s} value={s}>
            {STAGE_LABELS[s]}
          </option>
        ))}
      </optgroup>
      <optgroup label="Closed / side stages">
        {SIDE_STAGES.map((s) => (
          <option key={s} value={s}>
            {STAGE_LABELS[s]}
          </option>
        ))}
      </optgroup>
    </select>
  );
}
