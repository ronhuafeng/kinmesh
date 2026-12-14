import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { Writable } from 'node:stream';
import { createApp } from '../src/server/app.js';
import { HumanId, LOGIN_STATE_MS } from '../src/domain/contracts.js';
import type { Feishu } from '../src/server/feishu.js';
import {
  feishuTokenFile,
  managedDirectory,
  readFeishuToken,
} from '../src/runtime/managed.js';
import { fixture } from './helpers.js';
import {
  feishuPerson,
  signInAs,
  STAND_IN_NAMES,
  STAND_IN_ORGANIZATION,
  STAND_IN_PICTURE,
  STAND_IN_SCOPE,
  STAND_IN_USER_SCOPES,
  standInFeishu,
  startFeishuStandIn,
} from './feishu.js';
import { rawDatabase } from './raw.js';
import { WorkspaceSnapshot } from '../src/workspace/contracts.js';
import { FeishuFailure, feishuClient } from '../src/server/feishu.js';

async function hub(feishu: Feishu = standInFeishu) {
  const f = await fixture();
  const store = await f.open();
  /** What the hub logged, line by line. */
  const lines: string[] = [];
  const logStream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(...chunk.toString().split('\n').filter(Boolean));
      done();
    },
  });
  const app = await createApp(
    f.config,
    store,
    undefined,
    undefined,
    {},
    {
      feishu,
      logStream,
    },
  );
  return {
    path: f.path,
    directory: managedDirectory(f.config.state),
    store,
    app,
    lines,
    async dispose() {
      await app.close();
      await f.cleanup();
    },
  };
}
/** Begins a sign-in; its state and the browser's state cookie. */
async function begin(app: Awaited<ReturnType<typeof hub>>['app']) {
  const response = await app.inject({ url: '/login' });
  const state = new URL(String(response.headers.location)).searchParams.get(
    'state',
  );
  const cookie = response.cookies.find((c) => c.name === 'kinmesh-login');
  assert.ok(state && cookie);
  assert.equal(cookie.sameSite, 'Lax');
  assert.equal(cookie.httpOnly, true);
  return { state, cookies: { [cookie.name]: cookie.value } };
}
const back = (
  app: Awaited<ReturnType<typeof hub>>['app'],
  query: string,
  cookies: Record<string, string> = {},
) => app.inject({ url: `/login/callback?${query}`, cookies });

await test('Feishu sign-in asks for the mailbox, and sends the browser back here', async () => {
  const f = await fixture();
  const store = await f.open();
  const app = await createApp(f.config, store);
  try {
    const response = await app.inject({ url: '/login' });
    assert.equal(response.statusCode, 302);
    const url = new URL(String(response.headers.location));
    assert.equal(
      url.origin + url.pathname,
      'https://accounts.feishu.cn/open-apis/authen/v1/authorize',
    );
    assert.equal(url.searchParams.get('client_id'), 'cli_test');
    assert.equal(url.searchParams.get('response_type'), 'code');
    assert.equal(
      url.searchParams.get('redirect_uri'),
      'http://127.0.0.1:3000/login/callback',
    );
    assert.match(String(url.searchParams.get('scope')), /user\.email/);
    assert.match(String(url.searchParams.get('state')), /^[\w-]{43}$/);
    // The app secret never travels through the browser.
    assert.ok(!url.href.includes('test-secret'));
  } finally {
    await app.close();
    await f.cleanup();
  }
});

await test('the first person makes the team; everyone after joins it and #general', async () => {
  const h = await hub();
  try {
    const first = await signInAs(h.app, 'Ada.Lovelace@Example.com');
    const me = await h.app.inject({ url: '/api/me', cookies: first });
    assert.equal(me.statusCode, 200);
    assert.equal(
      me.json<{ human: { username: string } }>().human.username,
      'ada-lovelace',
    );
    const team = await h.app.inject({ url: '/api/team', cookies: first });
    const second = await signInAs(h.app, 'grace@example.com');
    const theirs = await h.app.inject({ url: '/api/team', cookies: second });
    interface Team {
      team: { id: string };
      channels: { name: string }[];
    }
    assert.equal(theirs.json<Team>().team.id, team.json<Team>().team.id);
    assert.deepEqual(
      theirs.json<Team>().channels.map((c) => c.name),
      ['general'],
    );
    // Signing in again is the same person, however the mailbox is written.
    const again = await signInAs(h.app, 'ada.lovelace@example.com');
    const same = await h.app.inject({ url: '/api/me', cookies: again });
    assert.deepEqual(same.json<unknown>(), me.json<unknown>());
  } finally {
    await h.dispose();
  }
});

