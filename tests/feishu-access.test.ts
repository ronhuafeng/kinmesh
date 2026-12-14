/**
 * Proves the hub keeps a person's Feishu user tokens so agents can act as
 * them: kept in a private file with only the scope and time in the store,
 * answered while valid for five more minutes, renewed once however many ask
 * at the same time, kept when Feishu cannot renew them now, and forgotten,
 * file and row, when Feishu refuses the renewal or it can no longer be
 * renewed. Keeping, forgetting and renewing for a person never interleave:
 * a renewal under way does not bring back what is forgotten, and a token
 * being kept is not taken for a stray. A refusal forgets nothing another
 * hub on the same state renewed meanwhile.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { feishuAccess } from '../src/server/feishu-access.js';
import {
  FeishuFailure,
  type Feishu,
  type FeishuGrant,
} from '../src/server/feishu.js';
import {
  feishuTokenFile,
  managedDirectory,
  readFeishuToken,
  writeFeishuToken,
} from '../src/runtime/managed.js';
import type { HumanId } from '../src/domain/contracts.js';
import type { Store } from '../src/persistence/store.js';
import { fixture } from './helpers.js';
import {
  STAND_IN_ACCESS_SECONDS,
  STAND_IN_REFRESH_SECONDS,
  feishuPerson,
  standInFeishu,
  standInRefreshed,
} from './feishu.js';
import { rawDatabase } from './raw.js';

const MINUTE = 60 * 1000;
const ACCESS_MS = STAND_IN_ACCESS_SECONDS * 1000;
const REFRESH_MS = STAND_IN_REFRESH_SECONDS * 1000;

/** A person's grant as Feishu gives it, with the refresh token chosen. */
const grantOf = (
  accessToken: string,
  refreshToken: string | null,
): FeishuGrant => ({
  accessToken,
  expiresIn: STAND_IN_ACCESS_SECONDS,
  refreshToken,
  refreshExpiresIn: refreshToken === null ? null : STAND_IN_REFRESH_SECONDS,
  scope: 'offline_access',
});

async function accessFixture(
  feishu: Feishu = standInFeishu,
  /** The store as the keeper sees it, for a test to watch it asked. */
  seen: (store: Store) => Store = (store) => store,
) {
  const f = await fixture();
  const store = await f.open();
  const directory = managedDirectory(f.directory);
  const ada = await store.signIn(feishuPerson('ada@example.com'));
  const raw = rawDatabase(f.path);
  return {
    store,
    directory,
    humanId: ada.id,
    access: feishuAccess(directory, seen(store), feishu),
    file: () => feishuTokenFile(directory, ada.id),
    /** Everything the store holds about Feishu authorizations, as text. */
    rows: async () =>
      JSON.stringify([
        await raw.prepare('SELECT * FROM feishu_authorizations').all(),
        await raw.prepare('SELECT * FROM login_states').all(),
      ]),
    async dispose() {
      await raw.close();
      await store.close();
      await f.cleanup();
    },
  };
}

await test('a kept grant answers its access token, and the store holds no token', async () => {
  const f = await accessFixture();
  try {
    const now = Date.now();
    assert.equal(await f.access.token(f.humanId, now), null);
    const grant = await standInFeishu.grant('ada@example.com', 'unused');
    await f.access.keep(f.humanId, grant, now);

    assert.equal(statSync(f.file()).mode & 0o777, 0o600);
    assert.deepEqual(readFeishuToken(f.directory, f.humanId), {
      accessToken: grant.accessToken,
      accessExpiresAt: now + ACCESS_MS,
      refreshToken: grant.refreshToken,
      refreshExpiresAt: now + REFRESH_MS,
      scope: grant.scope,
    });
    assert.deepEqual(await f.store.feishuAuthorizations.of(f.humanId), {
      connectedAt: now,
      scope: 'offline_access',
    });
    const rows = await f.rows();
    assert.ok(!rows.includes(grant.accessToken));
    assert.ok(!rows.includes(String(grant.refreshToken)));

    // Valid for five more minutes, it is answered without renewing.
    const before = standInRefreshed.length;
    assert.equal(
      await f.access.token(f.humanId, now + ACCESS_MS - 5 * MINUTE),
      grant.accessToken,
    );
    assert.equal(standInRefreshed.length, before);
  } finally {
    await f.dispose();
  }
});

