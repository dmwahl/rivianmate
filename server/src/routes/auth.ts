import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Role, StatusResponse, UserPasswordDto } from '../api-types.js';
import type { AppContext } from '../context.js';
import { API_KEY_PREFIX, hashPassword, claimedRole, verifyPassword } from '../crypto.js';
import { appSettings } from '../db/schema.js';
import { passwordProblem } from '../password-policy.js';
import { holdLookupsForChoice, lookupChoicePending } from './settings.js';

export const SESSION_COOKIE = 'rivianmate_session';
const SESSION_TTL_MS = 30 * 24 * 3600_000;

/** The admin password. */
const PASSWORD_KEY = 'app_password_hash';
/** The optional second password, which opens everything but Settings. */
const USER_PASSWORD_KEY = 'user_password_hash';

export type AuthPrincipal =
  { method: 'session'; role: Role } | { method: 'api_key'; keyId: number };

async function readHash(ctx: AppContext, key: string): Promise<string | null> {
  const rows = await ctx.db.select().from(appSettings).where(eq(appSettings.key, key));
  return rows[0]?.value ?? null;
}

export async function getPasswordHash(ctx: AppContext): Promise<string | null> {
  return readHash(ctx, PASSWORD_KEY);
}

async function saveHash(ctx: AppContext, key: string, hash: string): Promise<void> {
  await ctx.db
    .insert(appSettings)
    .values({ key, value: hash })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: hash } });
}

// Login accepts any length so passwords set under an older policy still work;
// new passwords are checked against the policy in the handlers.
const MAX_INPUT_LENGTH = 1024;
const credentialsSchema = z.object({ password: z.string().min(1).max(MAX_INPUT_LENGTH) });
const changeSchema = z.object({
  currentPassword: z.string().max(MAX_INPUT_LENGTH),
  newPassword: z.string().max(MAX_INPUT_LENGTH),
});
const userPasswordSchema = z.object({ password: z.string().max(MAX_INPUT_LENGTH) });

/**
 * Authenticates a request via `Authorization: Bearer rmk_…` or the session cookie.
 * Only a RivianMate key counts as a key attempt, and a bad one fails without
 * falling back to the cookie. Any other Authorization header, such as the
 * Basic credentials a browser resends to a proxy using basic auth, is left
 * alone so the session cookie still signs the browser in.
 */
export async function authenticate(
  ctx: AppContext,
  request: FastifyRequest,
): Promise<AuthPrincipal | null> {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization?.trim() ?? '');
  if (match?.[1]?.startsWith(API_KEY_PREFIX)) {
    const key = await ctx.apiKeys.verify(match[1]);
    return key ? { method: 'api_key', keyId: key.id } : null;
  }
  const role = await sessionRole(ctx, request);
  return role ? { method: 'session', role } : null;
}

/** What the request's session cookie allows; null without a live session. */
export async function sessionRole(ctx: AppContext, request: FastifyRequest): Promise<Role | null> {
  const cookie = request.cookies[SESSION_COOKIE];
  if (!cookie) return null;
  const role = claimedRole(cookie);
  if (!role) return null;
  const hash = await readHash(ctx, role === 'admin' ? PASSWORD_KEY : USER_PASSWORD_KEY);
  return hash && ctx.crypto.verifySession(cookie, hash) ? role : null;
}

/** Whether `password` is the one stored under `key`; the hash it matched, or null. */
async function matchHash(ctx: AppContext, key: string, password: string): Promise<string | null> {
  const hash = await readHash(ctx, key);
  return hash && (await verifyPassword(password, hash)) ? hash : null;
}

/** Who a password signs in, with the hash it matched. */
interface PasswordMatch {
  role: Role;
  hash: string;
}

/**
 * Checks a password against the admin one, and the user one where that's
 * accepted too, counting failures toward the client's limit; replies 429 or
 * 401 and returns null when it can't go on.
 */
async function checkPassword(
  ctx: AppContext,
  request: FastifyRequest,
  reply: FastifyReply,
  password: string,
  accept: 'admin' | 'any',
): Promise<PasswordMatch | null> {
  const wait = ctx.loginThrottle.retryAfter(request.ip);
  if (wait > 0) {
    await reply
      .code(429)
      .header('Retry-After', String(wait))
      .send({ error: 'Too many attempts; try again later' });
    return null;
  }
  const adminHash = await matchHash(ctx, PASSWORD_KEY, password);
  if (adminHash) {
    ctx.loginThrottle.succeed(request.ip);
    return { role: 'admin', hash: adminHash };
  }
  const userHash = accept === 'any' ? await matchHash(ctx, USER_PASSWORD_KEY, password) : null;
  // Failures stay counted, or whoever has the user password could clear them
  // between guesses at the admin one.
  if (userHash) return { role: 'user', hash: userHash };
  ctx.loginThrottle.fail(request.ip);
  await reply.code(401).send({ error: 'Invalid password' });
  return null;
}

