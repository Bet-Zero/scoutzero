import assert from 'node:assert/strict';
import test from 'node:test';
import { createArchitectWorldHandler } from '../../server/architectWorld.ts';

// The production configuration the handler requires before it reads a token.
const env = {
  SCOUTZERO_WORLD_HTTP_ENABLED: 'true',
  GCLOUD_PROJECT: 'scoutzero-bf1ae',
  VERCEL: '1',
  VERCEL_ENV: 'production',
  SCOUTZERO_WORLD_ORIGIN: 'https://scoutzero.vercel.app',
  SCOUTZERO_SIMULATION_LIVE: 'true',
  SCOUTZERO_SIMULATION_PACKAGE_SOURCE: 'firestore',
  SCOUTZERO_SIMULATION_FINANCIAL_SHA256: 'a'.repeat(64),
  SCOUTZERO_SIMULATION_DRAFT_SHA256: 'b'.repeat(64),
} as NodeJS.ProcessEnv;

const token = (signInProvider: string, identities: Record<string, unknown>) => ({
  uid: 'user123',
  aud: 'scoutzero-bf1ae',
  iss: 'https://securetoken.google.com/scoutzero-bf1ae',
  firebase: { sign_in_provider: signInProvider, identities },
});

async function send(decoded: ReturnType<typeof token>) {
  const handler = createArchitectWorldHandler(
    {
      db: {} as never,
      verifyToken: async () => decoded as never,
    },
    env
  );
  const res = {
    statusCode: 0,
    body: '',
    setHeader() {},
    end(body: string) {
      this.body = body;
    },
  };
  await handler(
    {
      method: 'POST',
      headers: {
        host: 'scoutzero.vercel.app',
        origin: 'https://scoutzero.vercel.app',
        'content-type': 'application/json',
        authorization: 'Bearer test-token',
      },
      // Not a valid request, so an eligible account stops at input checks.
      body: '{}',
    } as never,
    res as never
  );
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

test('a guest with no linked sign-in is refused', async () => {
  const result = await send(token('anonymous', {}));
  assert.deepEqual(result, { status: 403, body: { error: 'account-not-eligible' } });
});

test('a guest with only an email identity is refused', async () => {
  const result = await send(token('anonymous', { email: ['a@example.com'] }));
  assert.deepEqual(result, { status: 403, body: { error: 'account-not-eligible' } });
});

test('a guest that linked Google passes the account check', async () => {
  const result = await send(
    token('anonymous', { 'google.com': ['1234'], email: ['a@example.com'] })
  );
  assert.deepEqual(result, { status: 400, body: { error: 'invalid-request' } });
});

test('a Google sign-in passes the account check', async () => {
  const result = await send(token('google.com', { 'google.com': ['1234'] }));
  assert.deepEqual(result, { status: 400, body: { error: 'invalid-request' } });
});

test('a failing log call does not change the reply', async () => {
  const warn = console.warn;
  console.warn = () => {
    throw new Error('log sink unavailable');
  };
  try {
    const result = await send(token('anonymous', {}));
    assert.deepEqual(result, { status: 403, body: { error: 'account-not-eligible' } });
  } finally {
    console.warn = warn;
  }
});