await test('a token near its end is renewed once for everyone asking at the same time', async () => {
  const asked: string[] = [];
  const gate = Promise.withResolvers<undefined>();
  // All three asked the store and found the token near its end, and the
  // first to go on asked it again before renewing: four looks.
  const looked = Promise.withResolvers<undefined>();
  let looks = 0;
  let renewals = 0;
  const f = await accessFixture(
    {
      ...standInFeishu,
      async refresh(refreshToken) {
        asked.push(refreshToken);
        await gate.promise;
        renewals += 1;
        return grantOf(
          `access-${String(renewals)}`,
          `refresh-${String(renewals)}`,
        );
      },
    },
    (store) => ({
      ...store,
      feishuAuthorizations: {
        ...store.feishuAuthorizations,
        async of(humanId) {
          const row = await store.feishuAuthorizations.of(humanId);
          if (++looks === 4) looked.resolve(undefined);
          return row;
        },
      },
    }),
  );
  try {
    const now = Date.now();
    await f.access.keep(f.humanId, grantOf('access-0', 'refresh-0'), now);
    const later = now + ACCESS_MS - 4 * MINUTE;
    const waiting = [
      f.access.token(f.humanId, later),
      f.access.token(f.humanId, later),
      f.access.token(f.humanId, later),
    ];
    // Renewing is held until all three are waiting on it: past the store,
    // and past everything that follows it before the renewal (no I/O).
    // The other two wait in line, and find the renewed token.
    await looked.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(asked, ['refresh-0']);
    assert.equal(looks, 4);
    gate.resolve(undefined);
    assert.deepEqual(await Promise.all(waiting), [
      'access-1',
      'access-1',
      'access-1',
    ]);
    // The refresh token was used once: a second use would have been refused.
    assert.deepEqual(asked, ['refresh-0']);
    assert.deepEqual(readFeishuToken(f.directory, f.humanId), {
      accessToken: 'access-1',
      accessExpiresAt: later + ACCESS_MS,
      refreshToken: 'refresh-1',
      refreshExpiresAt: later + REFRESH_MS,
      scope: 'offline_access',
    });
    // Whoever asks next uses the renewed token.
    assert.equal(await f.access.token(f.humanId, later + MINUTE), 'access-1');
    assert.deepEqual(asked, ['refresh-0']);
  } finally {
    await f.dispose();
  }
});

await test('a renewal without a new refresh token keeps the one it has', async () => {
  const f = await accessFixture({
    ...standInFeishu,
    refresh: () => Promise.resolve(grantOf('access-1', null)),
  });
  try {
    const now = Date.now();
    await f.access.keep(f.humanId, grantOf('access-0', 'refresh-0'), now);
    const later = now + ACCESS_MS;
    assert.equal(await f.access.token(f.humanId, later), 'access-1');
    assert.deepEqual(readFeishuToken(f.directory, f.humanId), {
      accessToken: 'access-1',
      accessExpiresAt: later + ACCESS_MS,
      refreshToken: 'refresh-0',
      refreshExpiresAt: now + REFRESH_MS,
      scope: 'offline_access',
    });
  } finally {
    await f.dispose();
  }
});

