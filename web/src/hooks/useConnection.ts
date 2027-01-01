import { useCallback, useEffect } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../store';
import { setLive, setOffline, setReconnecting, type ConnectionStatus } from '../store/slices/connectionSlice';

const API_BASE = (import.meta.env.VITE_APP_BASE ?? '').replace(/\/+$/, '');
const REPROBE_INTERVAL_MS = 15_000;

async function probeHost(): Promise<boolean> {
  try {
    const response = await fetch(`${API_BASE}/health`, { cache: 'no-store' });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Tracks whether the orchestrator host answers. The browser's online/offline events fire
 * before any request would time out, so they drive the status immediately; while offline a
 * slow re-probe runs so the app recovers on its own when the host comes back. A manual
 * reconnect re-probes /health without a page reload.
 */
export function useConnection(): { status: ConnectionStatus; lastSeenAt: number | null; reconnect: () => void } {
  const connection = useSelector((state: RootState) => state.connection);
  const dispatch = useDispatch<AppDispatch>();

  const reconnect = useCallback(() => {
    dispatch(setReconnecting());
    void probeHost().then((alive) => {
      if (alive) {
        dispatch(setLive());
      } else {
        dispatch(setOffline());
      }
    });
  }, [dispatch]);

  useEffect(() => {
    const goOffline = () => dispatch(setOffline());
    const goOnline = () => reconnect();
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, [dispatch, reconnect]);

  useEffect(() => {
    let disposed = false;
    void probeHost().then((alive) => {
      if (disposed) return;
      if (alive) {
        dispatch(setLive());
      } else {
        dispatch(setOffline());
      }
    });
    return () => {
      disposed = true;
    };
  }, [dispatch]);

  useEffect(() => {
    if (connection.status !== 'offline') return;
    const timer = window.setInterval(() => {
      void probeHost().then((alive) => {
        if (alive) dispatch(setLive());
      });
    }, REPROBE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [connection.status, dispatch]);

  return { status: connection.status, lastSeenAt: connection.lastSeenAt, reconnect };
}