/**
 * Proves a person's settings read whether agents may use Feishu as them
 * (none, or connected since when) and take it back, tokens and record; that
 * only the person, never an agent, reads or ends it; and that no answer
 * carries a token.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { FeishuAuthorization } from '../src/domain/feishu-authorization.js';
import {
  feishuTokenFile,
  managedDirectory,
  readFeishuToken,
} from '../src/runtime/managed.js';
import { agentFixture } from './agent-helpers.js';

const URL_PATH = '/api/me/feishu';

await test('the settings show the authorization and take it back, tokens and record', async () => {
  const f = await agentFixture();
  try {
    const directory = managedDirectory(f.config.state);
    const file = feishuTokenFile(directory, f.owner.id);
    const bodies: string[] = [];
    const status = async () => {
      const response = await f.app.inject({
        url: URL_PATH,
        cookies: f.cookies,
      });
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['cache-control'], 'no-store');
      bodies.push(response.body);
      return FeishuAuthorization.parse(response.json<unknown>());
    };
    assert.deepEqual(await status(), { state: 'none' });

    // The owner authorizes at Feishu as themself.
    const before = Date.now();
    const begun = await f.app.inject({
      url: '/login/feishu',
      cookies: f.cookies,
    });
    const state = new URL(String(begun.headers.location)).searchParams.get(
      'state',
    );
    const login = begun.cookies.find((c) => c.name === 'kinmesh-feishu');
    assert.ok(state && login);
    const back = await f.app.inject({
      url: `/login/callback?code=${encodeURIComponent('owner@example.com')}&state=${state}`,
      cookies: { [login.name]: login.value },
    });
    assert.equal(back.headers.location, '/?settings=account');
    const after = Date.now();
    const token = readFeishuToken(directory, f.owner.id);
    assert.ok(token);

    const connected = await status();
    assert.ok(connected.state === 'connected');
    const since = Date.parse(connected.since);
    assert.ok(since >= before && since <= after);

    // Taken back: the file and the record go, and so does the status.
    const ended = await f.app.inject({
      method: 'DELETE',
      url: URL_PATH,
      cookies: f.cookies,
    });
    assert.equal(ended.statusCode, 204);
    bodies.push(ended.body);
    assert.equal(existsSync(file), false);
    assert.equal(await f.store.feishuAuthorizations.of(f.owner.id), null);
    assert.deepEqual(await status(), { state: 'none' });
    // Nothing to take back is still done.
    const again = await f.app.inject({
      method: 'DELETE',
      url: URL_PATH,
      cookies: f.cookies,
    });
    assert.equal(again.statusCode, 204);

    // No answer ever carries a token or the scope Feishu granted.
    for (const body of bodies) {
      assert.ok(!body.includes(token.accessToken));
      assert.ok(!body.includes(String(token.refreshToken)));
      assert.ok(!body.includes('offline_access'));
    }
  } finally {
    await f.dispose();
  }
});

await test('only the person reads or takes back their authorization, never an agent', async () => {
  const f = await agentFixture();
  try {
    const directory = managedDirectory(f.config.state);
    const begun = await f.app.inject({
      url: '/login/feishu',
      cookies: f.cookies,
    });
    const state = new URL(String(begun.headers.location)).searchParams.get(
      'state',
    );
    const login = begun.cookies.find((c) => c.name === 'kinmesh-feishu');
    assert.ok(state && login);
    await f.app.inject({
      url: `/login/callback?code=${encodeURIComponent('owner@example.com')}&state=${state}`,
      cookies: { [login.name]: login.value },
    });
    assert.ok(existsSync(feishuTokenFile(directory, f.owner.id)));

    for (const method of ['GET', 'DELETE'] as const) {
      // An agent, even one working for the person.
      const agent = await f.app.inject({
        method,
        url: URL_PATH,
        headers: f.headers,
      });
      assert.equal(agent.statusCode, 403, method);
      assert.ok(!agent.body.includes('token:'), method);
      // Nobody signed in.
      const anonymous = await f.app.inject({ method, url: URL_PATH });
      assert.equal(anonymous.statusCode, 401, method);
    }
    // The authorization is still there.
    assert.ok(existsSync(feishuTokenFile(directory, f.owner.id)));
    assert.ok(await f.store.feishuAuthorizations.of(f.owner.id));
  } finally {
    await f.dispose();
  }
});
