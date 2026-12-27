import { useState, type FormEvent } from 'react';
import { useDispatch } from 'react-redux';
import { probeToken, storeToken } from '../../api';
import type { AppDispatch } from '../../store';
import { setOrchestratorApiKey } from '../../store/slices/settingsSlice';
import { Button } from '../Button/Button';
import { Icon } from '../Icon/Icon';
import './WelcomeScreen.scss';

export interface WelcomeScreenProps {
  notice: string | null;
}

export function WelcomeScreen({ notice }: WelcomeScreenProps) {
  const dispatch = useDispatch<AppDispatch>();
  const [key, setKey] = useState('');
  const [reveal, setReveal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const token = key.trim();
    if (token.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      await probeToken(token);
      storeToken(token);
      dispatch(setOrchestratorApiKey(token));
    } catch {
      setError('That key was rejected. Open the RemoteControl dashboard, copy the token from the orchestrator card, and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="lo-welcome">
      <form className="lo-welcome__card" onSubmit={submit}>
        <span className="lo-welcome__logo">
          <Icon name="bolt" size={22} />
        </span>
        <h1 className="lo-welcome__title">LocalOrchestrator</h1>
        <p className="lo-welcome__subtitle">
          Route chats to your local LLM and image pipelines. One key unlocks everything.
        </p>

        <ol className="lo-welcome__steps">
          <li>
            <span>1</span>Open the RemoteControl dashboard
          </li>
          <li>
            <span>2</span>Copy the token from the orchestrator card
          </li>
          <li>
            <span>3</span>Paste it below and connect
          </li>
        </ol>

        <div className="lo-welcome__field">
          <input
            type={reveal ? 'text' : 'password'}
            value={key}
            onChange={(event) => setKey(event.target.value)}
            placeholder="Orchestrator API key"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            aria-label="Orchestrator API key"
          />
          <button
            type="button"
            onClick={() => setReveal(!reveal)}
            aria-label={reveal ? 'Hide key' : 'Show key'}
          >
            <Icon name={reveal ? 'eye-off' : 'eye'} size={16} />
          </button>
        </div>

        <Button type="submit" disabled={busy || key.trim().length === 0}>
          {busy ? 'Checking…' : 'Connect'}
        </Button>

        {error !== null && (
          <p className="lo-welcome__error">
            <Icon name="alert" size={15} />
            {error}
          </p>
        )}
        {notice !== null && error === null && (
          <p className="lo-welcome__notice">
            <Icon name="alert" size={15} />
            {notice}
          </p>
        )}
      </form>
      <p className="lo-welcome__foot">
        The key is stored locally in this browser and is only sent to the orchestrator as a bearer token.
      </p>
    </div>
  );
}