await test('the team is named after the organization, and a sign-in goes on without it', async () => {
  // What Feishu answers, made when asked: a refusal made ahead would go unhandled.
  let name = () => Promise.resolve('为沃科技');
  const h = await hub({ ...standInFeishu, organization: () => name() });
  try {
    const teamName = async (cookies: Record<string, string>) =>
      (await h.app.inject({ url: '/api/team', cookies })).json<{
        team: { name: string };
      }>().team.name;
    assert.equal(
      await teamName(await signInAs(h.app, 'a@example.com')),
      '为沃科技',
    );
    // Renamed in Feishu, renamed here at the next sign-in.
    name = () => Promise.resolve('  Weiwo  ');
    assert.equal(
      await teamName(await signInAs(h.app, 'b@example.com')),
      'Weiwo',
    );
    // Feishu can't say: the name stays, and so does the person.
    name = () => Promise.reject(new Error('tenant query refused'));
    assert.equal(
      await teamName(await signInAs(h.app, 'c@example.com')),
      'Weiwo',
    );
    // Nobody renames it here.
    const put = await h.app.inject({
      method: 'PUT',
      url: '/api/team',
      cookies: await signInAs(h.app, 'a@example.com'),
      payload: { name: 'Other' },
    });
    assert.equal(put.statusCode, 404);
  } finally {
    await h.dispose();
  }
});

await test('a person is shown by their Feishu name and picture, refreshed at each sign-in, and a picture never stops a sign-in', async () => {
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(32, 7),
  ]);
  const webp = Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.alloc(4),
    Buffer.from('WEBP'),
    Buffer.alloc(32, 1),
  ]);
  // What Feishu answers, made when asked.
  let name: unknown = '张华枫';
  let avatar: unknown = 'https://feishu.test/a.png';
  let picture = (): Promise<Buffer> => Promise.resolve(png);
  const asked: string[] = [];
  const h = await hub({
    ...standInFeishu,
    async profile(token) {
      return { ...(await standInFeishu.profile(token)), name, avatar };
    },
    picture(url) {
      asked.push(url);
      return picture();
    },
  });
  try {
    const me = async (cookies: Record<string, string>) =>
      (await h.app.inject({ url: '/api/me', cookies })).json<{
        human: {
          id: string;
          username: string;
          name: string;
          avatar: string | null;
        };
      }>().human;
    const ada = await signInAs(h.app, 'ada@example.com');
    const first = await me(ada);
    assert.equal(first.username, 'ada');
    assert.equal(first.name, '张华枫');
    assert.ok(first.avatar);
    assert.deepEqual(asked, ['https://feishu.test/a.png']);
    const team = (await h.app.inject({ url: '/api/team', cookies: ada })).json<{
      team: { id: string };
    }>().team.id;
    const url = `/api/teams/${team}/people/${first.id}/avatar`;
    // Served from here, as itself, to the people of the team.
    const got = await h.app.inject({ url, cookies: ada });
    assert.equal(got.statusCode, 200);
    assert.equal(got.headers['content-type'], 'image/png');
    assert.equal(got.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(got.rawPayload, png);
    assert.equal((await h.app.inject({ url })).statusCode, 401);

    // Someone without a name or picture in Feishu: the handle stands in.
    name = undefined;
    avatar = undefined;
    const grace = await signInAs(h.app, 'grace@example.com');
    const plain = await me(grace);
    assert.equal(plain.name, 'grace');
    assert.equal(plain.avatar, null);
    assert.equal(
      (
        await h.app.inject({
          url: `/api/teams/${team}/people/${plain.id}/avatar`,
          cookies: ada,
        })
      ).statusCode,
      404,
    );
    assert.equal(asked.length, 1);
    // The workspace shows everyone by name, with their picture's time.
    const people = WorkspaceSnapshot.parse(
      (
        await h.app.inject({ url: '/api/workspace', cookies: grace })
      ).json<unknown>(),
    ).people.map((p) => [p.name, p.avatar === null]);
    assert.deepEqual(people, [
      ['张华枫', false],
      ['grace', true],
    ]);

    // Renamed and repictured in Feishu: so here, at the next sign-in.
    name = '  Ada Lovelace ';
    avatar = 'https://feishu.test/b.webp';
    picture = () => Promise.resolve(webp);
    await signInAs(h.app, 'ada@example.com');
    const renamed = await me(ada);
    assert.equal(renamed.name, 'Ada Lovelace');
    assert.notEqual(renamed.avatar, first.avatar);
    const changed = await h.app.inject({ url, cookies: ada });
    assert.equal(changed.headers['content-type'], 'image/webp');
    // The same picture again changes nothing.
    await signInAs(h.app, 'ada@example.com');
    assert.equal((await me(ada)).avatar, renamed.avatar);

    // A picture Feishu can't give, or one that isn't a picture, leaves the
    // one before; the sign-in goes on (signInAs asserts it).
    for (const refused of [
      () => Promise.reject(new Error('cdn down')),
      () => Promise.resolve(Buffer.from('<svg/>')),
      () => Promise.resolve(Buffer.concat([png, Buffer.alloc(130 * 1024)])),
    ]) {
      picture = refused;
      await signInAs(h.app, 'ada@example.com');
      assert.equal((await me(ada)).avatar, renamed.avatar);
      assert.deepEqual(
        (await h.app.inject({ url, cookies: ada })).rawPayload,
        webp,
      );
    }
    // Feishu leaves the name out: the name before stays.
    name = undefined;
    await signInAs(h.app, 'ada@example.com');
    assert.equal((await me(ada)).name, 'Ada Lovelace');
  } finally {
    await h.dispose();
  }
});

