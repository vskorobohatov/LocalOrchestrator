import { useCallback, useEffect } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../store';
import { checking, setStatus, setReady } from '../store/slices/authSlice';
import { clearAll } from '../store/slices/conversationsSlice';
import {
  clearOfflineIdentity,
  clearSessionToken,
  clearToken,
  fetchMe,
  getStoredToken,
  getSessionToken,
  isNetworkError,
  loadOfflineIdentity,
  logout as apiLogout,
  saveOfflineIdentity,
  storeSessionToken,
  storeToken,
  unlock,
  type AuthUser,
  type UnlockResult,
} from '../api';

export const SESSION_EXPIRED_NOTICE = 'Your session expired. Sign in again to continue.';

/**
 * Bootstrap runs exactly once per page load, no matter how many components call
 * useAuth(): a per-instance ref would let a late-mounted component (Sidebar,
 * AccountSection) re-dispatch `checking`, tearing down the very tree it lives in
 * and restarting the cycle. Module state survives those remounts by design.
 */
let bootstrapStarted = false;

/**
 * Access bootstrap + transitions. The GUI is two-step by design: the operator token
 * unlocks the app (step 1), then a user account identifies who is using it (step 2).
 */
export function useAuth() {
  const auth = useSelector((state: RootState) => state.auth);
  const dispatch = useDispatch<AppDispatch>();

  useEffect(() => {
    if (bootstrapStarted) return;
    bootstrapStarted = true;
    dispatch(checking());
    void (async () => {
      let sessionRejected = false;
      const session = getSessionToken();
      if (session !== null) {
        try {
          const me = await fetchMe();
          if (me.user !== null) {
            saveOfflineIdentity(me.user.username);
            dispatch(setReady(me.user));
            return;
          }
          clearSessionToken();
        } catch (error) {
          if (error instanceof Error && error.message === 'unauthorized') {
            sessionRejected = true;
          } else if (isNetworkError(error)) {
            const identity = loadOfflineIdentity();
            if (identity !== null) {
              dispatch(setReady({ id: '', username: identity.username }));
              return;
            }
          }
        }
      }
      const operator = getStoredToken();
      dispatch(
        setStatus({
          status: operator === null ? 'locked' : 'account',
          notice: sessionRejected ? SESSION_EXPIRED_NOTICE : null,
        }),
      );
    })();
  }, [dispatch]);

  /** Step 1: validate + store the operator token, then move to the account step. */
  const unlockAndProceed = useCallback(
    async (token: string): Promise<UnlockResult> => {
      const result = await unlock(token);
      storeToken(token);
      dispatch(setStatus({ status: 'account' }));
      return result;
    },
    [dispatch],
  );

  /** Step 2 completed: a session token exists from here on. */
  const completeSignIn = useCallback(
    (token: string, user: AuthUser) => {
      storeSessionToken(token);
      saveOfflineIdentity(user.username);
      dispatch(setReady(user));
    },
    [dispatch],
  );

  const signOutUser = useCallback(async () => {
    await apiLogout();
    clearOfflineIdentity();
    dispatch(clearAll());
    dispatch(setStatus({ status: getStoredToken() === null ? 'locked' : 'account' }));
  }, [dispatch]);

  const forgetDevice = useCallback(() => {
    clearSessionToken();
    clearToken();
    clearOfflineIdentity();
    dispatch(clearAll());
    dispatch(setStatus({ status: 'locked' }));
  }, [dispatch]);

  /** Fired by the api layer when a stored credential stops working. */
  const handleUnauthorized = useCallback(
    (notice: string | null) => {
      clearOfflineIdentity();
      dispatch(clearAll());
      dispatch(setStatus({ status: getStoredToken() === null ? 'locked' : 'account', notice }));
    },
    [dispatch],
  );

  return { auth, unlockAndProceed, completeSignIn, signOutUser, forgetDevice, handleUnauthorized };
}