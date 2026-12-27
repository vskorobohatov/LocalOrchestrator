import type { InputHTMLAttributes, Ref, TextareaHTMLAttributes } from 'react';
import './TextField.scss';

export interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  ref?: Ref<HTMLInputElement>;
}

export function TextField({ label, className, id, ...rest }: TextFieldProps) {
  const inputId = id ?? rest.name;
  return (
    <label className="lo-field" htmlFor={inputId}>
      {label !== undefined && <span className="lo-field__label">{label}</span>}
      <input id={inputId} className={['lo-field__input', className].filter(Boolean).join(' ')} {...rest} />
    </label>
  );
}

export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  ref?: Ref<HTMLTextAreaElement>;
}

export function TextArea({ label, className, id, ...rest }: TextAreaProps) {
  const areaId = id ?? rest.name;
  return (
    <label className="lo-field" htmlFor={areaId}>
      {label !== undefined && <span className="lo-field__label">{label}</span>}
      <textarea
        id={areaId}
        className={['lo-field__input', 'lo-field__input--area', className].filter(Boolean).join(' ')}
        {...rest}
      />
    </label>
  );
}