await test('a handle is the mailbox name, numbered when taken', async () => {
  const h = await hub();
  try {
    // One after another: each handle depends on those taken before it.
    const names = [];
    for (const email of [
      'li@example.com',
      'li@sub.example.com',
      'x@example.com',
    ])
      names.push((await h.store.signIn(feishuPerson(email))).username);
    assert.deepEqual(names, ['member-li', 'member-li-2', 'member-x']);
    assert.equal(
      (await h.store.signIn(feishuPerson('a.b+c@example.com'))).username,
      'a-b-c',
    );
  } finally {
    await h.dispose();
  }
});

await test('only an enterprise mailbox in the organization, from a tenant, signs in', async () => {
  const eve = { union: 'u-eve', tenant: 't' };
  const profiles: Record<string, Awaited<ReturnType<Feishu['profile']>>> = {
    outside: { ...eve, enterprise: 'eve@other.com' },
    lookalike: { ...eve, enterprise: 'eve@example.com.evil' },
    tenantless: { ...eve, enterprise: 'eve@example.com', tenant: '' },
    nobody: { ...eve, union: '', enterprise: 'eve@example.com' },
    // An account with no enterprise mailbox: its own, which the person
    // sets, is never read.
    personal: { ...eve, enterprise: null },
    enterprise: { ...eve, enterprise: ' Eve.Work@Example.com ' },
  };

  const h = await hub({
    ...standInFeishu,
    exchange: (code) => Promise.resolve(code),
    profile: (token) =>
      Promise.resolve(
        profiles[token] ?? { union: null, enterprise: null, tenant: null },
      ),
  });
  try {
    for (const code of [
      'outside',
      'lookalike',
      'tenantless',
      'nobody',
      'personal',
    ]) {
      const { state, cookies } = await begin(h.app);
      const response = await back(
        h.app,
        `code=${code}&state=${state}`,
        cookies,
      );
      assert.equal(response.headers.location, '/?signin=denied', code);
      assert.equal(
        response.cookies.find((c) => c.name === 'kinmesh-session'),
        undefined,
      );
    }
    for (const [code, username] of [['enterprise', 'eve-work']] as const) {
      const { state, cookies } = await begin(h.app);
      const response = await back(
        h.app,
        `code=${code}&state=${state}`,
        cookies,
      );
      assert.equal(response.headers.location, '/');
      const session = response.cookies.find(
        (c) => c.name === 'kinmesh-session',
      );
      assert.ok(session);
      const me = await h.app.inject({
        url: '/api/me',
        cookies: { [session.name]: session.value },
      });
      assert.equal(
        me.json<{ human: { username: string } }>().human.username,
        username,
      );
    }
  } finally {
    await h.dispose();
  }
});

await test('a sign-in returns once, to the browser that began it, within ten minutes', async () => {
  const h = await hub();
  try {
    const code = 'code=ada%40example.com';
    // No cookie, or another browser's.
    const a = await begin(h.app);
    const b = await begin(h.app);
    for (const cookies of [{}, b.cookies]) {
      const response = await back(h.app, `${code}&state=${a.state}`, cookies);
      assert.equal(response.headers.location, '/?signin=expired');
    }
    // Used once, it is spent.
    const c = await begin(h.app);
    assert.equal(
      (await back(h.app, `${code}&state=${c.state}`, c.cookies)).headers
        .location,
      '/',
    );
    assert.equal(
      (await back(h.app, `${code}&state=${c.state}`, c.cookies)).headers
        .location,
      '/?signin=expired',
    );
    // Too late.
    const now = Date.now();
    const late = await h.store.logins.begin(now);
    assert.equal(await h.store.logins.finish(late, now + LOGIN_STATE_MS), null);
    // Turning back at Feishu just returns home.
    const d = await begin(h.app);
    const declined = await back(
      h.app,
      `error=access_denied&state=${d.state}`,
      d.cookies,
    );
    assert.equal(declined.headers.location, '/');
    assert.equal(
      declined.cookies.find((c) => c.name === 'kinmesh-session'),
      undefined,
    );
  } finally {
    await h.dispose();
  }
});

await test('Feishu failing turns the browser back without leaking what it said', async () => {
  const h = await hub();
  try {
    const { state, cookies } = await begin(h.app);
    const response = await back(
      h.app,
      `code=fail-secret&state=${state}`,
      cookies,
    );
    assert.equal(response.headers.location, '/?signin=unavailable');
  } finally {
    await h.dispose();
  }
});

