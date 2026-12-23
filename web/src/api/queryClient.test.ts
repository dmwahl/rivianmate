import { describe, expect, it } from 'vitest';
import { ApiError } from './client';
import { createQueryClient } from './queryClient';

async function statusStaleAfter(err: Error): Promise<boolean> {
  const client = createQueryClient();
  client.setQueryData(['status'], { authed: true });
  await client
    .fetchQuery({ queryKey: ['drives'], queryFn: () => Promise.reject(err), retry: false })
    .catch(() => {});
  return client.getQueryState(['status'])!.isInvalidated;
}

describe('createQueryClient', () => {
  it('asks for the status again once the session has ended', async () => {
    expect(await statusStaleAfter(new ApiError('Not authenticated', 401))).toBe(true);
    expect(await statusStaleAfter(new ApiError('Not found', 404))).toBe(false);
  });
});
