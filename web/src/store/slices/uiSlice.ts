import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

interface UIState {
  sidebarCollapsed: boolean;
  navOpen: boolean;
}

const loadUi = (): UIState => {
  try {
    const stored = localStorage.getItem('lo_ui');
    if (stored !== null) {
      const parsed = JSON.parse(stored) as Partial<Pick<UIState, 'sidebarCollapsed'>>;
      return { sidebarCollapsed: parsed.sidebarCollapsed ?? false, navOpen: false };
    }
  } catch {
    localStorage.removeItem('lo_ui');
  }
  return { sidebarCollapsed: false, navOpen: false };
};

const saveUi = (state: UIState): void => {
  try {
    localStorage.setItem('lo_ui', JSON.stringify({ sidebarCollapsed: state.sidebarCollapsed }));
  } catch {
    // storage unavailable; state stays in memory
  }
};

const initialState: UIState = loadUi();

const uiSlice = createSlice({
  name: 'ui',
  initialState,
  reducers: {
    toggleSidebar(state) {
      state.sidebarCollapsed = !state.sidebarCollapsed;
      saveUi(state);
    },
    setSidebarCollapsed(state, action: PayloadAction<boolean>) {
      state.sidebarCollapsed = action.payload;
      saveUi(state);
    },
    setNavOpen(state, action: PayloadAction<boolean>) {
      state.navOpen = action.payload;
    },
  },
});

export const { toggleSidebar, setSidebarCollapsed, setNavOpen } = uiSlice.actions;
export default uiSlice.reducer;