await test('people signing in at once are one team, and one person each', async () => {
  const h = await hub();
  try {
    const mailboxes = ['a1@example.com', 'a2@example.com', 'a1@example.com'];
    const sessions = await Promise.all(
      mailboxes.map((m) => signInAs(h.app, m)),
    );
    const teams = await Promise.all(
      sessions.map(async (cookies) =>
        (await h.app.inject({ url: '/api/team', cookies })).json<{
          team: { id: string };
        }>(),
      ),
    );
    assert.equal(new Set(teams.map((t) => t.team.id)).size, 1);
    const people = await Promise.all(
      sessions.map(async (cookies) =>
        (await h.app.inject({ url: '/api/me', cookies })).json<{
          human: { id: string };
        }>(),
      ),
    );
    assert.equal(people[0]?.human.id, people[2]?.human.id);
    assert.notEqual(people[0]?.human.id, people[1]?.human.id);
  } finally {
    await h.dispose();
  }
});

await test('a person is their Feishu identity, whatever happens to their mailbox', async () => {
  const h = await hub();
  try {
    const me = async (code: string) => {
      const cookies = await signInAs(h.app, code);
      return (await h.app.inject({ url: '/api/me', cookies })).json<{
        human: { id: string; username: string };
      }>().human;
    };
    const ada = await me('u-ada|ada@example.com');
    // A renamed mailbox is still Ada.
    assert.deepEqual(await me('u-ada|lovelace@example.com'), ada);
    // Her old mailbox, handed to someone new, is someone new.
    const next = await me('u-next|ada@example.com');
    assert.notEqual(next.id, ada.id);
  } finally {
    await h.dispose();
  }
});

await test('a person from before Feishu is linked to their mailbox and signs in as themself', async () => {
  const h = await hub();
  try {
    const raw = rawDatabase(h.path);
    const team = await h.store.teamFor(
      (await h.store.signIn(feishuPerson('first@example.com'))).id,
    );
    assert.ok(team);
    await raw
      .prepare('INSERT INTO humans (id, username) VALUES (?, ?)')
      .run('00000000-0000-4000-8000-000000000001', 'old-timer');
    await raw
      .prepare('INSERT INTO memberships VALUES (?, ?)')
      .run('00000000-0000-4000-8000-000000000001', team.team.id);
    await raw.close();
    // Not a mailbox someone else holds; not a person who does not exist.
    await assert.rejects(async () => {
      await h.store.linkMailbox('old-timer', 'first@example.com');
    });
    await assert.rejects(async () => {
      await h.store.linkMailbox('nobody', 'n@example.com');
    });
    await h.store.linkMailbox('old-timer', 'old@example.com');
    const old = await signInAs(h.app, 'u-old|old@example.com');
    const them = await h.app.inject({ url: '/api/me', cookies: old });
    assert.equal(
      them.json<{ human: { username: string } }>().human.username,
      'old-timer',
    );
    // Once they have signed in with Feishu, their identity is settled.
    await assert.rejects(async () => {
      await h.store.linkMailbox('old-timer', 'other@example.com');
    });
  } finally {
    await h.dispose();
  }
});

await test('passwords and first-owner setup are gone', async () => {
  const h = await hub();
  try {
    for (const [method, url] of [
      ['POST', '/api/login'],
      ['POST', '/api/setup'],
      ['GET', '/api/setup/status'],
      ['POST', '/api/me/password'],
    ] as const) {
      const response = await h.app.inject({ method, url, payload: {} });
      assert.ok([401, 404].includes(response.statusCode), url);
    }
  } finally {
    await h.dispose();
  }
});

await test('the Feishu client reads a profile that leaves fields out, and names a failure without its content', async () => {
  const stand = await startFeishuStandIn();
  try {
    const feishu = feishuClient({
      appId: 'cli_test',
      appSecret: 'test-secret',
      emailDomain: 'example.com',
      standIn: stand.url,
    });
    const profile = await feishu.profile(
      await feishu.exchange(
        'ada@example.com',
        'http://127.0.0.1:3000/login/callback',
      ),
    );
    assert.deepEqual(profile, {
      union: 'u-ada@example.com',
      enterprise: 'ada@example.com',
      tenant: 'stand-in',
      name: undefined,
      avatar: undefined,
    });
    // A name and a picture, which is fetched from where Feishu says.
    const named = await feishu.profile(
      await feishu.exchange(
        'grace@example.com',
        'http://127.0.0.1:3000/login/callback',
      ),
    );
    assert.equal(named.name, STAND_IN_NAMES['grace@example.com']);
    assert.ok(typeof named.avatar === 'string');
    assert.deepEqual(await feishu.picture(named.avatar), STAND_IN_PICTURE);
    // Only over HTTPS (or from the stand-in), and never with credentials.
    for (const address of [
      'http://example.com/a.png',
      'https://user:pass@example.com/a.png',
      'file:///etc/passwd',
    ])
      await assert.rejects(
        feishu.picture(address),
        (error: unknown) =>
          error instanceof FeishuFailure &&
          error.message === 'feishu_picture_0',
      );
    assert.equal(await feishu.organization(), STAND_IN_ORGANIZATION);
    // Feishu's own error envelope, with a 200, is still a refusal.
    await assert.rejects(
      feishu.exchange('fail-secret-code', 'x'),
      (error: unknown) =>
        error instanceof FeishuFailure && error.message === 'feishu_token_200',
    );
  } finally {
    await stand.close();
  }
});

