import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { FastifyInstance, RouteOptions } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from './app.js';
import type { AppContext } from './context.js';
import { TokenCrypto } from './crypto.js';
import { silentLogger } from './logger.js';
import { KEEPALIVE_MS } from './routes/stream.js';

/** Everything the user password opens. Adding a route here is a decision: it needs no admin. */
const USER_ROUTES = [
  'DELETE /api/vehicles/:id/trips/:tripId',
  'DELETE /api/vehicles/:id/trips/:tripId/activities/:kind/:activityId',
  'GET /api/auth/session',
  'GET /api/charging-sessions/:sessionId/curve',
  'GET /api/drives/:driveId',
  'GET /api/orders',
  'GET /api/orders/:orderId/render/:view',
  'GET /api/settings/lookups',
  'GET /api/settings/units',
  'GET /api/vehicles',
  'GET /api/vehicles/:id/battery-window',
  'GET /api/vehicles/:id/charge-spans',
  'GET /api/vehicles/:id/charging-coverage',
  'GET /api/vehicles/:id/charging-sessions',
  'GET /api/vehicles/:id/charging-sessions/:sessionId/curve',
  'GET /api/vehicles/:id/drive-coverage',
  'GET /api/vehicles/:id/drivers',
  'GET /api/vehicles/:id/drives',
  'GET /api/vehicles/:id/drives/:driveId',
  'GET /api/vehicles/:id/health/battery',
  'GET /api/vehicles/:id/health/phantom-drain',
  'GET /api/vehicles/:id/health/tire-rotation',
  'GET /api/vehicles/:id/health/tires',
  'GET /api/vehicles/:id/history',
  'GET /api/vehicles/:id/insights',
  'GET /api/vehicles/:id/live',
  'GET /api/vehicles/:id/locations',
  'GET /api/vehicles/:id/ota',
  'GET /api/vehicles/:id/ota/notes/:version',
  'GET /api/vehicles/:id/parked-days',
  'GET /api/vehicles/:id/plugged-in',
  'GET /api/vehicles/:id/render/:view',
  'GET /api/vehicles/:id/schedules',
  'GET /api/vehicles/:id/state',
  'GET /api/vehicles/:id/state-spans',
  'GET /api/vehicles/:id/summary',
  'GET /api/vehicles/:id/trip-assignments',
  'GET /api/vehicles/:id/trip-candidates',
  'GET /api/vehicles/:id/trips',
  'GET /api/vehicles/:id/trips/:tripId',
  'GET /api/vehicles/:id/trips/:tripId/route',
  'GET /api/wallboxes',
  'PATCH /api/charging-sessions/:sessionId',
  'PATCH /api/vehicles/:id/trips/:tripId',
  'POST /api/auth/logout',
  'POST /api/vehicles/:id/trips',
  'POST /api/vehicles/:id/trips/:tripId/activities',
  'PUT /api/drives/:driveId/driver',
];
const PUBLIC_ROUTES = ['GET /api/status', 'POST /api/auth/login', 'POST /api/setup'];

describe('user password access', () => {
  const crypto = new TokenCrypto('a'.repeat(32));
  const routes: RouteOptions[] = [];
  let hash: string | null = 'salt.hash';
  let app: FastifyInstance;

  // Routes are added while the app is built, so listen from the moment it's created.
  const onCreated = (message: unknown) => {
    (message as { fastify: FastifyInstance }).fastify.addHook('onRoute', (r) => {
      routes.push(r);
    });
  };
  const inject = (method: string, url: string, session: string) =>
    app.inject({
      method: method as 'GET',
      url,
      cookies: { rivianmate_session: session },
    });
  const namesOf = (r: RouteOptions) =>
    [r.method]
      .flat()
      .filter((m) => m !== 'HEAD' && m !== 'OPTIONS')
      .map((m) => `${m} ${r.url}`);

  beforeAll(async () => {
    const rows = async () => (hash ? [{ value: hash }] : []);
    subscribe('fastify.initialization', onCreated);
    app = await buildApp({
      config: {},
      log: silentLogger,
      db: { select: () => ({ from: () => ({ where: rows }) }) },
      crypto,
      monitor: { getVehicles: () => [], getState: () => undefined },
      teslamate: { getVehicles: () => [] },
      logs: { recent: () => [], onEntry: () => () => {} },
      bus: {
        latestChargingSession: () => null,
        onState: () => () => {},
        onChargingSession: () => () => {},
      },
    } as unknown as AppContext);
    unsubscribe('fastify.initialization', onCreated);
  });
  afterAll(() => app.close());

  it('opens only the listed routes', () => {
    const open = routes.filter((r) => r.config?.userAccess).flatMap(namesOf);
    expect([...new Set(open)].sort()).toEqual(USER_ROUTES);
  });

  it('refuses every other route', async () => {
    const session = crypto.createSession('user', 60_000, hash!);
    const closed = routes
      .flatMap(namesOf)
      .filter((name) => name.includes(' /api/') && !USER_ROUTES.includes(name))
      .filter((name) => !PUBLIC_ROUTES.includes(name));
    expect(closed).toContain('PUT /api/auth/user-password');
    expect(closed).toContain('POST /api/api-keys');
    for (const name of closed) {
      const [method, url] = name.split(' ') as [string, string];
      const res = await inject(method, url.replace(/:\w+/g, '1'), session);
      expect(res.statusCode, name).toBe(403);
      expect(res.json().error).toBe('This needs the admin password');
    }
  });

  it.each(['admin', 'user'] as const)(
    'signs an %s out once the password changes or goes, open streams too',
    async (role) => {
      hash = 'salt.hash';
      const session = crypto.createSession(role, 60_000, hash);
      expect((await inject('GET', '/api/auth/session', session)).statusCode).toBe(200);

      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      try {
        const paths = ['/api/vehicles/v1/live', ...(role === 'admin' ? ['/api/logs/stream'] : [])];
        let ended = 0;
        // Answered only once the stream has ended.
        const streams = paths.map((path) => inject('GET', path, session).finally(() => ended++));
        await vi.waitFor(() => expect(vi.getTimerCount()).toBe(paths.length));
        vi.advanceTimersByTime(KEEPALIVE_MS);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(ended).toBe(0);

        hash = 'salt.other';
        vi.advanceTimersByTime(KEEPALIVE_MS);
        await Promise.all(streams);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
      for (const next of ['salt.other', null]) {
        hash = next;
        expect((await inject('GET', '/api/auth/session', session)).statusCode).toBe(401);
      }
    },
  );
});
