import { Icon } from '../../components/Icon/Icon';
import './PluginsPage.scss';

export function PluginsPage() {
  return (
    <div className="lo-plugins">
      <h1 className="lo-plugins__title">Plugins</h1>

      <div className="lo-plugins__content">
        <div className="lo-plugins__empty">
          <div className="lo-plugins__icon">
            <Icon name="plug" size={28} />
          </div>
          <h2 className="lo-plugins__empty-title">No Plugins Installed</h2>
          <p className="lo-plugins__empty-message">
            Plugins are small sub-tools that allow the orchestrator to perform actions on the host machine,
            such as "fetch web content by URL" or other integrations.
          </p>
          <p className="lo-plugins__empty-hint">
            Plugin support is coming soon. Check back later for updates!
          </p>
        </div>
      </div>
    </div>
  );
}