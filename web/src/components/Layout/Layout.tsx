import { useEffect, useRef } from 'react';
import { Outlet } from 'react-router-dom';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '../../store';
import { useAuth, SESSION_EXPIRED_NOTICE } from '../../hooks/useAuth';
import { useConversations } from '../../hooks/useConversations';
import { hasLegacyConversations, migrateLegacyConversations } from '../../hooks/legacyMigration';
import { Sidebar } from '../Sidebar/Sidebar';
import { AuthScreen } from '../AuthScreen/AuthScreen';
import { Spinner } from '../Spinner/Spinner';
import './Layout.scss';

export function Layout() {
  const dispatch = useDispatch<AppDispatch>();
  const { auth, handleUnauthorized } = useAuth();
  const { loadList } = useConversations();
  const migrated = useRef(false);

  // Any 401 from the api layer (session expired, token rotated) lands here: the api
  // module already cleared the failed credential; we drop to the right auth step.
  useEffect(() => {
    const onUnauthorized = () => handleUnauthorized(SESSION_EXPIRED_NOTICE);
    window.addEventListener('lo:unauthorized', onUnauthorized);
    return () => window.removeEventListener('lo:unauthorized', onUnauthorized);
  }, [handleUnauthorized, dispatch]);

  // Once per session: pull the conversation list, and import any chats that still
  // live in localStorage from the pre-server era (only into an empty account).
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
        // Non-fatal: the sidebar retries on its own mount.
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

  return (
    <div className="lo-layout">
      <Sidebar />
      <div className="lo-layout__main">
        <Outlet />
      </div>
    </div>
  );
}