await test('the stand-in renews a person’s tokens with a new refresh token', async () => {
  const f = await accessFixture();
  try {
    const now = Date.now();
    const grant = await standInFeishu.grant('ada@example.com', 'unused');
    await f.access.keep(f.humanId, grant, now);
    const later = now + ACCESS_MS;
    assert.ok(await f.access.token(f.humanId, later));
    assert.equal(standInRefreshed.at(-1), grant.refreshToken);
    const renewed = readFeishuToken(f.directory, f.humanId);
    assert.ok(renewed);
    assert.notEqual(renewed.refreshToken, grant.refreshToken);
    assert.equal(renewed.accessExpiresAt, later + ACCESS_MS);
    // The renewed token still names the person.
    const profile = await standInFeishu.profile(renewed.accessToken);
    assert.equal(profile.enterprise, 'ada@example.com');
  } finally {
    await f.dispose();
  }
});

await test('a refused renewal forgets the authorization, file and row', async () => {
  const f = await accessFixture();
  try {
    const now = Date.now();
    await f.access.keep(f.humanId, grantOf('access-0', 'refused-0'), now);
    assert.equal(await f.access.token(f.humanId, now + ACCESS_MS), null);
    assert.equal(existsSync(f.file()), false);
    assert.equal(await f.store.feishuAuthorizations.of(f.humanId), null);
    // Nothing is left to renew.
    const before = standInRefreshed.length;
    assert.equal(await f.access.token(f.humanId, now + ACCESS_MS), null);
    assert.equal(standInRefreshed.length, before);
  } finally {
    await f.dispose();
  }
});

await test('Feishu out of reach keeps the authorization and says so', async () => {
  const f = await accessFixture();
  try {
    const now = Date.now();
    await f.access.keep(f.humanId, grantOf('access-0', 'unreachable-0'), now);
    await assert.rejects(
      f.access.token(f.humanId, now + ACCESS_MS),
      FeishuFailure,
    );
    assert.equal(existsSync(f.file()), true);
    assert.ok(await f.store.feishuAuthorizations.of(f.humanId));
    // The next ask tries again rather than waiting on the failed one.
    await assert.rejects(
      f.access.token(f.humanId, now + ACCESS_MS),
      FeishuFailure,
    );
  } finally {
    await f.dispose();
  }
});

await test('tokens that can no longer be renewed are forgotten', async () => {
  const f = await accessFixture();
  try {
    const now = Date.now();
    const before = standInRefreshed.length;
    // The refresh token itself ran out.
    await f.access.keep(f.humanId, grantOf('access-0', 'refresh-0'), now);
    assert.equal(await f.access.token(f.humanId, now + REFRESH_MS), null);
    assert.equal(existsSync(f.file()), false);
    assert.equal(await f.store.feishuAuthorizations.of(f.humanId), null);
    // Feishu gave none: the access token's end is the authorization's.
    await f.access.keep(f.humanId, grantOf('access-0', null), now);
    assert.equal(await f.access.token(f.humanId, now + ACCESS_MS), null);
    assert.equal(existsSync(f.file()), false);
    assert.equal(await f.store.feishuAuthorizations.of(f.humanId), null);
    assert.equal(standInRefreshed.length, before);
  } finally {
    await f.dispose();
  }
});

await test('half an authorization is none, and forgetting takes both halves', async () => {
  const f = await accessFixture();
  try {
    const now = Date.now();
    const id: HumanId = f.humanId;
    // A file without its row.
    writeFeishuToken(f.directory, id, {
      accessToken: 'stray',
      accessExpiresAt: now + ACCESS_MS,
      refreshToken: null,
      refreshExpiresAt: null,
      scope: '',
    });
    assert.equal(await f.access.token(id, now), null);
    assert.equal(existsSync(f.file()), false);
    // A row without its file.
    await f.store.feishuAuthorizations.keep(id, 'offline_access', now);
    assert.equal(await f.access.token(id, now), null);
    assert.equal(await f.store.feishuAuthorizations.of(id), null);

    await f.access.keep(id, grantOf('access-0', 'refresh-0'), now);
    assert.equal(await f.access.forget(id), true);
    assert.equal(existsSync(f.file()), false);
    assert.equal(await f.store.feishuAuthorizations.of(id), null);
    assert.equal(await f.access.token(id, now), null);
    assert.equal(await f.access.forget(id), false);
  } finally {
    await f.dispose();
  }
});

