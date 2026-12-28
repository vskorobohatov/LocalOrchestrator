import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { defaultSettings, type AppSettings } from '../../types/settings';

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
  return base;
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
      return defaultSettings;
    },
  },
});

export const { setStrataApiUrl, setStrataApiKey, setOpenOnStartup, resetSettings } = settingsSlice.actions;
export default settingsSlice.reducer;