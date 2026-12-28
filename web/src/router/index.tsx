import { useEffect } from 'react';
import { createBrowserRouter, Navigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { Layout } from '../components/Layout/Layout';
import { Spinner } from '../components/Spinner/Spinner';
import { ChatViewPage } from '../pages/ChatView/ChatViewPage';
import { SettingsPage } from '../pages/Settings/SettingsPage';
import { PluginsPage } from '../pages/Plugins/PluginsPage';
import { NotFoundPage } from '../pages/NotFound/NotFoundPage';
import { useConversations } from '../hooks/useConversations';
import type { RootState } from '../store';
import './indexBoot.scss';

/** Build-time base path the GUI is served under. Set VITE_APP_BASE=/apps/orchestrator for the
 *  nginx deployment; empty (direct 127.0.0.1:8094 access) means routes are root-absolute. */
const basename = (import.meta.env.VITE_APP_BASE ?? '').replace(/\/+$/, '');

function IndexRedirect() {
  const openOnStartup = useSelector((state: RootState) => state.settings.openOnStartup);
  const conversations = useSelector((state: RootState) => state.conversations);
  const { loadList } = useConversations();

  // The list is server-owned now: wait for it so "last chat" survives a cold start.
  useEffect(() => {
    if (!conversations.loaded) void loadList().catch(() => {});
  }, [conversations.loaded, loadList]);

  if (!conversations.loaded) {
    return (
      <div className="lo-boot-redirect" role="status" aria-label="Loading">
        <Spinner />
      </div>
    );
  }

  if (openOnStartup === 'last_chat' && conversations.items.length > 0) {
    const last = [...conversations.items].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (last !== undefined) return <Navigate to={`/chats/${last.id}`} replace />;
  }
  return <Navigate to="/chats/new" replace />;
}

export const router = createBrowserRouter(
  [
    {
      path: '/',
      element: <Layout />,
      children: [
        { index: true, element: <IndexRedirect /> },
        { path: 'chats', element: <Navigate to="/chats/new" replace /> },
        { path: 'chats/:id', element: <ChatViewPage /> },
        { path: 'settings', element: <SettingsPage /> },
        { path: 'plugins', element: <PluginsPage /> },
      ],
    },
    {
      path: '*',
      element: <NotFoundPage />,
    },
  ],
  { basename },
);