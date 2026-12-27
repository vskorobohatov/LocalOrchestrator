import type { ReactNode } from 'react';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '../../store';
import { setNavOpen } from '../../store/slices/uiSlice';
import { Icon } from '../Icon/Icon';
import './PageHeader.scss';

export interface PageHeaderProps {
  title: string;
  actions?: ReactNode;
}

export function PageHeader({ title, actions }: PageHeaderProps) {
  const dispatch = useDispatch<AppDispatch>();

  return (
    <header className="lo-page-header">
      <button
        type="button"
        className="lo-page-header__menu"
        onClick={() => dispatch(setNavOpen(true))}
        aria-label="Open navigation"
      >
        <Icon name="menu" size={18} />
      </button>
      <h1 className="lo-page-header__title">{title}</h1>
      {actions !== undefined && <div className="lo-page-header__actions">{actions}</div>}
    </header>
  );
}