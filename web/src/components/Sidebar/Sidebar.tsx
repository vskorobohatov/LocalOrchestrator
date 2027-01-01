import { useEffect, useMemo, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../../store';
import { setNavOpen, setSidebarCollapsed } from '../../store/slices/uiSlice';
import { useConversations } from '../../hooks/useConversations';
import { useAuth } from '../../hooks/useAuth';
import { Icon } from '../Icon/Icon';
import type { ConversationSummary } from '../../types/conversation';
import type { ConnectionStatus } from '../../store/slices/connectionSlice';
import './Sidebar.scss';

const DAY_MS = 86_400_000;

function groupLabel(timestamp: number): string {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (timestamp >= startOfToday) return 'Today';
  if (timestamp >= startOfToday - DAY_MS) return 'Yesterday';
  if (timestamp >= startOfToday - 7 * DAY_MS) return 'Previous 7 days';
  return 'Older';
}

interface ConversationRowProps {
  conversation: ConversationSummary;
  active: boolean;
  onRename: (title: string) => void;
  onDelete: () => void;
}

function ConversationRow({ conversation, active, onRename, onDelete }: ConversationRowProps) {
  const [mode, setMode] = useState<'view' | 'rename' | 'confirm'>('view');
  const [title, setTitle] = useState(conversation.title);

  useEffect(() => {
    if (mode === 'view') setTitle(conversation.title);
  }, [conversation.title, mode]);

  const commitRename = () => {
    const next = title.trim();
    if (next.length > 0 && next !== conversation.title) onRename(next);
    setMode('view');
  };

  if (mode === 'rename') {
    return (
      <div className="lo-sidebar__row">
        <form
          className="lo-sidebar__rename-form"
          onSubmit={(event) => {
            event.preventDefault();
            commitRename();
          }}
        >
          <input
            className="lo-sidebar__rename"
            value={title}
            autoFocus
            onChange={(event) => setTitle(event.target.value)}
            onBlur={commitRename}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setMode('view');
            }}
            aria-label="Rename conversation"
          />
        </form>
      </div>
    );
  }

  if (mode === 'confirm') {
    return (
      <div className="lo-sidebar__row lo-sidebar__row--confirm">
        <span className="lo-sidebar__confirm-text">Delete chat?</span>
        <button
          type="button"
          className="lo-sidebar__confirm-btn lo-sidebar__confirm-btn--yes"
          onClick={() => {
            setMode('view');
            onDelete();
          }}
          aria-label="Confirm delete"
        >
          <Icon name="check" size={14} />
        </button>
        <button
          type="button"
          className="lo-sidebar__confirm-btn"
          onClick={() => setMode('view')}
          aria-label="Cancel delete"
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    );
  }

  return (
    <div className={`lo-sidebar__row${active ? ' lo-sidebar__row--active' : ''}`}>
      <NavLink to={`/chats/${conversation.id}`} className="lo-sidebar__row-link" title={conversation.title}>
        <Icon name="message" size={15} />
        <span className="lo-sidebar__row-title">{conversation.title}</span>
      </NavLink>
      <div className="lo-sidebar__row-actions">
        <button
          type="button"
          onClick={() => {
            setTitle(conversation.title);
            setMode('rename');
          }}
          aria-label={`Rename ${conversation.title}`}
        >
          <Icon name="pencil" size={13} />
        </button>
        <button
          type="button"
          onClick={() => setMode('confirm')}
          aria-label={`Delete ${conversation.title}`}
        >
          <Icon name="trash" size={13} />
        </button>
      </div>
    </div>
  );
}

export interface SidebarProps {
  connectionStatus: ConnectionStatus;
  onReconnect: () => void;
}

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  checking: 'connecting',
  live: 'connected',
  reconnecting: 'reconnecting',
  offline: 'offline',
};

