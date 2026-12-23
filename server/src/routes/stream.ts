import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../context.js';
import { sessionRole } from './auth.js';

export const KEEPALIVE_MS = 25_000;

/**
 * Keeps a live stream open until the browser leaves or its session ends. The
 * stream outlives the check made when it opened, so each keepalive checks
 * again: a password may have changed since. `onEnd` runs before it closes.
 */
export function keepStream(
  ctx: AppContext,
  request: FastifyRequest,
  reply: FastifyReply,
  onEnd: () => void,
): void {
  const stop = () => {
    clearInterval(keepalive);
    onEnd();
  };
  const keepalive = setInterval(() => {
    reply.raw.write(':ka\n\n');
    sessionRole(ctx, request).then(
      (role) => {
        if (role) return;
        stop();
        reply.raw.end();
      },
      // The database is away for a moment; the next keepalive asks again.
      () => {},
    );
  }, KEEPALIVE_MS);
  request.raw.on('close', stop);
}
