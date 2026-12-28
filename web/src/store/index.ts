import { configureStore, combineReducers } from '@reduxjs/toolkit';
import settingsReducer from './slices/settingsSlice';
import authReducer from './slices/authSlice';
import conversationsReducer from './slices/conversationsSlice';
import uiReducer from './slices/uiSlice';

const rootReducer = combineReducers({
  settings: settingsReducer,
  auth: authReducer,
  conversations: conversationsReducer,
  ui: uiReducer,
});

export const store = configureStore({
  reducer: rootReducer,
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware({
      serializableCheck: false,
    }),
});

export type RootState = ReturnType<typeof rootReducer>;
export type AppDispatch = typeof store.dispatch;