import { PageHeader } from '../../components/PageHeader/PageHeader';
import { AccountSection } from './sections/AccountSection';
import { StrataSection } from './sections/StrataSection';
import { StartupSection } from './sections/StartupSection';
import './sections/SettingsSection.scss';
import './SettingsPage.scss';

export function SettingsPage() {
  return (
    <div className="lo-settings">
      <PageHeader title="Settings" />
      <div className="lo-settings__body">
        <div className="lo-settings__sections">
          <AccountSection />
          <StrataSection />
          <StartupSection />
        </div>
      </div>
    </div>
  );
}