export function Sidebar({ connectionStatus, onReconnect }: SidebarProps) {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const location = useLocation();
  const sidebarCollapsed = useSelector((state: RootState) => state.ui.sidebarCollapsed);
  const navOpen = useSelector((state: RootState) => state.ui.navOpen);
  const conversationsState = useSelector((state: RootState) => state.conversations);
  const { auth, signOutUser } = useAuth();
  const { loadList, rename, remove } = useConversations();

  useEffect(() => {
    dispatch(setNavOpen(false));
  }, [dispatch, location.pathname]);

  useEffect(() => {
    if (!navOpen) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') dispatch(setNavOpen(false));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dispatch, navOpen]);

  useEffect(() => {
    if (!conversationsState.loaded) void loadList().catch(() => {});
  }, [conversationsState.loaded, loadList]);

  const groups = useMemo(() => {
    const sorted = [...conversationsState.items].sort((a, b) => b.updatedAt - a.updatedAt);
    const result: { label: string; items: ConversationSummary[] }[] = [];
    for (const item of sorted) {
      const label = groupLabel(item.updatedAt);
      const last = result[result.length - 1];
      if (last !== undefined && last.label === label) last.items.push(item);
      else result.push({ label, items: [item] });
    }
    return result;
  }, [conversationsState.items]);

  const activeId = location.pathname.split('/')[2] ?? null;
  const isDraftActive = location.pathname === '/chats/new';

  return (
    <>
      <aside
        className={[
          'lo-sidebar',
          sidebarCollapsed ? 'lo-sidebar--collapsed' : '',
          navOpen ? 'lo-sidebar--open' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <div className="lo-sidebar__header">
          <span className="lo-sidebar__logo">
            <Icon name="bolt" size={16} />
          </span>
          <span className="lo-sidebar__title">LocalOrchestrator</span>
          <span
            className={`lo-sidebar__status lo-sidebar__status--${connectionStatus}`}
            title={STATUS_LABEL[connectionStatus]}
            aria-label={STATUS_LABEL[connectionStatus]}
          >
            <span className="lo-sidebar__status-dot" />
          </span>
        </div>

        <div className="lo-sidebar__actions">
          <button
            type="button"
            className={`lo-sidebar__new${isDraftActive ? ' lo-sidebar__new--active' : ''}`}
            onClick={() => navigate('/chats/new')}
          >
            <Icon name="plus" size={16} />
            <span className="lo-sidebar__label">New chat</span>
          </button>
          {connectionStatus === 'offline' && (
            <button
              type="button"
              className="lo-sidebar__reconnect"
              onClick={onReconnect}
              aria-label="Try to reconnect to the orchestrator"
            >
              <Icon name="refresh" size={14} />
              <span className="lo-sidebar__label">Try again</span>
            </button>
          )}
        </div>

        <nav className="lo-sidebar__chats" aria-label="Conversations">
          {groups.length === 0 ? (
            <p className="lo-sidebar__empty">No conversations yet</p>
          ) : (
            groups.map((group) => (
              <div key={group.label} className="lo-sidebar__group">
                <p className="lo-sidebar__group-label">{group.label}</p>
                {group.items.map((conv) => (
                  <ConversationRow
                    key={conv.id}
                    conversation={conv}
                    active={conv.id === activeId}
                    onRename={(title) => void rename(conv.id, title).catch(() => {})}
                    onDelete={() => void remove(conv.id).catch(() => {})}
                  />
                ))}
              </div>
            ))
          )}
        </nav>

        <nav className="lo-sidebar__footer" aria-label="Navigation">
          <NavLink
            to="/settings"
            className={({ isActive }) => `lo-sidebar__nav-item${isActive ? ' lo-sidebar__nav-item--active' : ''}`}
          >
            <Icon name="sliders" size={16} />
            <span className="lo-sidebar__label">Settings</span>
          </NavLink>
          <NavLink
            to="/plugins"
            className={({ isActive }) => `lo-sidebar__nav-item${isActive ? ' lo-sidebar__nav-item--active' : ''}`}
          >
            <Icon name="plug" size={16} />
            <span className="lo-sidebar__label">Plugins</span>
          </NavLink>
          <button
            type="button"
            className="lo-sidebar__nav-item"
            onClick={() => dispatch(setSidebarCollapsed(!sidebarCollapsed))}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            <Icon name="panel" size={16} />
            <span className="lo-sidebar__label">Collapse</span>
          </button>
          {auth.user !== null && (
            <div className="lo-sidebar__account">
              <span className="lo-sidebar__account-name" title={auth.user.username}>
                <Icon name="user" size={15} />
                <span className="lo-sidebar__label">{auth.user.username}</span>
              </span>
              <button
                type="button"
                className="lo-sidebar__account-signout"
                onClick={() => void signOutUser()}
                aria-label="Sign out"
                title="Sign out"
              >
                <Icon name="logout" size={15} />
              </button>
            </div>
          )}
        </nav>
      </aside>

      {navOpen && (
        <div className="lo-sidebar__overlay" onClick={() => dispatch(setNavOpen(false))} aria-hidden="true" />
      )}
    </>
  );
}