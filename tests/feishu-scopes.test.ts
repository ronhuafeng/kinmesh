/**
 * Proves the Feishu client reads, as the app, which user scopes the app's
 * console enabled, as lark-cli reads them: only the scopes that serve a
 * user's token when Feishu names token types, every scope when it names
 * none; and a failure named by its stage and status when Feishu does not
 * let the app read them. Also proves what an authorization then asks for:
 * those scopes and a refresh token, at most 200 in a round, the refresh
 * token in each; more scopes take more rounds, which never ask for a
 * scope twice, in the same order whatever order the console gave.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  agentRound,
  FeishuFailure,
  feishuClient,
  REFRESH_SCOPE,
} from '../src/server/feishu.js';
import {
  STAND_IN_UNREADABLE_APP,
  STAND_IN_UNTYPED_APP,
  STAND_IN_USER_SCOPES,
  startFeishuStandIn,
} from './feishu.js';

const clientOf = (url: string, appId = 'cli_test') =>
  feishuClient({
    appId,
    appSecret: 'test-secret',
    emailDomain: 'example.com',
    standIn: url,
  });

await test('the user scopes are those the console enabled for a user’s token', async () => {
  const stand = await startFeishuStandIn();
  try {
    assert.deepEqual(await clientOf(stand.url).userScopes(), [
      ...STAND_IN_USER_SCOPES,
    ]);
    // Without token types, as Feishu answered before it had them: all.
    assert.deepEqual(
      await clientOf(stand.url, STAND_IN_UNTYPED_APP).userScopes(),
      [
        'contact:user.base:readonly',
        'im:message',
        'im:message:send_as_bot',
        'docx:document',
        'tenant:tenant:readonly',
      ],
    );
    await assert.rejects(
      clientOf(stand.url, STAND_IN_UNREADABLE_APP).userScopes(),
      (error: unknown) =>
        error instanceof FeishuFailure && error.message === 'feishu_scopes_400',
    );
  } finally {
    await stand.close();
  }
});

await test('an authorization asks for the user scopes and a refresh token, at most 200 in a round', () => {
  // A few: one round, each scope once, the refresh token once.
  assert.deepEqual(agentRound(['b:y', 'a:x', 'a:x', REFRESH_SCOPE]), {
    scope: `a:x b:y ${REFRESH_SCOPE}`,
    rest: [],
  });
  assert.deepEqual(agentRound([]), { scope: REFRESH_SCOPE, rest: [] });
  // 199 and the refresh token fill one round exactly.
  const full = Array.from({ length: 199 }, (_, i) => `f:${String(1000 + i)}`);
  const one = agentRound([...full, REFRESH_SCOPE]);
  assert.deepEqual(one.scope.split(' '), [...full, REFRESH_SCOPE]);
  assert.deepEqual(one.rest, []);

  // 300: 199 and the refresh token, then the other 101 and it again.
  const many = Array.from({ length: 300 }, (_, i) => `s:${String(1000 + i)}`);
  const first = agentRound([...many].reverse().concat(many, REFRESH_SCOPE));
  const asked = first.scope.split(' ');
  assert.equal(asked.length, 200);
  assert.equal(asked.at(-1), REFRESH_SCOPE);
  assert.deepEqual(asked.slice(0, -1), many.slice(0, 199));
  assert.deepEqual(first.rest, many.slice(199));
  const second = agentRound(first.rest);
  assert.deepEqual(second.scope.split(' '), [
    ...many.slice(199),
    REFRESH_SCOPE,
  ]);
  assert.deepEqual(second.rest, []);
  // Whatever order the console gave, the rounds are the same.
  assert.deepEqual(agentRound(many), first);
});
