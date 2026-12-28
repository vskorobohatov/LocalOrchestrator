import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { AuthUser } from '../../api';

/**
 * Access state machine:
 *  checking - bootstrap is verifying stored credentials
 *  locked   - no operator token on this device (step 1 of access)
 *  account  - operator token known; user must log in / register (step 2)
 *  ready    - a user session is active
 */
export type AuthStatus = 'checking' | 'locked' | 'account' | 'ready';

export interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  notice: string | null;
}

const initialState: AuthState = { status: 'checking', user: null, notice: null };

const authSlice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    checking(state) {
      state.status = 'checking';
    },
    setStatus(state, action: PayloadAction<{ status: AuthStatus; notice?: string | null }>) {
      state.status = action.payload.status;
      state.notice = action.payload.notice ?? null;
      if (action.payload.status !== 'ready') state.user = null;
    },
    setReady(state, action: PayloadAction<AuthUser>) {
      state.status = 'ready';
      state.user = action.payload;
      state.notice = null;
    },
    signOut(state, action: PayloadAction<string | null>) {
      state.status = 'account';
      state.user = null;
      state.notice = action.payload;
    },
  },
});

export const { checking, setStatus, setReady, signOut } = authSlice.actions;
export default authSlice.reducer;