/**
 * Begins letting agents use Feishu as the signed-in person; its state and
 * the browser's login cookies (never the session, which Feishu's return
 * from another site does not carry). Its state has a cookie of its own.
 */
async function authorizeBegin(
  app: Awaited<ReturnType<typeof hub>>['app'],
  session: Record<string, string>,
  next?: string,
) {
  const response = await app.inject({
    url:
      '/login/feishu' +
      (next === undefined ? '' : `?next=${encodeURIComponent(next)}`),
    cookies: session,
  });
  assert.equal(response.statusCode, 302);
  const state = new URL(String(response.headers.location)).searchParams.get(
    'state',
  );
  const login = response.cookies.find((c) => c.name === 'kinmesh-feishu');
  const back = response.cookies.find((c) => c.name === 'kinmesh-next');
  assert.ok(state && login && back);
  assert.equal(
    response.cookies.find((c) => c.name === 'kinmesh-login'),
    undefined,
  );
  return {
    response,
    state,
    cookies: { [login.name]: login.value, [back.name]: back.value },
  };
}
/** The person a session belongs to. */
async function whoIs(
  app: Awaited<ReturnType<typeof hub>>['app'],
  session: Record<string, string>,
) {
  const me = await app.inject({ url: '/api/me', cookies: session });
  return HumanId.parse(me.json<{ human: { id: string } }>().human.id);
}
/** Everything the store holds about Feishu authorizations and states, as text. */
async function heldRows(path: string) {
  const raw = rawDatabase(path);
  try {
    return JSON.stringify([
      await raw.prepare('SELECT * FROM feishu_authorizations').all(),
      await raw.prepare('SELECT * FROM login_states').all(),
    ]);
  } finally {
    await raw.close();
  }
}

await test('letting agents use Feishu begins only for a signed-in person, for that person, asking for the console’s user scopes and a refresh token', async () => {
  const h = await hub();
  try {
    // Nobody signed in: back to the settings, which ask them to sign in.
    const anonymous = await h.app.inject({ url: '/login/feishu' });
    assert.equal(anonymous.statusCode, 302);
    assert.equal(anonymous.headers.location, '/?settings=account');
    assert.equal(anonymous.headers['cache-control'], 'no-store');
    assert.equal(anonymous.cookies.length, 0);
    assert.equal(await heldRows(h.path), JSON.stringify([[], []]));

    const ada = await signInAs(h.app, 'ada@example.com');
    const adaId = await whoIs(h.app, ada);
    const { response, state, cookies } = await authorizeBegin(h.app, ada);
    assert.equal(response.headers['cache-control'], 'no-store');
    const url = new URL(String(response.headers.location));
    assert.equal(url.origin + url.pathname, 'https://feishu.test/authorize');
    assert.equal(
      url.searchParams.get('scope'),
      [...STAND_IN_USER_SCOPES].sort().concat('offline_access').join(' '),
    );
    assert.equal(
      url.searchParams.get('redirect_uri'),
      'http://127.0.0.1:3000/login/callback',
    );
    assert.match(state, /^[\w-]{43}$/);
    for (const name of ['kinmesh-feishu', 'kinmesh-next']) {
      const cookie = response.cookies.find((c) => c.name === name);
      assert.ok(cookie, name);
      assert.equal(cookie.sameSite, 'Lax');
      assert.equal(cookie.httpOnly, true);
      assert.equal(cookie.path, '/login');
    }
    assert.equal(cookies['kinmesh-feishu'], state);
    // Back to the settings, unless it began from a place on this site.
    assert.equal(cookies['kinmesh-next'], '/?settings=account');
    assert.equal(
      (await authorizeBegin(h.app, ada, '/tasks/abc?x=1')).cookies[
        'kinmesh-next'
      ],
      '/tasks/abc?x=1',
    );
    for (const elsewhere of ['//evil.example', 'https://evil.example/'])
      assert.equal(
        (await authorizeBegin(h.app, ada, elsewhere)).cookies['kinmesh-next'],
        '/?settings=account',
      );
    // The state is the person's; a sign-in's is nobody's.
    assert.deepEqual(await h.store.logins.finish(state, Date.now()), {
      humanId: adaId,
      rest: [],
    });
    const signIn = await h.store.logins.begin(Date.now());
    assert.deepEqual(await h.store.logins.finish(signIn, Date.now()), {
      humanId: null,
      rest: [],
    });
  } finally {
    await h.dispose();
  }
});

