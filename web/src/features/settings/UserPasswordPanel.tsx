import { useEffect, useState } from 'react';
import { passwordProblem } from '@server/password-policy';
import { ApiError } from '../../api/client';
import { useSaveUserPassword, useUserPassword } from '../../api/hooks';
import { TextField } from '../../components/AuthCard';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { PasswordHint } from '../../components/PasswordHint';
import { clearNotice, readNotice, reloadWithNotice } from './reloadNotice';
import { SettingsGroup } from './SettingsControls';

/** The optional second password, for sharing the app without its settings. */
export function UserPasswordPanel() {
  const { data } = useUserPassword();
  const save = useSaveUserPassword();
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState(() => readNotice('user'));
  useEffect(() => clearNotice('user'), []);
  const [removing, setRemoving] = useState(false);
  const isSet = data?.isSet ?? false;

  const submit = (value: string | null, done: string) => {
    setMessage(null);
    save.mutate(value, {
      onSuccess: () => reloadWithNotice('user', done),
      onError: (err) =>
        setMessage({ ok: false, text: err instanceof ApiError ? err.message : 'Failed to update' }),
      onSettled: () => setRemoving(false),
    });
  };

  return (
    <>
      <SettingsGroup title="User password">
        <form
          className="max-w-md space-y-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit(password, isSet ? 'User password updated' : 'User password set');
          }}
        >
          <p className="text-sm text-(--text-secondary)">
            {isSet
              ? 'On. Anyone who signs in with it can use everything except Settings. Changing or removing it signs them out.'
              : 'Optional. Share a second password that can use everything except Settings.'}
          </p>
          {/* Password managers file this under its own name, or saving it could
              replace the admin password, which has none. */}
          <input type="text" autoComplete="username" value="user" readOnly hidden />
          <TextField
            label={isSet ? 'New user password' : 'User password'}
            type="password"
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            hint={<PasswordHint password={password} />}
          />
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="submit"
              className="btn-primary"
              disabled={!data || save.isPending || passwordProblem(password) !== null}
            >
              {isSet ? 'Change password' : 'Set password'}
            </button>
            {isSet && (
              <button
                type="button"
                className="btn-danger"
                disabled={save.isPending}
                onClick={() => setRemoving(true)}
              >
                Remove
              </button>
            )}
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

      <ConfirmDialog
        open={removing}
        title="Remove the user password?"
        confirmLabel="Remove"
        busy={save.isPending}
        onCancel={() => setRemoving(false)}
        onConfirm={() => submit(null, 'User password removed')}
      >
        Anyone signed in with it will be signed out. The admin password keeps working.
      </ConfirmDialog>
    </>
  );
}
