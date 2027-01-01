import { createSlice } from '@reduxjs/toolkit';

export type ConnectionStatus = 'checking' | 'live' | 'reconnecting' | 'offline';

interface ConnectionState {
  status: ConnectionStatus;
  lastSeenAt: number | null;
}

const initialState: ConnectionState = { status: 'checking', lastSeenAt: null };

const connectionSlice = createSlice({
  name: 'connection',
  initialState,
  reducers: {
    setLive(state) {
      state.status = 'live';
      state.lastSeenAt = Date.now();
    },
    setReconnecting(state) {
      state.status = 'reconnecting';
    },
    setOffline(state) {
      state.status = 'offline';
    },
  },
});

export const { setLive, setReconnecting, setOffline } = connectionSlice.actions;
export default connectionSlice.reducer;