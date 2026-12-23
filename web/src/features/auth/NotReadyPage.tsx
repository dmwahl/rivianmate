import { AuthCard } from '../../components/AuthCard';
import { signOut } from '../../lib/signOut';

/** In place of connecting Rivian or finishing setup, which take the admin password. */
export function NotReadyPage(props: { onRetry: () => void }) {
  return (
    <AuthCard
      title="Not connected right now"
      submitLabel="Check again"
      onSubmit={props.onRetry}
      footer={
        <button
          type="button"
          className="block w-full text-center text-sm text-(--text-muted) hover:text-(--text-primary)"
          onClick={() => void signOut()}
        >
          Sign out
        </button>
      }
    >
      <p className="text-sm leading-relaxed text-(--text-secondary)">
        RivianMate has no vehicle account connected. Ask whoever runs it to sign in with the admin
        password and connect one.
      </p>
    </AuthCard>
  );
}
