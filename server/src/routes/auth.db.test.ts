/**
 * Integration tests against a real Postgres. Skipped unless
 * TEST_DATABASE_URL points at a disposable database (tables are truncated).
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { AppContext } from '../context.js';
import { createDb, runMigrations } from '../db/client.js';
import { silentLogger } from '../logger.js';
import { ApiKeyStore } from '../services/api-keys.js';
import { LoginThrottle } from '../services/login-throttle.js';
import { TokenCrypto } from '../crypto.js';

const url = process.env.TEST_DATABASE_URL;
const here = dirname(fileURLToPath(import.meta.url));
const PASSWORD = 'correct horse battery staple';

describe.skipIf(!url)('auth with Postgres', () => {
  let handle: ReturnType<typeof createDb>;
  let app: FastifyInstance;

  const post = (path: string, payload: object, cookie?: string) =>
    app.inject({
      method: 'POST',
      url: path,
      payload,
      cookies: cookie ? { rivianmate_session: cookie } : {},
    });
  const cookieOf = (res: { cookies: { name: string; value: string }[] }) =>
    res.cookies.find((c) => c.name === 'rivianmate_session')?.value;
  const status = async (cookie?: string) =>
    (
      await app.inject({
        url: '/api/status',
        cookies: cookie ? { rivianmate_session: cookie } : {},
      })
    ).json();

  beforeAll(async () => {
    await runMigrations(url!, join(here, '..', '..', 'drizzle'));
    handle = createDb(url!);
  });
  afterAll(async () => {
    await app?.close();
    await handle.sql.end();
  });
  beforeEach(async () => {
    await handle.sql`TRUNCATE app_settings, api_keys RESTART IDENTITY`;
    await app?.close();
    const ctx = {
      config: { MOCK_RIVIAN: false },
      log: silentLogger,
      db: handle.db,
      crypto: new TokenCrypto('a'.repeat(32)),
      loginThrottle: new LoginThrottle(Date.now, 3),
      apiKeys: new ApiKeyStore(handle.db, silentLogger),
      tokenStore: {
        summary: async () => ({ email: 'owner@example.com', authState: 'ok' }),
      },
      monitor: { isRunning: true, setLookups: () => {}, getVehicles: () => [] },
      teslamate: { configured: false, getVehicles: () => [] },
    } as unknown as AppContext;
    app = await buildApp(ctx);
  });

  it('sets the password once when two setups race', async () => {
    const results = await Promise.all([
      post('/api/setup', { password: PASSWORD }),
      post('/api/setup', { password: `${PASSWORD} two` }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const winner = results[0]!.statusCode === 200 ? PASSWORD : `${PASSWORD} two`;
    expect((await post('/api/auth/login', { password: winner })).statusCode).toBe(200);
  });

  it('describes the Rivian account only to someone signed in', async () => {
    const cookie = cookieOf(await post('/api/setup', { password: PASSWORD }));
    const anonymous = await status();
    expect(anonymous.authed).toBe(false);
    expect(anonymous.rivianEmail).toBeNull();
    expect(anonymous.rivianAuthState).toBeNull();
    const signedIn = await status(cookie);
    expect(signedIn.authed).toBe(true);
    expect(signedIn.rivianEmail).toBe('owner@example.com');
  });

  it('holds back an address after repeated wrong passwords', async () => {
    await post('/api/setup', { password: PASSWORD });
    for (let i = 0; i < 3; i++) {
      expect((await post('/api/auth/login', { password: 'wrong' })).statusCode).toBe(401);
    }
    const held = await post('/api/auth/login', { password: PASSWORD });
    expect(held.statusCode).toBe(429);
    expect(Number(held.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('signs out other browsers when the admin password changes', async () => {
    const here = cookieOf(await post('/api/setup', { password: PASSWORD }))!;
    const elsewhere = cookieOf(await post('/api/auth/login', { password: PASSWORD }))!;
    const change = (currentPassword: string, newPassword: string) =>
      post('/api/auth/change-password', { currentPassword, newPassword }, here);

    expect((await change('wrong', `${PASSWORD} two`)).statusCode).toBe(401);
    expect((await status(elsewhere)).role).toBe('admin');

    const changed = await change(PASSWORD, `${PASSWORD} two`);
    expect(changed.statusCode).toBe(200);
    expect((await status(cookieOf(changed))).role).toBe('admin');
    for (const old of [here, elsewhere]) expect((await status(old)).authed).toBe(false);
  });

  describe('user password', () => {
    const USER_PASSWORD = 'violet kettle orbit lantern';
    const send = (method: 'GET' | 'PUT' | 'DELETE', cookie?: string, payload?: object) =>
      app.inject({
        method,
        url: '/api/auth/user-password',
        payload,
        cookies: cookie ? { rivianmate_session: cookie } : {},
      });
    const setUp = async () => {
      const admin = cookieOf(await post('/api/setup', { password: PASSWORD }))!;
      expect((await send('PUT', admin, { password: USER_PASSWORD })).statusCode).toBe(200);
      const user = cookieOf(await post('/api/auth/login', { password: USER_PASSWORD }))!;
      return { admin, user };
    };

    it('signs in with the access of the password entered', async () => {
      const { admin, user } = await setUp();
      expect((await status(admin)).role).toBe('admin');
      const seen = await status(user);
      expect(seen).toMatchObject({ authed: true, role: 'user', rivianEmail: null });
      expect((await status()).role).toBeNull();
      expect((await send('GET', admin)).json()).toEqual({ isSet: true });
      expect((await send('GET', user)).statusCode).toBe(403);
      expect((await send('DELETE', user)).statusCode).toBe(403);
    });

    it('can only be changed by an admin', async () => {
      const { user } = await setUp();
      const res = await send('PUT', user, { password: `${USER_PASSWORD} two` });
      expect(res.statusCode).toBe(403);
      expect((await post('/api/auth/login', { password: USER_PASSWORD })).statusCode).toBe(200);
    });

    it('signs users out when changed or removed, but not the admin', async () => {
      const { admin, user } = await setUp();
      await send('PUT', admin, { password: `${USER_PASSWORD} two` });
      expect((await status(user)).authed).toBe(false);
      expect((await post('/api/auth/login', { password: USER_PASSWORD })).statusCode).toBe(401);
      const again = cookieOf(await post('/api/auth/login', { password: `${USER_PASSWORD} two` }));
      expect((await status(again)).role).toBe('user');
      expect((await send('DELETE', admin)).json()).toEqual({ isSet: false });
      expect((await status(again)).authed).toBe(false);
      expect((await status(admin)).role).toBe('admin');
    });

    it('keeps users signed in when the admin password changes', async () => {
      const { admin, user } = await setUp();
      const body = { currentPassword: PASSWORD, newPassword: `${PASSWORD} two` };
      expect((await post('/api/auth/change-password', body, admin)).statusCode).toBe(200);
      expect((await status(user)).role).toBe('user');
    });

    it('keeps the two passwords different and strong', async () => {
      const { admin } = await setUp();
      expect((await send('PUT', admin, { password: PASSWORD })).statusCode).toBe(400);
      expect((await send('PUT', admin, { password: 'short' })).statusCode).toBe(400);
      const change = await post(
        '/api/auth/change-password',
        { currentPassword: PASSWORD, newPassword: USER_PASSWORD },
        admin,
      );
      expect(change.statusCode).toBe(400);
      expect(change.json().error).toContain('different from the user password');
    });

    it('does not clear failed guesses at the admin password', async () => {
      await setUp();
      for (let i = 0; i < 3; i++) {
        await post('/api/auth/login', { password: 'wrong' });
        if (i < 2) {
          const ok = await post('/api/auth/login', { password: USER_PASSWORD });
          expect(ok.statusCode).toBe(200);
        }
      }
      expect((await post('/api/auth/login', { password: 'wrong' })).statusCode).toBe(429);
    });
  });

  it('creates, authenticates, restricts, and revokes API keys', async () => {
    const cookie = cookieOf(await post('/api/setup', { password: PASSWORD }));
    const createRes = await post('/api/api-keys', { name: 'Homepage' }, cookie);
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.key).toMatch(/^rmk_/);
    expect(created.prefix).toBe(created.key.slice(0, 12));

    // Write scope is rejected.
    const writeKeyRes = await post('/api/api-keys', { name: 'Write key', scope: 'write' }, cookie);
    expect(writeKeyRes.statusCode).toBe(400);

    // Listing never includes the secret key again.
    const listed = (
      await app.inject({ url: '/api/api-keys', cookies: { rivianmate_session: cookie } })
    ).json();
    expect(listed).toHaveLength(1);
    expect(listed[0].key).toBeUndefined();

    // Bearer key authenticates allowlisted endpoints, does not leak session status, and blocks internal routes.
    const vehiclesRes = await app.inject({
      url: '/api/vehicles',
      headers: { authorization: `Bearer ${created.key}` },
    });
    expect(vehiclesRes.statusCode).toBe(200);
    // Other suites share the database and may leave vehicles behind.
    expect(Array.isArray(vehiclesRes.json())).toBe(true);

    const statusRes = await app.inject({
      url: '/api/status',
      headers: { authorization: `Bearer ${created.key}` },
    });
    expect(statusRes.json().authed).toBe(false);
    expect(statusRes.json().rivianEmail).toBeNull();

    const writeBlocked = await app.inject({
      method: 'PUT',
      url: '/api/settings/units',
      headers: { authorization: `Bearer ${created.key}` },
      payload: { distance: 'km', temperature: 'C' },
    });
    expect(writeBlocked.statusCode).toBe(403);

    const keysBlocked = await app.inject({
      url: '/api/api-keys',
      headers: { authorization: `Bearer ${created.key}` },
    });
    expect(keysBlocked.statusCode).toBe(403);

    // Revoking immediately invalidates the key.
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/api-keys/${created.id}`,
      cookies: { rivianmate_session: cookie },
    });
    expect(del.statusCode).toBe(204);

    const afterRevoke = await app.inject({
      url: '/api/vehicles',
      headers: { authorization: `Bearer ${created.key}` },
    });
    expect(afterRevoke.statusCode).toBe(401);
  });

  it('rejects API keys with a past expiration date', async () => {
    const cookie = cookieOf(await post('/api/setup', { password: PASSWORD }));
    const res = await post(
      '/api/api-keys',
      { name: 'Expired', expiresAt: new Date(Date.now() - 60_000).toISOString() },
      cookie,
    );
    expect(res.statusCode).toBe(400);
  });
});
