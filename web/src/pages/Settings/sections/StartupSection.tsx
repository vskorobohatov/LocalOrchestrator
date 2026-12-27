import { useState } from 'react';
import { useSettings } from '../../../hooks/useSettings';
import { Button } from '../../../components/Button/Button';

export function StartupSection() {
  const { settings, setOpenOnStartup } = useSettings();
  const [selected, setSelected] = useState<'chats_list' | 'last_chat'>(settings.openOnStartup);
  const [saved, setSaved] = useState(false);

  const handleSave = () => {
    setOpenOnStartup(selected);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <section className="lo-settings-section">
      <h2 className="lo-settings-section__title">Startup Preferences</h2>
      
      <div className="lo-settings-section__content">
        <div className="lo-settings-section__field">
          <label className="lo-settings-section__label">Open on startup</label>
          <select
            className="lo-settings-section__select"
            value={selected}
            onChange={(e) => setSelected(e.target.value as 'chats_list' | 'last_chat')}
          >
            <option value="chats_list">New chat (empty)</option>
            <option value="last_chat">Most recent conversation</option>
          </select>
        </div>
        
        <Button onClick={handleSave}>
          {saved ? 'Saved!' : 'Save'}
        </Button>
      </div>
    </section>
  );
}