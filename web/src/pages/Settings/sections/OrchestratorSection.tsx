import { useState } from 'react';
import { probeToken } from '../../../api';
import { useSettings } from '../../../hooks/useSettings';
import { TextField } from '../../../components/TextField/TextField';
import { Button } from '../../../components/Button/Button';
import { Icon } from '../../../components/Icon/Icon';

type SaveStatus = 'idle' | 'checking' | 'saved' | 'error';

export function OrchestratorSection() {
  const { settings, setOrchestratorApiKey, clearOrchestratorApiKey } = useSettings();
  const [apiKey, setApiKey] = useState('');
  const [status, setStatus] = useState<SaveStatus>('idle');

  const configured = settings.orchestratorApiKey.length > 0;

  const handleSave = async () => {
    const token = apiKey.trim();
    if (token.length === 0) return;
    setStatus('checking');
    try {
      await probeToken(token);
      setOrchestratorApiKey(token);
      setApiKey('');
      setStatus('saved');
    } catch {
      setStatus('error');
    }
  };

  return (
    <section className="lo-settings-section">
      <div className="lo-settings-section__head">
        <h2 className="lo-settings-section__title">Orchestrator</h2>
        <span className={`lo-settings-section__badge${configured ? ' lo-settings-section__badge--ok' : ''}`}>
          {configured ? 'Key configured' : 'No key'}
        </span>
      </div>

      <div className="lo-settings-section__content">
        <p className="lo-settings-section__hint">
          The API key authenticates every request to the orchestrator. Find it on the orchestrator card in the
          RemoteControl dashboard.
        </p>

        <div className="lo-settings-section__row">
          <TextField
            label="API key"
            name="orchestratorApiKey"
            type="password"
            value={apiKey}
            onChange={(event) => {
              setApiKey(event.target.value);
              setStatus('idle');
            }}
            placeholder={configured ? 'Enter a replacement key' : 'Enter your orchestrator API key'}
          />
          <Button onClick={() => void handleSave()} disabled={status === 'checking' || apiKey.trim().length === 0}>
            {status === 'checking' ? 'Checking…' : 'Save'}
          </Button>
        </div>

        {status === 'error' && <p className="lo-settings-section__error">Key rejected by the server.</p>}
        {status === 'saved' && (
          <p className="lo-settings-section__saved">
            <Icon name="check" size={14} /> Key saved.
          </p>
        )}

        {configured && (
          <Button
            variant="danger"
            onClick={() => {
              clearOrchestratorApiKey();
              setStatus('idle');
            }}
          >
            Remove key
          </Button>
        )}
      </div>
    </section>
  );
}