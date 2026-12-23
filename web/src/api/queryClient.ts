import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { ApiError } from './client';

export function createQueryClient(): QueryClient {
  // A session can end under an open page, as when the user password changes.
  // Asking for the status again brings up the sign-in page.
  const onError = (err: Error) => {
    if (err instanceof ApiError && err.status === 401) {
      void client.invalidateQueries({ queryKey: ['status'] });
    }
  };
  const client = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } },
  });
  return client;
}
