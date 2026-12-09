import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  WorkspaceSnapshot,
  decodeExecutionEvent,
} from '../src/workspace/contracts.js';
import { Revisions } from '../src/workspace/events.js';
import { communicationFixture, postInput } from './communication-helpers.js';

/**
 * One open `GET /api/events` stream, read `revisions` by `revisions`. The
 * workspace a `workspace` event carried before them is kept.
 */
async function stream(origin: string, cookie: string, query = '') {
  const response = await fetch(origin + '/api/events?' + query, {
    headers: { cookie },
  });
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get('content-type') ?? '',
    /^text\/event-stream/,
  );
  assert.ok(response.body);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let carried: WorkspaceSnapshot | null = null;
  const next = async (): Promise<Revisions | null> => {
    for (;;) {
      const end = buffer.indexOf('\n\n');
      if (end >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = /^data: (.*)$/m.exec(block)?.[1] ?? '';
        if (/^event: workspace$/m.test(block)) {
          carried = WorkspaceSnapshot.parse(JSON.parse(data) as unknown);
          continue;
        }
        if (!/^event: revisions$/m.test(block)) continue;
        const revisions = Revisions.parse(JSON.parse(data) as unknown);
        // The workspace named travels just before, unless unreadable.
        if (revisions.workspace !== undefined)
          assert.equal(carried?.revision, revisions.workspace);
        return revisions;
      }
      const { value, done } = await reader.read();
      if (done) return null;
      buffer += decoder.decode(value, { stream: true });
    }
  };
  return {
    /** The next `revisions` event, or null once the hub ends the stream. */
    next,
    /** The workspace the latest `workspace` event carried. */
    carried: () => carried,
    /** Reads to the end; true once the hub has ended the stream. */
    async ended() {
      while ((await next()) !== null);
      return true;
    },
  };
}

await test(
  'a stream names the revision of each resource a view shows, then only what changed',
  { timeout: 30_000 },
  async () => {
    const f = await communicationFixture();
    const other = await f.open();
    try {
      // The agent is in the channel, so it can be asked there.
      await f.invite();
      await f.app.listen({ host: '127.0.0.1', port: 0 });
      const address = f.app.server.address();
      assert.ok(address && typeof address === 'object');
      const origin = 'http://127.0.0.1:' + String(address.port);
      const cookie = Object.entries(f.cookies)
        .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
        .join('; ');
      const get = async (url: string) =>
        (await f.app.inject({ url, cookies: f.cookies })).json<unknown>();
      const workspace = async () =>
        WorkspaceSnapshot.parse(await get('/api/workspace')).revision;
      const t3 = async () =>
        z
          .object({ revision: z.string() })
          .parse(await get(`/api/teams/${f.teamId}/t3`)).revision;
      const runs = async () =>
        decodeExecutionEvent(await get(`/api/agui/${f.teamId}/${f.agent.id}`))
          .revision;
      const grants = async () =>
        z.object({ revision: z.string() }).parse(await get(f.path + '/grants'))
          .revision;
      const post = async (
        body: string,
        mentions: { kind: 'agent'; id: typeof f.agent.id }[] = [],
      ) => {
        const posted = await f.app.inject({
          method: 'POST',
          url: f.channelPath + '/messages',
          cookies: f.cookies,
          payload: postInput({ body, mentions }),
        });
        assert.equal(posted.statusCode, 201);
      };

      // Only a signed-in person gets a stream, and only for a known page.
      assert.equal((await fetch(origin + '/api/events')).status, 401);
      for (const page of ['task:' + f.agent.id, 'agent:', 'agent'])
        assert.equal(
          (
            await fetch(origin + '/api/events?page=' + page, {
              headers: { cookie },
            })
          ).status,
          400,
        );

      // A channel view watches the workspace: it travels first, then on
      // change, as the person reads it.
      const place = await stream(origin, cookie);
      assert.deepEqual(await place.next(), { workspace: await workspace() });
      // The same as reading it, but for when it was read.
      assert.deepEqual(
        { ...place.carried(), observedAt: null },
        {
          ...WorkspaceSnapshot.parse(await get('/api/workspace')),
          observedAt: null,
        },
      );
      await post('Pushed, not polled');
      assert.deepEqual(await place.next(), { workspace: await workspace() });
      assert.ok(
        place
          .carried()
          ?.messages.items.some((m) => m.body === 'Pushed, not polled'),
      );
      // Another process writes: the agent's worker starts.
      await other.inboxBindings.heartbeat([f.agent.id]);
      assert.deepEqual(await place.next(), { workspace: await workspace() });
      // A later heartbeat changes nothing on screen.
      const awake = await workspace();
      await other.inboxBindings.heartbeat([f.agent.id]);
      assert.equal(await workspace(), awake);
      // Another process commits, as the worker does: the database announces it.
      const writer = spawn(
        process.execPath,
        [
          '--import',
          'tsx',
          'tests/fixtures/post-message.ts',
          f.dbPath,
          JSON.stringify({
            humanId: f.principal.humanId,
            teamId: f.teamId,
            channelId: f.channelId,
            input: postInput({ body: 'Posted by another process' }),
          }),
        ],
        { stdio: 'inherit' },
      );
      assert.deepEqual(await once(writer, 'exit'), [0, null]);
      assert.deepEqual(await place.next(), { workspace: await workspace() });

      // An agent page also watches T3 and the agent's runs.
      const agent = await stream(origin, cookie, 'page=agent:' + f.agent.id);
      assert.deepEqual(await agent.next(), {
        workspace: await workspace(),
        t3: await t3(),
        runs: await runs(),
      });
      // The page for running its worker yourself watches its credentials.
      const worker = await stream(origin, cookie, 'page=worker:' + f.agent.id);
      assert.deepEqual(await worker.next(), {
        workspace: await workspace(),
        grants: await grants(),
      });
      // A credential revoked elsewhere is named as such.
      const revoked = await f.app.inject({
        method: 'POST',
        url: `${f.path}/grants/${f.grant.grant.id}/revoke`,
        cookies: f.cookies,
      });
      assert.equal(revoked.statusCode, 204);
      assert.deepEqual(await worker.next(), { grants: await grants() });
      // A request to the agent is named as such: its page lists it.
      const before = await runs();
      await post('@agent check the release notes', [
        { kind: 'agent', id: f.agent.id },
      ]);
      let asked = await agent.next();
      while (asked !== null && asked.runs === undefined)
        asked = await agent.next();
      assert.ok(asked);
      assert.equal(asked.runs, await runs());
      assert.notEqual(asked.runs, before);
      // A message changes the workspace alone. The request's own change to the
      // workspace may still be on its way: read through to this one.
      await post('Only the workspace');
      const posted = await workspace();
      let change = await agent.next();
      while (
        change !== null &&
        Object.keys(change).join() === 'workspace' &&
        change.workspace !== posted
      )
        change = await agent.next();
      assert.deepEqual(change, { workspace: posted });

      // Streams are bounded per person.
      const more = [];
      for (let i = 0; i < 5; i++) more.push(await stream(origin, cookie));
      assert.equal(
        (await fetch(origin + '/api/events', { headers: { cookie } })).status,
        429,
      );

      // Signing out everywhere ends every stream of the session at once.
      const ended = await f.app.inject({
        method: 'POST',
        url: '/api/me/sessions/end',
        cookies: f.cookies,
      });
      assert.equal(ended.statusCode, 204);
      for (const s of [place, agent, worker, ...more])
        assert.ok(await s.ended());
    } finally {
      await other.close();
      await f.dispose();
    }
  },
);

