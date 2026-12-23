/**
 * Chrome suggests a strong password for one form per page load: once one is
 * accepted, no other password field is offered any, even after it's saved. So
 * the page reloads after a password is saved, and says so once it's back.
 */
const key = (form: string) => `rivianmate.saved.${form}`;

export function reloadWithNotice(form: string, text: string): void {
  try {
    sessionStorage.setItem(key(form), text);
  } catch {
    // Without storage the page still reloads, only without saying so.
  }
  window.location.reload();
}

export function readNotice(form: string): { ok: boolean; text: string } | null {
  try {
    const text = sessionStorage.getItem(key(form));
    return text ? { ok: true, text } : null;
  } catch {
    return null;
  }
}

export function clearNotice(form: string): void {
  try {
    sessionStorage.removeItem(key(form));
  } catch {
    // Nothing was stored.
  }
}
