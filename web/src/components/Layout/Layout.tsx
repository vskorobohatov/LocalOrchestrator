import { useEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../../store';
import { clearOrchestratorApiKey } from '../../store/slices/settingsSlice';
import { Sidebar } from '../Sidebar/Sidebar';
import { WelcomeScreen } from '../WelcomeScreen/WelcomeScreen';
import './Layout.scss';

export function Layout() {
  const dispatch = useDispatch<AppDispatch>();
  const apiKey = useSelector((state: RootState) => state.settings.orchestratorApiKey);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const onUnauthorized = () => {
      dispatch(clearOrchestratorApiKey());
      setNotice('Your API key was rejected by the orchestrator. Enter it again to continue.');
    };
    window.addEventListener('lo:unauthorized', onUnauthorized);
    return () => window.removeEventListener('lo:unauthorized', onUnauthorized);
  }, [dispatch]);

  if (apiKey.length === 0) {
    return <WelcomeScreen notice={notice} />;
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