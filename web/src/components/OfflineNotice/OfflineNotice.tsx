import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { loadOfflineIdentity } from '../../api';
import { Icon } from '../Icon/Icon';
import './OfflineNotice.scss';

function formatLastSeen(timestamp: number): string {
  const date = new Date(timestamp);
  const now = Date.now();
  const diffMs = now - timestamp;
  if (diffMs < 60_000) return 'just now';
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)} min ago`;
  if (diffMs < 86_400_000) return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export interface OfflineNoticeProps {
  reconnecting: boolean;
  onReconnect: () => void;
}

/**
 * Shown in place of the ordinary app content while the host answers nothing. It names what is
 * missing and offers the one action that can help, instead of a loader that can never finish.
 */
export function OfflineNotice({ reconnecting, onReconnect }: OfflineNoticeProps) {
  const identity = loadOfflineIdentity();
  const lastSeenAt = useSelector((state: RootState) => state.connection.lastSeenAt);

  return (
    <div className="lo-offline-notice" role="status">
      <div className="lo-offline-notice__content">
        <span className="lo-offline-notice__icon" aria-hidden="true">
          <Icon name="alert" size={18} />
        </span>
        <div className="lo-offline-notice__text">
          <strong className="lo-offline-notice__headline">Host unreachable</strong>
          <span className="lo-offline-notice__detail">
            {identity !== null
              ? `signed in as ${identity.username}${lastSeenAt !== null ? ` · last seen ${formatLastSeen(lastSeenAt)}` : ''}`
              : 'this app has not been signed in on this device'}
            {' · chats and generation need the orchestrator to be running'}
          </span>
        </div>
        <button
          type="button"
          className="lo-offline-notice__refresh"
          disabled={reconnecting}
          onClick={onReconnect}
        >
          {reconnecting ? (
            <>
              <Icon name="refresh" size={14} />
              Checking…
            </>
          ) : (
            <>
              <Icon name="refresh" size={14} />
              Refresh
            </>
          )}
        </button>
      </div>
    </div>
  );
}