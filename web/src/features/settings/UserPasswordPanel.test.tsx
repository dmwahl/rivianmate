import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { UserPasswordPanel } from './UserPasswordPanel';

const render = (isSet: boolean) => {
  const client = new QueryClient();
  client.setQueryData(['userPassword'], { isSet });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <UserPasswordPanel />
    </QueryClientProvider>,
  );
};

describe('UserPasswordPanel', () => {
  it('offers to set one, with nothing to remove yet', () => {
    const html = render(false);
    expect(html).toContain('Set password');
    // Only the closed dialog's own button.
    expect(html.match(/>Remove</g)).toHaveLength(1);
    expect(html).not.toContain('Change password');
    expect(html).toMatch(/<input[^>]*autoComplete="username"[^>]*value="user"/i);
  });

  it('changes or removes the one that is set', () => {
    const html = render(true);
    expect(html).toContain('Change password');
    expect(html).toContain('New user password');
    expect(html.match(/>Remove</g)).toHaveLength(2);
    expect(html).not.toContain('Set password');
  });
});