await test('without the console’s user scopes, letting agents use Feishu does not begin', async () => {
  const h = await hub({
    ...standInFeishu,
    userScopes: () => Promise.reject(new FeishuFailure('scopes', 400)),
  });
  try {
    const ada = await signInAs(h.app, 'ada@example.com');
    const held = await heldRows(h.path);
    const response = await h.app.inject({ url: '/login/feishu', cookies: ada });
    assert.equal(response.statusCode, 302);
    assert.equal(
      response.headers.location,
      '/?settings=account&feishu=unavailable',
    );
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.cookies.length, 0);
    // No state was begun for it.
    assert.equal(await heldRows(h.path), held);
    const log = h.lines.join('\n');
    assert.match(log, /"route":"\/login\/feishu"/);
    assert.match(log, /"msg":"refused"/);
  } finally {
    await h.dispose();
  }
});

await test('an authorization keeps the person’s tokens and returns where it began, without signing anyone in', async () => {
  const h = await hub();
  try {
    const ada = await signInAs(h.app, 'ada@example.com');
    const adaId = await whoIs(h.app, ada);
    const file = feishuTokenFile(h.directory, adaId);
    const { state, cookies } = await authorizeBegin(h.app, ada, '/tasks/abc');
    // Feishu's return carries the login cookies, never the session.
    const back = await h.app.inject({
      url: `/login/callback?code=${encodeURIComponent('ada@example.com')}&state=${state}`,
      cookies,
    });
    assert.equal(back.statusCode, 302);
    assert.equal(back.headers.location, '/tasks/abc');
    assert.equal(back.headers['cache-control'], 'no-store');
    assert.equal(
      back.cookies.find((c) => c.name === 'kinmesh-session'),
      undefined,
    );
    // The tokens are a private file; the store holds who and when, no token.
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const token = readFeishuToken(h.directory, adaId);
    assert.ok(token);
    assert.equal(token.accessToken, 'token:ada@example.com');
    assert.equal(token.scope, STAND_IN_SCOPE);
    const row = await h.store.feishuAuthorizations.of(adaId);
    assert.ok(row);
    assert.equal(row.scope, STAND_IN_SCOPE);
    const rows = await heldRows(h.path);
    assert.ok(!rows.includes(token.accessToken));
    assert.ok(!rows.includes(String(token.refreshToken)));
    // Nothing reaches the browser or the log either.
    for (const text of [back.body, back.headers.location ?? ''])
      assert.ok(!text.includes('token:'));
    assert.ok(!h.lines.join('\n').includes('token:'));
    // Ada's own session is as it was; the browser that came back has none.
    assert.equal(await whoIs(h.app, ada), adaId);
    assert.equal((await h.app.inject({ url: '/api/me' })).statusCode, 401);
    // Authorizing again replaces what was kept.
    const again = await authorizeBegin(h.app, ada);
    const second = await h.app.inject({
      url: `/login/callback?code=${encodeURIComponent('u-ada@example.com|ada@example.com')}&state=${again.state}`,
      cookies: again.cookies,
    });
    assert.equal(second.headers.location, '/?settings=account');
    assert.equal(
      readFeishuToken(h.directory, adaId)?.accessToken,
      'token:u-ada@example.com|ada@example.com',
    );
  } finally {
    await h.dispose();
  }
});

/**
 * The next round of an authorization a callback went straight on to: its
 * state and the browser's login cookies, set again; never a session.
 */
function nextRound(response: Awaited<ReturnType<typeof back>>) {
  assert.equal(response.statusCode, 302);
  assert.equal(response.headers['cache-control'], 'no-store');
  const url = new URL(String(response.headers.location));
  assert.equal(url.origin + url.pathname, 'https://feishu.test/authorize');
  const state = url.searchParams.get('state');
  const login = response.cookies.find((c) => c.name === 'kinmesh-feishu');
  const next = response.cookies.find((c) => c.name === 'kinmesh-next');
  assert.ok(state && login && next);
  assert.equal(login.value, state);
  assert.equal(login.path, '/login');
  assert.equal(login.httpOnly, true);
  assert.equal(
    response.cookies.find((c) => c.name === 'kinmesh-login')?.value,
    '',
  );
  assert.equal(
    response.cookies.find((c) => c.name === 'kinmesh-session'),
    undefined,
  );
  return {
    url,
    state,
    cookies: { [login.name]: login.value, [next.name]: next.value },
  };
}

