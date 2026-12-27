import { useState } from 'react';
import { useSettings } from '../../../hooks/useSettings';
import { TextField } from '../../../components/TextField/TextField';
import { Button } from '../../../components/Button/Button';

export function StrataSection() {
  const { settings, setStrataApiUrl, setStrataApiKey } = useSettings();
  const [apiUrl, setApiUrl] = useState(settings.strataApiUrl);
  const [apiKey, setApiKey] = useState(settings.strataApiKey);
  const [saved, setSaved] = useState(false);

  const handleSave = () => {
    setStrataApiUrl(apiUrl);
    setStrataApiKey(apiKey);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <section className="lo-settings-section">
      <h2 className="lo-settings-section__title">Strata Configuration</h2>
      
      <div className="lo-settings-section__content">
        <TextField
          label="API URL"
          name="strataApiUrl"
          type="url"
          value={apiUrl}
          onChange={(e) => setApiUrl(e.target.value)}
          placeholder="http://127.0.0.1:8092"
        />
        
        <TextField
          label="API Key"
          name="strataApiKey"
          type="password"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder="Enter your Strata API key"
        />
        
        <Button onClick={handleSave}>
          {saved ? 'Saved!' : 'Save'}
        </Button>
      </div>
    </section>
  );
}