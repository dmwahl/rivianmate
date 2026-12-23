import { describe, expect, it } from 'vitest';
import {
  API_KEY_PREFIX,
  TokenCrypto,
  claimedRole,
  generateApiKey,
  hashApiKey,
  hashPassword,
  verifyPassword,
} from './crypto.js';

const SECRET = 'a'.repeat(32);

describe('TokenCrypto', () => {
  const crypto = new TokenCrypto(SECRET);

  it('round-trips encryption', () => {
    const token = 'some-rivian-access-token';
    expect(crypto.decrypt(crypto.encrypt(token))).toBe(token);
  });

  it('produces different ciphertext per call (random IV)', () => {
    expect(crypto.encrypt('x')).not.toBe(crypto.encrypt('x'));
  });

  it('fails to decrypt with a different secret', () => {
    const other = new TokenCrypto('b'.repeat(32));
    expect(() => other.decrypt(crypto.encrypt('x'))).toThrow();
  });

  it('verifies valid sessions and rejects expired/tampered ones', () => {
    const session = crypto.createSession('admin', 60_000, 'hash');
    expect(claimedRole(session)).toBe('admin');
    expect(crypto.verifySession(session, 'hash')).toBe(true);
    expect(crypto.verifySession('garbage', 'hash')).toBe(false);
    expect(crypto.verifySession(session + 'x', 'hash')).toBe(false);
    expect(crypto.verifySession(crypto.createSession('admin', -1, 'hash'), 'hash')).toBe(false);

    const sig = session.split('.')[2];
    expect(crypto.verifySession(`admin.${Date.now() + 9e9}.${sig}`, 'hash')).toBe(false);
  });

  it('ends a session when the password behind it changes', () => {
    const session = crypto.createSession('admin', 60_000, 'hash');
    expect(crypto.verifySession(session, 'new hash')).toBe(false);
  });

  it('never lets a session claim another role', () => {
    const user = crypto.createSession('user', 60_000, 'hash');
    expect(crypto.verifySession(user, 'hash')).toBe(true);
    expect(crypto.verifySession(user.replace('user', 'admin'), 'hash')).toBe(false);
    // The format before roles, which didn't say which password it came from.
    expect(claimedRole(`${Date.now() + 60_000}.signature`)).toBeNull();
  });
});

describe('password hashing', () => {
  it('verifies correct password and rejects wrong one', async () => {
    const stored = await hashPassword('hunter22');
    expect(await verifyPassword('hunter22', stored)).toBe(true);
    expect(await verifyPassword('hunter23', stored)).toBe(false);
    expect(await verifyPassword('hunter22', 'malformed')).toBe(false);
  });
});

describe('API keys', () => {
  it('generates prefixed random keys with matching SHA-256 hashes', () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a.key.startsWith(API_KEY_PREFIX)).toBe(true);
    expect(a.prefix).toBe(a.key.slice(0, 12));
    expect(a.hash).toBe(hashApiKey(a.key));
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.key).not.toBe(b.key);
    expect(a.hash).not.toBe(b.hash);
  });
});
