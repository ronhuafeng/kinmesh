/**
 * Proves the Feishu client reads, as the app, which user scopes the app's
 * console enabled, as lark-cli reads them: only the scopes that serve a
 * user's token when Feishu names token types, every scope when it names
 * none; and a failure named by its stage and status when Feishu does not
 * let the app read them. Also proves what an authorization then asks for:
 * those scopes and a refresh token, at most 200, the refresh token always
 * among them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  agentScope,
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

await test('an authorization asks for the user scopes and a refresh token, at most 200', () => {
  assert.equal(
    agentScope(['a:x', 'b:y', 'a:x', REFRESH_SCOPE]),
    `a:x b:y ${REFRESH_SCOPE}`,
  );
  assert.equal(agentScope([]), REFRESH_SCOPE);
  const many = Array.from({ length: 300 }, (_, i) => `s:${String(i)}`);
  const asked = agentScope(many).split(' ');
  assert.equal(asked.length, 200);
  assert.equal(asked.at(-1), REFRESH_SCOPE);
  assert.deepEqual(asked.slice(0, -1), many.slice(0, 199));
});