await test(
  'a stream answers before it has read what the view shows',
  { timeout: 30_000 },
  async () => {
    const f = await communicationFixture();
    const views = f.store.inboxViews;
    const liveness = views.liveness.bind(views);
    try {
      await f.app.listen({ host: '127.0.0.1', port: 0 });
      const address = f.app.server.address();
      assert.ok(address && typeof address === 'object');
      const origin = 'http://127.0.0.1:' + String(address.port);
      const cookie = Object.entries(f.cookies)
        .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
        .join('; ');
      // The workspace read stops part-way until the test lets it go on.
      const reading = Promise.withResolvers<undefined>();
      const released = Promise.withResolvers<undefined>();
      views.liveness = async (...args) => {
        reading.resolve(undefined);
        await released.promise;
        return liveness(...args);
      };
      // Answered, 200 and event-stream, while the read of the workspace is
      // under way and cannot have finished.
      const place = await stream(origin, cookie);
      await reading.promise;
      views.liveness = liveness;
      released.resolve(undefined);
      // Once read, the first event names the workspace as it is.
      const { revision } = WorkspaceSnapshot.parse(
        (
          await f.app.inject({ url: '/api/workspace', cookies: f.cookies })
        ).json<unknown>(),
      );
      assert.deepEqual(await place.next(), { workspace: revision });
    } finally {
      views.liveness = liveness;
      await f.dispose();
    }
  },
);

await test(
  'one change with several views of one place open reads the workspace once',
  { timeout: 30_000 },
  async () => {
    const f = await communicationFixture();
    const read = f.store.read;
    let reads = 0;
    f.store.read = <T>(action: () => Promise<T>) => {
      reads++;
      return read(action);
    };
    try {
      await f.app.listen({ host: '127.0.0.1', port: 0 });
      const address = f.app.server.address();
      assert.ok(address && typeof address === 'object');
      const origin = 'http://127.0.0.1:' + String(address.port);
      const cookie = Object.entries(f.cookies)
        .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
        .join('; ');
      // Three views of the same place, as three tabs of one person: the
      // workspace each opens with is one read.
      const views = [];
      for (let i = 0; i < 3; i++) views.push(await stream(origin, cookie));
      for (const view of views) assert.ok((await view.next())?.workspace);
      assert.equal(reads, 1);
      // A change reaches all three, read once for them all.
      reads = 0;
      await f.store.messages.post(
        f.principal,
        f.teamId,
        f.channelId,
        postInput({ body: 'Seen by every tab' }),
      );
      for (const view of views) {
        assert.ok((await view.next())?.workspace);
        assert.ok(
          view
            .carried()
            ?.messages.items.some((m) => m.body === 'Seen by every tab'),
        );
      }
      assert.equal(reads, 1);
    } finally {
      f.store.read = read;
      await f.dispose();
    }
  },
);
