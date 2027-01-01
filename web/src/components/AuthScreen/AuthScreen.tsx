import { useEffect, useState, type FormEvent } from 'react';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '../../store';
import { setStatus } from '../../store/slices/authSlice';
import { useAuth } from '../../hooks/useAuth';
import { useConnection } from '../../hooks/useConnection';
import { clearToken, getStoredToken, login, register, unlock, type UnlockResult } from '../../api';
import { Button } from '../Button/Button';
import { Icon } from '../Icon/Icon';
import './AuthScreen.scss';

export interface AuthScreenProps {
  /** 'locked' = enter the operator token (step 1); 'account' = login/register (step 2). */
  step: 'locked' | 'account';
  notice: string | null;
}

/**
 * Two-step access in one screen: the operator token unlocks the app, then a user
 * account identifies who is using it. Login and register both re-present the stored
 * operator token, so no account is reachable without it.
 */
export function AuthScreen({ step, notice }: AuthScreenProps) {
  const dispatch = useDispatch<AppDispatch>();
  const { unlockAndProceed, completeSignIn } = useAuth();
  const { status: connectionStatus, reconnect } = useConnection();

  const [token, setToken] = useState('');
  const [reveal, setReveal] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [flags, setFlags] = useState<UnlockResult | null>(null);
  const [flagsError, setFlagsError] = useState<string | null>(null);
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [accountError, setAccountError] = useState<string | null>(null);

  useEffect(() => {
    if (step !== 'account') return;
    let active = true;
    void (async () => {
      const operator = getStoredToken();
      if (operator === null) {
        dispatch(setStatus({ status: 'locked' }));
        return;
      }
      try {
        const result = await unlock(operator);
        if (!active) return;
        setFlags(result);
        setMode(result.users_exist ? 'login' : 'register');
      } catch {
        if (active) setFlagsError('The stored access token was rejected. Enter it again to continue.');
      }
    })();
    return () => {
      active = false;
    };
  }, [step, dispatch]);

  const submitToken = async (event: FormEvent) => {
    event.preventDefault();
    const value = token.trim();
    if (value.length === 0 || busy) return;
    setBusy(true);
    setTokenError(null);
    try {
      await unlockAndProceed(value);
    } catch {
      setTokenError('That token was rejected. Open the RemoteControl dashboard, copy the token from the orchestrator card, and try again.');
    } finally {
      setBusy(false);
    }
  };

  const submitAccount = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setAccountError(null);
    try {
      const result = mode === 'login' ? await login(username.trim(), password) : await register(username.trim(), password);
      completeSignIn(result.token, result.user);
    } catch (error) {
      setAccountError(error instanceof Error ? error.message : 'Request failed. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const useDifferentToken = () => {
    clearToken();
    dispatch(setStatus({ status: 'locked' }));
  };

  if (step === 'locked') {
    return (
      <div className="lo-auth">
        <form className="lo-auth__card" onSubmit={submitToken}>
          <span className="lo-auth__logo">
            <Icon name="bolt" size={22} />
          </span>
          <h1 className="lo-auth__title">LocalOrchestrator</h1>
          <p className="lo-auth__subtitle">Route chats to your local LLM and image pipelines. Enter the operator token to begin.</p>

          <ol className="lo-auth__steps">
            <li>
              <span>1</span>Open the RemoteControl dashboard
            </li>
            <li>
              <span>2</span>Copy the token from the orchestrator card
            </li>
            <li>
              <span>3</span>Paste it below - then sign in or create your account
            </li>
          </ol>

          <div className="lo-auth__field">
            <input
              type={reveal ? 'text' : 'password'}
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="Orchestrator access token"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              aria-label="Orchestrator access token"
            />
            <button type="button" onClick={() => setReveal(!reveal)} aria-label={reveal ? 'Hide token' : 'Show token'}>
              <Icon name={reveal ? 'eye-off' : 'eye'} size={16} />
            </button>
          </div>

          <Button type="submit" disabled={busy || token.trim().length === 0}>
            {busy ? 'Checking…' : 'Unlock'}
          </Button>

          {tokenError !== null && (
            <p className="lo-auth__error">
              <Icon name="alert" size={15} />
              {tokenError}
            </p>
          )}
          {notice !== null && tokenError === null && (
            <p className="lo-auth__notice">
              <Icon name="alert" size={15} />
              {notice}
            </p>
          )}
          {connectionStatus === 'offline' && (
            <div className="lo-auth__offline">
              <p className="lo-auth__offline-text">
                <Icon name="alert" size={14} />
                The orchestrator is not reachable. The form stays open until it answers.
              </p>
              <button type="button" className="lo-auth__offline-refresh" onClick={reconnect}>
                <Icon name="refresh" size={13} />
                Refresh
              </button>
            </div>
          )}
        </form>
        <p className="lo-auth__foot">The token is stored locally in this browser and is only sent to the orchestrator as a bearer token.</p>
      </div>
    );
  }

  if (flagsError !== null) {
    return (
      <div className="lo-auth">
        <div className="lo-auth__card">
          <span className="lo-auth__logo">
            <Icon name="bolt" size={22} />
          </span>
          <h1 className="lo-auth__title">Access token rejected</h1>
          <p className="lo-auth__error">
            <Icon name="alert" size={15} />
            {flagsError}
          </p>
          <Button onClick={useDifferentToken}>Use a different token</Button>
        </div>
      </div>
    );
  }

  if (flags === null) {
    return (
      <div className="lo-auth">
        <div className="lo-auth__card lo-auth__card--center" role="status">
          Verifying access token…
        </div>
      </div>
    );
  }

  const registrationOpen = flags.allow_registration;
  return (
    <div className="lo-auth">
      <form className="lo-auth__card" onSubmit={submitAccount}>
        <span className="lo-auth__logo">
          <Icon name="user" size={22} />
        </span>
        <h1 className="lo-auth__title">{mode === 'login' ? 'Sign in' : 'Create your account'}</h1>
        <p className="lo-auth__subtitle">
          {mode === 'login'
            ? 'Your conversations live on the orchestrator - sign in from any device.'
            : 'This account will own your chats and attachments on this orchestrator.'}
        </p>

        {registrationOpen && (
          <div className="lo-auth__tabs" role="tablist" aria-label="Account mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              className={mode === 'login' ? 'lo-auth__tab lo-auth__tab--active' : 'lo-auth__tab'}
              onClick={() => {
                setMode('login');
                setAccountError(null);
              }}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              className={mode === 'register' ? 'lo-auth__tab lo-auth__tab--active' : 'lo-auth__tab'}
              onClick={() => {
                setMode('register');
                setAccountError(null);
              }}
            >
              Register
            </button>
          </div>
        )}

        <div className="lo-auth__stack">
          <label className="lo-auth__label" htmlFor="lo-auth-username">
            Username
          </label>
          <input
            id="lo-auth-username"
            className="lo-auth__input"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoComplete="username"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="e.g. alice"
            autoFocus
          />

          <label className="lo-auth__label" htmlFor="lo-auth-password">
            Password
          </label>
          <div className="lo-auth__field">
            <input
              id="lo-auth-password"
              type={reveal ? 'text' : 'password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              placeholder={mode === 'register' ? 'At least 10 characters' : 'Your password'}
            />
            <button type="button" onClick={() => setReveal(!reveal)} aria-label={reveal ? 'Hide password' : 'Show password'}>
              <Icon name={reveal ? 'eye-off' : 'eye'} size={16} />
            </button>
          </div>
        </div>

        <Button type="submit" disabled={busy || username.trim().length === 0 || password.length === 0}>
          {busy ? 'Working…' : mode === 'login' ? 'Sign in' : 'Create account'}
        </Button>

        {accountError !== null && (
          <p className="lo-auth__error">
            <Icon name="alert" size={15} />
            {accountError}
          </p>
        )}
        {notice !== null && accountError === null && (
          <p className="lo-auth__notice">
            <Icon name="alert" size={15} />
            {notice}
          </p>
        )}
        {connectionStatus === 'offline' && (
          <div className="lo-auth__offline">
            <p className="lo-auth__offline-text">
              <Icon name="alert" size={14} />
              The orchestrator is not reachable. The form stays open until it answers.
            </p>
            <button type="button" className="lo-auth__offline-refresh" onClick={reconnect}>
              <Icon name="refresh" size={13} />
              Refresh
            </button>
          </div>
        )}
        <button type="button" className="lo-auth__link" onClick={useDifferentToken}>
          Use a different access token
        </button>
      </form>
    </div>
  );
}