await test('more user scopes than one authorization lists are asked for in rounds, each kept as it returns', async () => {
  // The console enabled 300, more than the 199 an authorization lists
  // beside the refresh token, and gives them in any order.
  const many = Array.from(
    { length: 300 },
    (_, i) => `s:approval.record_${String(1000 + i)}:readonly`,
  );
  let grants = 0;
  const grantedScope = (n: number) => `granted:${String(n)} ${many.join(' ')}`;
  const h = await hub({
    ...standInFeishu,
    userScopes: () => Promise.resolve([...many].reverse()),
    // Feishu's grants accumulate: each says what it holds by then, and embeds
    // the scopes in both tokens (~8 KiB for 200 scopes).
    grant(code) {
      grants += 1;
      return Promise.resolve({
        accessToken: `token:u-${code}|${code}|${'a'.repeat(12_000)}`,
        expiresIn: 7200,
        refreshToken: `refresh:0:${code}|${'r'.repeat(12_000)}`,
        refreshExpiresIn: 604800,
        scope: grantedScope(grants),
      });
    },
  });
  try {
    const ada = await signInAs(h.app, 'ada@example.com');
    const adaId = await whoIs(h.app, ada);
    const code = `code=${encodeURIComponent('ada@example.com')}`;
    const kept = async () =>
      (await h.store.feishuAuthorizations.of(adaId))?.scope;

    // Round 1: the first 199 and a refresh token; the rest waits with its
    // state in the store, never in the browser.
    const first = await authorizeBegin(h.app, ada, '/tasks/abc');
    assert.equal(
      new URL(String(first.response.headers.location)).searchParams.get(
        'scope',
      ),
      [...many.slice(0, 199), 'offline_access'].join(' '),
    );
    assert.ok(!JSON.stringify(first.cookies).includes('s:approval'));
    assert.ok((await heldRows(h.path)).includes(many.slice(199).join(' ')));

    // Its return keeps the grant and goes straight on to round 2: the
    // other 101 and a refresh token, under a fresh state.
    const second = nextRound(
      await back(h.app, `${code}&state=${first.state}`, first.cookies),
    );
    assert.equal(
      second.url.searchParams.get('scope'),
      [...many.slice(199), 'offline_access'].join(' '),
    );
    assert.notEqual(second.state, first.state);
    assert.equal(second.cookies['kinmesh-next'], '/tasks/abc');
    assert.equal(await kept(), grantedScope(1));
    assert.equal(readFeishuToken(h.directory, adaId)?.scope, grantedScope(1));

    // Round 1's state was used up by its return.
    const replayed = await back(
      h.app,
      `${code}&state=${first.state}`,
      first.cookies,
    );
    assert.equal(
      replayed.headers.location,
      '/?settings=account&feishu=expired',
    );
    assert.equal(await kept(), grantedScope(1));

    // Round 2's return replaces the tokens with what Feishu now holds, and
    // lands where it began; nothing is left to ask.
    const last = await back(
      h.app,
      `${code}&state=${second.state}`,
      second.cookies,
    );
    assert.equal(last.headers.location, '/tasks/abc');
    spent(last, 'last round');
    assert.equal(await kept(), grantedScope(2));
    assert.equal(readFeishuToken(h.directory, adaId)?.scope, grantedScope(2));
    assert.ok((await heldRows(h.path)).endsWith(',[]]'));

    // Turned back at Feishu in round 2: round 1's grant stays, and the
    // person lands where it began.
    const again = await authorizeBegin(h.app, ada);
    const turned = nextRound(
      await back(h.app, `${code}&state=${again.state}`, again.cookies),
    );
    assert.equal(await kept(), grantedScope(3));
    const declined = await back(
      h.app,
      `error=access_denied&state=${turned.state}`,
      turned.cookies,
    );
    assert.equal(declined.headers.location, '/?settings=account');
    spent(declined, 'declined');
    assert.equal(await kept(), grantedScope(3));
    assert.equal(readFeishuToken(h.directory, adaId)?.scope, grantedScope(3));
    assert.equal(await whoIs(h.app, ada), adaId);
  } finally {
    await h.dispose();
  }
});

await test('an authorization by another Feishu account, turned back, or that Feishu fails keeps nothing', async () => {
  const h = await hub();
  try {
    const ada = await signInAs(h.app, 'ada@example.com');
    const adaId = await whoIs(h.app, ada);
    const file = feishuTokenFile(h.directory, adaId);
    const nothingKept = async (label: string) => {
      assert.equal(existsSync(file), false, label);
      assert.equal(await h.store.feishuAuthorizations.of(adaId), null, label);
    };
    const finish = async (query: string) => {
      const begun = await authorizeBegin(h.app, ada);
      const response = await h.app.inject({
        url: `/login/callback?${query}&state=${begun.state}`,
        cookies: begun.cookies,
      });
      // Never a session, whoever Feishu said it was.
      assert.equal(
        response.cookies.find((c) => c.name === 'kinmesh-session'),
        undefined,
        query,
      );
      return response.headers.location;
    };
    // Grace authorized at Feishu while Ada is signed in here.
    assert.equal(
      await finish(`code=${encodeURIComponent('grace@example.com')}`),
      '/?settings=account&feishu=mismatch',
    );
    await nothingKept('mismatch');
    // Feishu refuses the code: said without what Feishu said.
    assert.equal(
      await finish('code=fail-secret-code'),
      '/?settings=account&feishu=unavailable',
    );
    await nothingKept('unavailable');
    const log = h.lines.join('\n');
    assert.match(log, /"msg":"refused"/);
    assert.ok(!log.includes('fail-secret-code'));
    // Turned back at Feishu: back where it began, knowing it.
    assert.equal(await finish('error=access_denied'), '/?settings=account');
    await nothingKept('turned back');
    // Grace was never signed in by any of it.
    assert.equal(await whoIs(h.app, ada), adaId);
  } finally {
    await h.dispose();
  }
});

