import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearNotice, readNotice, reloadWithNotice } from './reloadNotice';

afterEach(() => vi.unstubAllGlobals());

describe('reloadWithNotice', () => {
  it('keeps the notice for its own form across the reload', () => {
    const held = new Map<string, string>();
    const reload = vi.fn();
    vi.stubGlobal('window', { location: { reload } });
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => held.get(k) ?? null,
      setItem: (k: string, v: string) => held.set(k, v),
      removeItem: (k: string) => held.delete(k),
    });
    reloadWithNotice('user', 'User password set');
    expect(reload).toHaveBeenCalledOnce();
    expect(readNotice('admin')).toBeNull();
    expect(readNotice('user')).toEqual({ ok: true, text: 'User password set' });
    clearNotice('user');
    expect(readNotice('user')).toBeNull();
  });

  it('reloads all the same when the browser refuses storage', () => {
    const reload = vi.fn();
    vi.stubGlobal('window', { location: { reload } });
    vi.stubGlobal('sessionStorage', undefined);
    reloadWithNotice('user', 'User password set');
    expect(reload).toHaveBeenCalledOnce();
    expect(readNotice('user')).toBeNull();
  });
});
