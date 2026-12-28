import { useState, type FormEvent } from 'react';
import { useSelector } from 'react-redux';
import type { RootState } from '../../../store';
import { useAuth } from '../../../hooks/useAuth';
import { changePassword, deleteAccount } from '../../../api';
import { TextField } from '../../../components/TextField/TextField';
import { Button } from '../../../components/Button/Button';
import { Icon } from '../../../components/Icon/Icon';

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

/** Account management: who am I, change password, sign out, and the danger zone. */
export function AccountSection() {
  const user = useSelector((state: RootState) => state.auth.user);
  const { signOutUser, forgetDevice } = useAuth();

  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [pwStatus, setPwStatus] = useState<SaveStatus>('idle');
  const [pwError, setPwError] = useState<string | null>(null);

  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deletePw, setDeletePw] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const submitPassword = async (event: FormEvent) => {
    event.preventDefault();
    if (pwStatus === 'saving') return;
    setPwStatus('saving');
    setPwError(null);
    try {
      await changePassword(current, next);
      setCurrent('');
      setNext('');
      setPwStatus('saved');
    } catch (error) {
      setPwError(error instanceof Error ? error.message : 'Password change failed.');
      setPwStatus('error');
    }
  };

  const submitDelete = async (event: FormEvent) => {
    event.preventDefault();
    if (deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteAccount(deletePw);
      // The account (and its sessions) are gone; drop every local credential.
      forgetDevice();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : 'Account deletion failed.');
      setDeleting(false);
    }
  };

  return (
    <section className="lo-settings-section">
      <div className="lo-settings-section__head">
        <h2 className="lo-settings-section__title">Account</h2>
        {user !== null && <span className="lo-settings-section__badge lo-settings-section__badge--ok">{user.username}</span>}
      </div>

      <div className="lo-settings-section__content">
        <p className="lo-settings-section__hint">
          Conversations and attachments belong to this account and follow you across devices. The access token that
          unlocked this app stays on the device only.
        </p>

        <form className="lo-settings-section__row lo-settings-section__stack" onSubmit={submitPassword}>
          <TextField
            label="Current password"
            name="currentPassword"
            type="password"
            value={current}
            onChange={(event) => {
              setCurrent(event.target.value);
              setPwStatus('idle');
            }}
            autoComplete="current-password"
          />
          <TextField
            label="New password"
            name="newPassword"
            type="password"
            value={next}
            onChange={(event) => {
              setNext(event.target.value);
              setPwStatus('idle');
            }}
            autoComplete="new-password"
          />
          <Button type="submit" disabled={pwStatus === 'saving' || current.length === 0 || next.length === 0}>
            {pwStatus === 'saving' ? 'Saving…' : 'Change password'}
          </Button>
        </form>

        {pwStatus === 'error' && pwError !== null && <p className="lo-settings-section__error">{pwError}</p>}
        {pwStatus === 'saved' && (
          <p className="lo-settings-section__saved">
            <Icon name="check" size={14} /> Password changed - other devices were signed out.
          </p>
        )}

        <Button variant="ghost" onClick={() => void signOutUser()}>
          Sign out
        </Button>

        <div className="lo-settings-section__danger">
          <h3>Danger zone</h3>
          {!confirmingDelete ? (
            <Button variant="danger" onClick={() => setConfirmingDelete(true)}>
              Delete account…
            </Button>
          ) : (
            <form className="lo-settings-section__stack" onSubmit={submitDelete}>
              <p className="lo-settings-section__hint">
                This permanently deletes your conversations, attachments and account. There is no undo.
              </p>
              <TextField
                label="Confirm with your password"
                name="deletePassword"
                type="password"
                value={deletePw}
                onChange={(event) => {
                  setDeletePw(event.target.value);
                  setDeleteError(null);
                }}
                autoComplete="current-password"
              />
              {deleteError !== null && <p className="lo-settings-section__error">{deleteError}</p>}
              <div className="lo-settings-section__row">
                <Button type="submit" variant="danger" disabled={deleting || deletePw.length === 0}>
                  {deleting ? 'Deleting…' : 'Delete forever'}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setConfirmingDelete(false);
                    setDeletePw('');
                    setDeleteError(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}