await test('taking it back during a renewal leaves nothing behind', async () => {
  const gate = Promise.withResolvers<undefined>();
  const asked = Promise.withResolvers<undefined>();
  const f = await accessFixture({
    ...standInFeishu,
    async refresh() {
      asked.resolve(undefined);
      await gate.promise;
      return grantOf('access-1', 'refresh-1');
    },
  });
  try {
    const now = Date.now();
    await f.access.keep(f.humanId, grantOf('access-0', 'refresh-0'), now);
    const renewing = f.access.token(f.humanId, now + ACCESS_MS);
    await asked.promise;
    // Taken back while Feishu renews: it waits for the renewal, then
    // removes what the renewal wrote.
    const forgetting = f.access.forget(f.humanId);
    gate.resolve(undefined);
    assert.equal(await renewing, 'access-1');
    assert.equal(await forgetting, true);
    assert.equal(existsSync(f.file()), false);
    assert.equal(await f.store.feishuAuthorizations.of(f.humanId), null);
    assert.equal(await f.access.token(f.humanId, now + ACCESS_MS), null);
  } finally {
    await f.dispose();
  }
});

await test('a token asked for while it is being kept is not taken for a stray', async () => {
  const gate = Promise.withResolvers<undefined>();
  const keeping = Promise.withResolvers<undefined>();
  const looked = Promise.withResolvers<undefined>();
  const f = await accessFixture(standInFeishu, (store) => ({
    ...store,
    feishuAuthorizations: {
      ...store.feishuAuthorizations,
      // The file is written; the row waits.
      async keep(...args) {
        keeping.resolve(undefined);
        await gate.promise;
        await store.feishuAuthorizations.keep(...args);
      },
      async of(humanId) {
        const row = await store.feishuAuthorizations.of(humanId);
        looked.resolve(undefined);
        return row;
      },
    },
  }));
  try {
    const now = Date.now();
    const kept = f.access.keep(
      f.humanId,
      grantOf('access-0', 'refresh-0'),
      now,
    );
    await keeping.promise;
    assert.equal(existsSync(f.file()), true);
    // Asked between the file and its row: half of an authorization.
    const asking = f.access.token(f.humanId, now);
    await looked.promise;
    assert.equal(await f.store.feishuAuthorizations.of(f.humanId), null);
    gate.resolve(undefined);
    await kept;
    // It waited for the keeping, and found it whole.
    assert.equal(await asking, 'access-0');
    assert.equal(existsSync(f.file()), true);
    assert.ok(await f.store.feishuAuthorizations.of(f.humanId));
  } finally {
    await f.dispose();
  }
});

await test('a refusal forgets nothing another hub renewed meanwhile', async () => {
  const now = Date.now();
  const later = now + ACCESS_MS;
  const renewedElsewhere = {
    accessToken: 'access-1',
    accessExpiresAt: later + ACCESS_MS,
    refreshToken: 'refresh-1',
    refreshExpiresAt: later + REFRESH_MS,
    scope: 'offline_access',
  };
  /** Where the other hub writes: the same state. */
  const shared: { directory?: string; humanId?: HumanId } = {};
  const f = await accessFixture({
    ...standInFeishu,
    refresh() {
      // The other hub renewed with the same refresh token first, so
      // Feishu refuses this one as used.
      assert.ok(shared.directory !== undefined && shared.humanId !== undefined);
      writeFeishuToken(shared.directory, shared.humanId, renewedElsewhere);
      return Promise.resolve(null);
    },
  });
  shared.directory = f.directory;
  shared.humanId = f.humanId;
  try {
    await f.access.keep(f.humanId, grantOf('access-0', 'refresh-0'), now);
    assert.equal(await f.access.token(f.humanId, later), 'access-1');
    assert.deepEqual(readFeishuToken(f.directory, f.humanId), renewedElsewhere);
    assert.ok(await f.store.feishuAuthorizations.of(f.humanId));
  } finally {
    await f.dispose();
  }
});
