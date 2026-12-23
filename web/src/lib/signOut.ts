import { api } from '../api/client';

/** Signs this browser out and starts over at the sign-in page. */
export async function signOut(): Promise<void> {
  await api.logout();
  window.location.reload();
}
