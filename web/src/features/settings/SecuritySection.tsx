import { useEffect, useState } from 'react';
import { passwordProblem } from '@server/password-policy';
import { ApiError, api } from '../../api/client';
import { TextField } from '../../components/AuthCard';
import { PasswordHint } from '../../components/PasswordHint';
import { signOut } from '../../lib/signOut';
import { ApiKeysPanel } from './ApiKeysPanel';
import { clearNotice, readNotice, reloadWithNotice } from './reloadNotice';
import { SettingRow, SettingsGroup } from './SettingsControls';
import { UserPasswordPanel } from './UserPasswordPanel';

export function SecuritySection() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [message, setMessage] = useState(() => readNotice('admin'));
  useEffect(() => clearNotice('admin'), []);

  const changePassword = async () => {
    setMessage(null);
    try {
      await api.changePassword(current, next);
      reloadWithNotice('admin', 'Password updated. Other browsers using it are signed out.');
    } catch (err) {
      setMessage({ ok: false, text: err instanceof ApiError ? err.message : 'Failed to update' });
    }
  };

  return (
    <>
      <SettingsGroup title="Admin password">
        <form
          className="max-w-md space-y-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void changePassword();
          }}
        >
          <TextField
            label="Current password"
            type="password"
            value={current}
            onChange={setCurrent}
            autoComplete="current-password"
          />
          <TextField
            label="New password"
            type="password"
            value={next}
            onChange={setNext}
            autoComplete="new-password"
            hint={<PasswordHint password={next} />}
          />
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="submit"
              className="btn-primary"
              disabled={!current || passwordProblem(next) !== null}
            >
              Change password
            </button>
            {message && (
              <p
                role={message.ok ? 'status' : 'alert'}
                className="text-sm"
                style={{ color: message.ok ? 'var(--status-good)' : 'var(--status-critical)' }}
              >
                {message.text}
              </p>
            )}
          </div>
        </form>
      </SettingsGroup>

      <UserPasswordPanel />

      <ApiKeysPanel />

      <SettingsGroup title="Session">
        <SettingRow label="Sign out" description="Signs this browser out. Tracking keeps running.">
          <button className="btn-secondary" onClick={() => void signOut()}>
            Sign out
          </button>
        </SettingRow>
      </SettingsGroup>
    </>
  );
}