/**
 * First boot with APP_PASSWORD: sets the password, then has setup carry on
 * as /api/setup does, asking about the outside lookups after Rivian and
 * holding them off until then. Does nothing once a password is set.
 */
export async function seedAppPassword(ctx: AppContext, password: string): Promise<void> {
  if ((await getPasswordHash(ctx)) !== null) return;
  const problem = passwordProblem(password);
  if (problem) throw new Error(`APP_PASSWORD is too weak: ${problem}`);
  const created = await ctx.db
    .insert(appSettings)
    .values({ key: PASSWORD_KEY, value: await hashPassword(password) })
    .onConflictDoNothing()
    .returning();
  if (created.length) await holdLookupsForChoice(ctx, 'app_password');
}

export async function authRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/api/status', async (request): Promise<StatusResponse> => {
    const role = await sessionRole(ctx, request);
    // The account is only described to an admin.
    const account = role === 'admin' ? await ctx.tokenStore.summary() : null;
    // Read before sign-in too, so signing in can show as the first step of setup.
    const pending = await lookupChoicePending(ctx);
    return {
      needsSetup: (await getPasswordHash(ctx)) === null,
      authed: role !== null,
      role,
      rivianConnected: ctx.monitor.isRunning,
      rivianAuthState: account?.authState ?? null,
      rivianEmail: account?.email ?? null,
      mockMode: ctx.config.MOCK_RIVIAN,
      teslamateConfigured: ctx.teslamate.configured,
      needsLookupChoice: pending !== null,
      signInStartsSetup: pending === 'app_password',
    };
  });

  app.post('/api/setup', async (request, reply) => {
    if ((await getPasswordHash(ctx)) !== null) {
      return reply.code(409).send({ error: 'Already set up' });
    }
    const body = credentialsSchema.parse(request.body);
    const problem = passwordProblem(body.password);
    if (problem) return reply.code(400).send({ error: problem });
    const hash = await hashPassword(body.password);
    // Only the first of two setups racing each other sets the password.
    const created = await ctx.db
      .insert(appSettings)
      .values({ key: PASSWORD_KEY, value: hash })
      .onConflictDoNothing()
      .returning();
    if (!created.length) return reply.code(409).send({ error: 'Already set up' });
    await holdLookupsForChoice(ctx, 'setup');
    issueSession(ctx, reply, { role: 'admin', hash });
    return { ok: true };
  });

  app.post('/api/auth/login', async (request, reply) => {
    const body = credentialsSchema.parse(request.body);
    const match = await checkPassword(ctx, request, reply, body.password, 'any');
    if (!match) return reply;
    issueSession(ctx, reply, match);
    return { ok: true };
  });

  app.post('/api/auth/logout', { config: { userAccess: true } }, async (_request, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.post('/api/auth/change-password', async (request, reply) => {
    const body = changeSchema.parse(request.body);
    if (!(await checkPassword(ctx, request, reply, body.currentPassword, 'admin'))) return reply;
    const problem = passwordProblem(body.newPassword);
    if (problem) return reply.code(400).send({ error: problem });
    if (body.newPassword === body.currentPassword) {
      return reply.code(400).send({ error: 'Choose a password different from the current one' });
    }
    if (await matchHash(ctx, USER_PASSWORD_KEY, body.newPassword)) {
      return reply.code(400).send({ error: 'Choose a password different from the user password' });
    }
    const hash = await hashPassword(body.newPassword);
    await saveHash(ctx, PASSWORD_KEY, hash);
    // This ended every admin session; the browser that made the change stays in.
    issueSession(ctx, reply, { role: 'admin', hash });
    return { ok: true };
  });

  app.get('/api/auth/user-password', async (): Promise<UserPasswordDto> => {
    return { isSet: (await readHash(ctx, USER_PASSWORD_KEY)) !== null };
  });

  app.put('/api/auth/user-password', async (request, reply): Promise<UserPasswordDto | void> => {
    const { password } = userPasswordSchema.parse(request.body);
    const problem = passwordProblem(password);
    if (problem) return reply.code(400).send({ error: problem });
    // The password decides the access, so one can't stand for both.
    if (await matchHash(ctx, PASSWORD_KEY, password)) {
      return reply.code(400).send({ error: 'Choose a password different from the admin password' });
    }
    await saveHash(ctx, USER_PASSWORD_KEY, await hashPassword(password));
    return { isSet: true };
  });

  app.delete('/api/auth/user-password', async (): Promise<UserPasswordDto> => {
    await ctx.db.delete(appSettings).where(eq(appSettings.key, USER_PASSWORD_KEY));
    return { isSet: false };
  });

  app.get('/api/auth/session', { config: { userAccess: true } }, async (request) => {
    return { authed: request.role !== null };
  });
}

function issueSession(ctx: AppContext, reply: FastifyReply, { role, hash }: PasswordMatch): void {
  reply.setCookie(SESSION_COOKIE, ctx.crypto.createSession(role, SESSION_TTL_MS, hash), {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    maxAge: SESSION_TTL_MS / 1000,
  });
}
