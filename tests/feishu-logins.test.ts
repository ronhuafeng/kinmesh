/**
 * Proves a return from Feishu says whom it was begun for: a sign-in names
 * nobody, a person letting agents use Feishu as them is named, and either
 * state is good for one return within its ten minutes, kept only as a
 * digest. An authorization's state also gives back the scopes left for its
 * next round, and a sign-in's or a last round's none. Also proves the
 * store keeps what a person authorized, and never a token.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOGIN_STATE_MS } from '../src/domain/contracts.js';
import { fixture } from './helpers.js';
import { feishuPerson } from './feishu.js';
import { rawDatabase } from './raw.js';

await test('a return names the person it was begun for, once, within its time', async () => {
  const f = await fixture();
  const store = await f.open();
  const raw = rawDatabase(f.path);
  try {
    const ada = await store.signIn(feishuPerson('ada@example.com'));
    const now = Date.now();

    // A sign-in names nobody.
    const signIn = await store.logins.begin(now);
    assert.deepEqual(await store.logins.finish(signIn, now), {
      humanId: null,
      rest: [],
    });

    // An authorization names its person, and only once.
    const authorize = await store.logins.begin(now, ada.id);
    const kept = await raw
      .prepare('SELECT state_hash, human_id, rest FROM login_states')
      .all();
    const [row] = kept;
    assert.ok(row && kept.length === 1);
    assert.equal(row.human_id, ada.id);
    assert.equal(row.rest, null);
    // Only the digest is kept, never the state itself.
    assert.notEqual(row.state_hash, authorize);
    assert.ok(!JSON.stringify(kept).includes(authorize));
    assert.deepEqual(await store.logins.finish(authorize, now + 1), {
      humanId: ada.id,
      rest: [],
    });
    assert.equal(await store.logins.finish(authorize, now + 2), null);

    // A round with more to ask gives back what is left, in order, once.
    const round = await store.logins.begin(now, ada.id, ['b:y', 'c:z']);
    assert.deepEqual(await store.logins.finish(round, now + 1), {
      humanId: ada.id,
      rest: ['b:y', 'c:z'],
    });
    assert.equal(await store.logins.finish(round, now + 2), null);

    // Too late, it names nobody and is gone.
    const late = await store.logins.begin(now, ada.id);
    assert.equal(await store.logins.finish(late, now + LOGIN_STATE_MS), null);

    // Nothing that is not a waiting state finishes.
    for (const state of [undefined, '', 'not-a-state', 42, null])
      assert.equal(await store.logins.finish(state, now), null);
  } finally {
    await raw.close();
    await store.close();
    await f.cleanup();
  }
});

await test('the store keeps what a person authorized and since when, and forgets it', async () => {
  const f = await fixture();
  const store = await f.open();
  const raw = rawDatabase(f.path);
  try {
    const ada = await store.signIn(feishuPerson('ada@example.com'));
    const a = store.feishuAuthorizations;
    assert.equal(await a.of(ada.id), null);
    assert.equal(await a.forget(ada.id), false);

    await a.keep(ada.id, 'offline_access', 1000);
    assert.deepEqual(await a.of(ada.id), {
      connectedAt: 1000,
      scope: 'offline_access',
    });
    // Authorizing again replaces it.
    await a.keep(ada.id, 'offline_access im:message', 2000);
    assert.deepEqual(await a.of(ada.id), {
      connectedAt: 2000,
      scope: 'offline_access im:message',
    });
    assert.deepEqual(
      Object.keys(
        (await raw.prepare('SELECT * FROM feishu_authorizations').get()) ?? {},
      ).sort(),
      ['connected_at', 'human_id', 'scope'],
    );

    assert.equal(await a.forget(ada.id), true);
    assert.equal(await a.of(ada.id), null);
    assert.equal(await a.forget(ada.id), false);
  } finally {
    await raw.close();
    await store.close();
    await f.cleanup();
  }
});
