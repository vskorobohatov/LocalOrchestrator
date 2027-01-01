import './Switch.scss';

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  busy?: boolean;
}

export function Switch({ checked, onChange, label, disabled = false, busy = false }: SwitchProps) {
  const inactive = disabled || busy;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-busy={busy}
      className={`lo-switch${checked ? ' lo-switch--on' : ''}${busy ? ' lo-switch--busy' : ''}`}
      disabled={inactive}
      onClick={() => onChange(!checked)}
    >
      <span className="lo-switch__track" aria-hidden="true">
        <span className="lo-switch__thumb" />
      </span>
      <span className="lo-switch__text">{busy ? 'Saving…' : checked ? 'On' : 'Off'}</span>
    </button>
  );
}