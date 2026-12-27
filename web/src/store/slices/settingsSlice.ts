import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { defaultSettings, type AppSettings } from '../../types/settings';
import { getStoredToken, storeToken, clearToken } from '../../api';

const loadSettings = (): AppSettings => {
  let base = defaultSettings;
  try {
    const stored = localStorage.getItem('lo_settings');
    if (stored !== null) {
      base = { ...defaultSettings, ...(JSON.parse(stored) as Partial<AppSettings>) };
    }
  } catch {
    localStorage.removeItem('lo_settings');
  }
  return { ...base, orchestratorApiKey: getStoredToken() ?? '' };
};

const saveSettings = (settings: AppSettings): void => {
  try {
    localStorage.setItem('lo_settings', JSON.stringify(settings));
  } catch {
    // storage unavailable; state stays in memory
  }
};

const initialState: AppSettings = loadSettings();

const settingsSlice = createSlice({
  name: 'settings',
  initialState,
  reducers: {
    setOrchestratorApiKey(state, action: PayloadAction<string>) {
      state.orchestratorApiKey = action.payload;
      if (action.payload.length > 0) storeToken(action.payload);
      else clearToken();
      saveSettings(state);
    },
    clearOrchestratorApiKey(state) {
      state.orchestratorApiKey = '';
      clearToken();
      saveSettings(state);
    },
    setStrataApiUrl(state, action: PayloadAction<string>) {
      state.strataApiUrl = action.payload;
      saveSettings(state);
    },
    setStrataApiKey(state, action: PayloadAction<string>) {
      state.strataApiKey = action.payload;
      saveSettings(state);
    },
    setOpenOnStartup(state, action: PayloadAction<'chats_list' | 'last_chat'>) {
      state.openOnStartup = action.payload;
      saveSettings(state);
    },
    resetSettings() {
      try {
        localStorage.removeItem('lo_settings');
      } catch {
        // storage unavailable
      }
      clearToken();
      return defaultSettings;
    },
  },
});

export const {
  setOrchestratorApiKey,
  clearOrchestratorApiKey,
  setStrataApiUrl,
  setStrataApiKey,
  setOpenOnStartup,
  resetSettings,
} = settingsSlice.actions;
export default settingsSlice.reducer;