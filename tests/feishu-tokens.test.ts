/**
 * Proves the Feishu client asks Feishu's token endpoint for a person's
 * tokens as the hub needs: a grant for a good code and a failure for a
 * refused one; a renewal that rotates the refresh token and still names
 * the person; null, which ends the authorization, only when Feishu refuses
 * the refresh token; and a rejection, never null, when Feishu's answer says
 * nothing about it (unreachable, failing, busy, or a policy in the way), so
 * that no authorization is forgotten for it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FeishuFailure, feishuClient } from '../src/server/feishu.js';
import {
  STAND_IN_ACCESS_SECONDS,
  STAND_IN_REFRESH_SECONDS,
  STAND_IN_SCOPE,
  STAND_IN_TOKEN_ANSWERS,
  startFeishuStandIn,
} from './feishu.js';

const REDIRECT = 'http://127.0.0.1:3000/login/callback';
const clientOf = (url: string) =>
  feishuClient({
    appId: 'cli_test',
    appSecret: 'test-secret',
    emailDomain: 'example.com',
    standIn: url,
  });
/** A failure named by its stage and status, and by nothing Feishu sent. */
const failed = (message: string) => (error: unknown) =>
  error instanceof FeishuFailure && error.message === message;

await test('a good code is granted tokens that name the person, and a refused one fails', async () => {
  const stand = await startFeishuStandIn();
  try {
    const feishu = clientOf(stand.url);
    const grant = await feishu.grant('ada@example.com', REDIRECT);
    assert.ok(grant.refreshToken);
    assert.equal(grant.expiresIn, STAND_IN_ACCESS_SECONDS);
    assert.equal(grant.refreshExpiresIn, STAND_IN_REFRESH_SECONDS);
    assert.equal(grant.scope, STAND_IN_SCOPE);
    assert.equal(
      (await feishu.profile(grant.accessToken)).enterprise,
      'ada@example.com',
    );
    await assert.rejects(
      feishu.grant('fail-ada@example.com', REDIRECT),
      failed('feishu_grant_400'),
    );
    // Tokens carrying hundreds of scopes (~8 KiB+ each) grant, read and renew.
    const wide = await feishu.grant(
      'u-ada@example.com|ada@example.com|wide',
      REDIRECT,
    );
    assert.ok(wide.accessToken.length > 10_000);
    assert.ok((wide.refreshToken?.length ?? 0) > 10_000);
    assert.ok(wide.scope.length > 9_000);
    assert.equal(
      (await feishu.profile(wide.accessToken)).enterprise,
      'ada@example.com',
    );
    const renewedWide = await feishu.refresh(wide.refreshToken ?? '');
    assert.ok((renewedWide?.accessToken.length ?? 0) > 10_000);
  } finally {
    await stand.close();
  }
});

await test('a renewal rotates the tokens, which still name the person', async () => {
  const stand = await startFeishuStandIn();
  try {
    const feishu = clientOf(stand.url);
    const grant = await feishu.grant('ada@example.com', REDIRECT);
    assert.ok(grant.refreshToken);
    const renewed = await feishu.refresh(grant.refreshToken);
    assert.ok(renewed?.refreshToken);
    assert.notEqual(renewed.accessToken, grant.accessToken);
    assert.notEqual(renewed.refreshToken, grant.refreshToken);
    assert.equal(renewed.expiresIn, STAND_IN_ACCESS_SECONDS);
    assert.equal(renewed.refreshExpiresIn, STAND_IN_REFRESH_SECONDS);
    assert.equal(
      (await feishu.profile(renewed.accessToken)).enterprise,
      'ada@example.com',
    );
    // The new refresh token renews in turn.
    const again = await feishu.refresh(renewed.refreshToken);
    assert.ok(again?.refreshToken);
    assert.notEqual(again.refreshToken, renewed.refreshToken);
    assert.equal(
      (await feishu.profile(again.accessToken)).enterprise,
      'ada@example.com',
    );
  } finally {
    await stand.close();
  }
});

await test('a refresh token Feishu refuses renews nothing', async () => {
  const stand = await startFeishuStandIn();
  try {
    const feishu = clientOf(stand.url);
    for (const prefix of ['refused', 'reused'] as const) {
      assert.equal(await feishu.refresh(`${prefix}-ada`), null, prefix);
    }
  } finally {
    await stand.close();
  }
});

await test('an answer that says nothing about the refresh token is a failure, not a refusal', async () => {
  const stand = await startFeishuStandIn();
  try {
    const feishu = clientOf(stand.url);
    for (const prefix of [
      // Feishu failing, and too busy, by status.
      'down',
      'throttled',
      // Too busy by code, whatever the status; its refresh endpoint
      // failing for now; and a security policy to satisfy first.
      'limited',
      'transient',
      'challenged',
    ] as const) {
      await assert.rejects(
        feishu.refresh(`${prefix}-ada`),
        failed(
          `feishu_refresh_${String(STAND_IN_TOKEN_ANSWERS[prefix].status)}`,
        ),
        prefix,
      );
    }
  } finally {
    await stand.close();
  }
  // Feishu out of reach.
  await assert.rejects(
    clientOf(stand.url).refresh('refresh-ada'),
    failed('feishu_refresh_0'),
  );
});
