import type { ButtonHTMLAttributes, ReactNode } from 'react';
import './Button.scss';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'ghost' | 'danger' | 'icon';
  children: ReactNode;
}

export function Button({ variant = 'primary', className, ...rest }: ButtonProps) {
  const classes = ['lo-button', `lo-button--${variant}`, className].filter(Boolean).join(' ');
  return <button className={classes} {...rest} />;
}