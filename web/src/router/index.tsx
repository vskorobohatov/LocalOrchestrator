import { createBrowserRouter, Navigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { Layout } from '../components/Layout/Layout';
import { ChatViewPage } from '../pages/ChatView/ChatViewPage';
import { SettingsPage } from '../pages/Settings/SettingsPage';
import { PluginsPage } from '../pages/Plugins/PluginsPage';
import { NotFoundPage } from '../pages/NotFound/NotFoundPage';
import type { RootState } from '../store';

/** Build-time base path the GUI is served under. Set VITE_APP_BASE=/apps/orchestrator for the
 *  nginx deployment; empty (direct 127.0.0.1:8094 access) means routes are root-absolute. */
const basename = (import.meta.env.VITE_APP_BASE ?? '').replace(/\/+$/, '');

function IndexRedirect() {
  const openOnStartup = useSelector((state: RootState) => state.settings.openOnStartup);
  const items = useSelector((state: RootState) => state.conversations.items);

  if (openOnStartup === 'last_chat' && items.length > 0) {
    const last = [...items].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    return <Navigate to={`/chats/${last.id}`} replace />;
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