/** Every return spends the browser's login cookies, whichever it was. */
function spent(response: Awaited<ReturnType<typeof back>>, label: string) {
  for (const name of ['kinmesh-login', 'kinmesh-feishu', 'kinmesh-next']) {
    const cookie = response.cookies.find((c) => c.name === name);
    assert.ok(cookie, `${label}: ${name}`);
    assert.equal(cookie.value, '', `${label}: ${name}`);
    assert.equal(cookie.path, '/login', `${label}: ${name}`);
  }
  // Nobody is signed in or out by it.
  assert.equal(
    response.cookies.find((c) => c.name === 'kinmesh-session'),
    undefined,
    label,
  );
}

await test('an authorization returns once, to the browser that began it, and a sign-in still signs in', async () => {
  const h = await hub();
  try {
    const ada = await signInAs(h.app, 'ada@example.com');
    const adaId = await whoIs(h.app, ada);
    const code = `code=${encodeURIComponent('ada@example.com')}`;
    const expired = '/?settings=account&feishu=expired';
    /** Ada takes her authorization back, tokens and record. */
    const takeBack = async () => {
      const response = await h.app.inject({
        method: 'DELETE',
        url: '/api/me/feishu',
        cookies: ada,
      });
      assert.equal(response.statusCode, 204);
    };
    // Without the browser's cookie it can't be told from a sign-in; with
    // another of its authorizations', it is one that went stale.
    const a = await authorizeBegin(h.app, ada);
    const b = await authorizeBegin(h.app, ada);
    for (const [cookies, location] of [
      [{}, '/?signin=expired'],
      [b.cookies, expired],
    ] as const) {
      const response = await back(h.app, `${code}&state=${a.state}`, cookies);
      assert.equal(response.headers.location, location);
      spent(response, location);
    }
    assert.equal(await h.store.feishuAuthorizations.of(adaId), null);
    // Used once, it is spent.
    assert.equal(
      (await back(h.app, `${code}&state=${b.state}`, b.cookies)).headers
        .location,
      '/?settings=account',
    );
    const replayed = await back(h.app, `${code}&state=${b.state}`, b.cookies);
    assert.equal(replayed.headers.location, expired);
    spent(replayed, 'replayed');
    // Too long on Feishu's page: told so in the settings, nothing kept.
    await takeBack();
    const slow = await authorizeBegin(h.app, ada);
    const raw = rawDatabase(h.path);
    try {
      await raw.prepare('UPDATE login_states SET expires_at = ?').run(0);
    } finally {
      await raw.close();
    }
    const late = await back(h.app, `${code}&state=${slow.state}`, slow.cookies);
    assert.equal(late.headers.location, expired);
    spent(late, 'late');
    assert.equal(await h.store.feishuAuthorizations.of(adaId), null);
    assert.equal(existsSync(feishuTokenFile(h.directory, adaId)), false);
    // A sign-in begun meanwhile in the same browser spoils nothing.
    const c = await authorizeBegin(h.app, ada);
    const meanwhile = await begin(h.app);
    const both = { ...c.cookies, ...meanwhile.cookies };
    const kept = await back(h.app, `${code}&state=${c.state}`, both);
    assert.equal(kept.headers.location, '/?settings=account');
    spent(kept, 'kept');
    assert.ok(await h.store.feishuAuthorizations.of(adaId));
    // Each state counts only from its own cookie: an authorization's from
    // the sign-in's cookie, or a sign-in's from the authorization's, is
    // spent, and neither signs in nor keeps anything.
    await takeBack();
    const d = await authorizeBegin(h.app, ada);
    const crossed = await back(h.app, `${code}&state=${d.state}`, {
      'kinmesh-login': d.state,
    });
    assert.equal(crossed.headers.location, '/?signin=expired');
    spent(crossed, 'crossed');
    const e = await begin(h.app);
    const swapped = await back(h.app, `${code}&state=${e.state}`, {
      'kinmesh-feishu': e.state,
    });
    assert.equal(swapped.headers.location, expired);
    spent(swapped, 'swapped');
    assert.equal(await h.store.feishuAuthorizations.of(adaId), null);
    for (const state of [d.state, e.state])
      assert.equal(await h.store.logins.finish(state, Date.now()), null);
    assert.equal(await whoIs(h.app, ada), adaId);
    // A sign-in's state still signs in, and keeps no Feishu tokens.
    const grace = await begin(h.app);
    const signedIn = await back(
      h.app,
      `code=${encodeURIComponent('grace@example.com')}&state=${grace.state}`,
      grace.cookies,
    );
    assert.equal(signedIn.headers.location, '/');
    const session = signedIn.cookies.find((c) => c.name === 'kinmesh-session');
    assert.ok(session);
    const graceId = await whoIs(h.app, { [session.name]: session.value });
    assert.equal(await h.store.feishuAuthorizations.of(graceId), null);
    assert.equal(existsSync(feishuTokenFile(h.directory, graceId)), false);
  } finally {
    await h.dispose();
  }
});
