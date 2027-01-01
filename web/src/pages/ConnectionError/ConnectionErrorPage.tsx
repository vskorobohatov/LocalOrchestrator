import { useState } from 'react';
import { Icon } from '../../components/Icon/Icon';
import './ConnectionErrorPage.scss';

const API_BASE = (import.meta.env.VITE_APP_BASE ?? '').replace(/\/+$/, '');

async function probeHost(): Promise<boolean> {
  try {
    const response = await fetch(`${API_BASE}/health`, { cache: 'no-store' });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Full-screen fallback for a crashed render tree or a host that never answered on first load.
 * The retry re-probes /health and reloads only when the host actually answers, so the button
 * never claims a recovery that has not happened.
 */
export function ConnectionErrorPage() {
  const [checking, setChecking] = useState(false);

  const retry = async () => {
    if (checking) return;
    setChecking(true);
    const alive = await probeHost();
    setChecking(false);
    if (alive) window.location.reload();
  };

  return (
    <div className="lo-connection-error">
      <div className="lo-connection-error__content">
        <div className="lo-connection-error__icon">
          <Icon name="alert" size={28} />
        </div>
        <h1 className="lo-connection-error__title">Connection Lost</h1>
        <p className="lo-connection-error__message">
          Unable to connect to the orchestrator. Start it, then check again - the app reloads once the host answers.
        </p>
        <button
          onClick={() => void retry()}
          disabled={checking}
          className="lo-connection-error__button"
        >
          {checking ? 'Checking…' : 'Check connection'}
        </button>
      </div>
    </div>
  );
}