import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../store';
import {
  setOrchestratorApiKey,
  clearOrchestratorApiKey,
  setStrataApiUrl,
  setStrataApiKey,
  setOpenOnStartup,
} from '../store/slices/settingsSlice';

export const useSettings = () => {
  const dispatch = useDispatch<AppDispatch>();
  const settings = useSelector((state: RootState) => state.settings);

  return {
    settings,
    setOrchestratorApiKey: (key: string) => dispatch(setOrchestratorApiKey(key)),
    clearOrchestratorApiKey: () => dispatch(clearOrchestratorApiKey()),
    setStrataApiUrl: (url: string) => dispatch(setStrataApiUrl(url)),
    setStrataApiKey: (key: string) => dispatch(setStrataApiKey(key)),
    setOpenOnStartup: (value: 'chats_list' | 'last_chat') => dispatch(setOpenOnStartup(value)),
  };
};