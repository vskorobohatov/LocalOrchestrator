import { useEffect, useRef } from 'react';
import { Outlet } from 'react-router-dom';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '../../store';
import { useAuth, SESSION_EXPIRED_NOTICE } from '../../hooks/useAuth';
import { useConnection } from '../../hooks/useConnection';
import { useConversations } from '../../hooks/useConversations';
import { hasLegacyConversations, migrateLegacyConversations } from '../../hooks/legacyMigration';
import { Sidebar } from '../Sidebar/Sidebar';
import { AuthScreen } from '../AuthScreen/AuthScreen';
import { OfflineNotice } from '../OfflineNotice/OfflineNotice';
import { Spinner } from '../Spinner/Spinner';
import './Layout.scss';

export function Layout() {
  const dispatch = useDispatch<AppDispatch>();
  const { auth, handleUnauthorized } = useAuth();
  const { status: connectionStatus, reconnect } = useConnection();
  const { loadList } = useConversations();
  const migrated = useRef(false);

  useEffect(() => {
    const onUnauthorized = () => handleUnauthorized(SESSION_EXPIRED_NOTICE);
    window.addEventListener('lo:unauthorized', onUnauthorized);
    return () => window.removeEventListener('lo:unauthorized', onUnauthorized);
  }, [handleUnauthorized, dispatch]);

  useEffect(() => {
    if (auth.status !== 'ready' || migrated.current) return;
    migrated.current = true;
    void (async () => {
      try {
        const items = await loadList();
        if (items.length === 0 && hasLegacyConversations()) {
          await migrateLegacyConversations();
          await loadList();
        }
      } catch {
      }
    })();
  }, [auth.status, loadList]);

  if (auth.status === 'checking') {
    return (
      <div className="lo-layout__boot" role="status" aria-label="Connecting">
        <Spinner />
      </div>
    );
  }

  if (auth.status === 'locked' || auth.status === 'account') {
    return <AuthScreen step={auth.status} notice={auth.notice} />;
  }

  const offline = connectionStatus === 'offline';

  return (
    <div className="lo-layout">
      <Sidebar connectionStatus={connectionStatus} onReconnect={reconnect} />
      <div className="lo-layout__main">
        {offline && <OfflineNotice reconnecting={false} onReconnect={reconnect} />}
        <Outlet />
      </div>
    </div>
  );
}