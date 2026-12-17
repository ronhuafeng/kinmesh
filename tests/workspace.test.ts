import { test } from 'node:test';
import type { z } from 'zod';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventType, PROTOCOL_VERSION } from '@ag-ui/core';
import { StateSnapshotEventSchema } from '@ag-ui/core/schemas';
import { agentFixture } from './agent-helpers.js';
import { AgentId, type ChannelId } from '../src/domain/contracts.js';
import { key, postInput } from './communication-helpers.js';
import { taskFixture } from './task-helpers.js';
import { feishuPerson, signInAs } from './feishu.js';
import {
  WorkspaceSnapshot,
  decodeExecutionEvent,
} from '../src/workspace/contracts.js';
await test('protected workspace and AG-UI 1.0 snapshots carry no native or fabricated lifecycle events', async () => {
  const f = await agentFixture();
  try {
    const unauthorized = await f.app.inject({ url: '/api/workspace' });
    assert.equal(unauthorized.statusCode, 401);
    assert.equal(
      (await f.app.inject({ url: '/api/workspace', headers: f.headers }))
        .statusCode,
      403,
    );
    const workspace = await f.app.inject({
      url: '/api/workspace',
      cookies: f.cookies,
    });
    assert.equal(workspace.statusCode, 200);
    assert.equal(workspace.headers['cache-control'], 'no-store');
    const snapshot = WorkspaceSnapshot.parse(workspace.json<unknown>());
    assert.equal(snapshot.human.id, f.owner.id);
    assert.equal(snapshot.nativeT3Origin, null);
    assert.equal(snapshot.feishuForAgents, false);
    assert.deepEqual(snapshot.joinedAgentIds, []);
    assert.equal(snapshot.agents[0]?.id, f.agent.id);
    const url = `/api/agui/${f.teamId}/${f.agent.id}`;
    assert.equal((await f.app.inject({ url })).statusCode, 401);
    assert.equal(
      (await f.app.inject({ url, headers: f.headers })).statusCode,
      403,
    );
    const response = await f.app.inject({ url, cookies: f.cookies });
    assert.equal(response.statusCode, 200);
    const event = StateSnapshotEventSchema.parse(response.json<unknown>());
    assert.equal(event.type, EventType.STATE_SNAPSHOT);
    const state = decodeExecutionEvent(response.json<unknown>());
    assert.equal(state.protocolVersion, PROTOCOL_VERSION);
    assert.equal(state.source, 'kinmesh-persisted-reports');
    assert.equal(state.agent.id, f.agent.id);
    assert.deepEqual(state.work, []);
    assert.equal(state.workTruncated, false);
    assert.equal(
      (
        await f.app.inject({
          url: `/api/agui/${randomUUID()}/${f.agent.id}`,
          cookies: f.cookies,
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (await f.app.inject({ url: url + '?actor=owner', cookies: f.cookies }))
        .statusCode,
      400,
    );
    assert.equal(
      (await f.app.inject({ url, headers: { 'x-kinmesh-actor': f.owner.id } }))
        .statusCode,
      400,
    );
    assert.throws(() =>
      decodeExecutionEvent({ type: EventType.RUN_STARTED, snapshot: state }),
    );
    assert.throws(() =>
      decodeExecutionEvent({
        type: EventType.STATE_SNAPSHOT,
        snapshot: { ...state, source: 'live-t3' },
      }),
    );
  } finally {
    await f.dispose();
  }
});
await test('web assets cannot shadow protected API, health or private repository resources', async () => {
  const f = await agentFixture();
  try {
    const root = await f.app.inject({ url: '/' });
    assert.ok([200, 503].includes(root.statusCode));
    assert.match(
      String(root.headers['content-security-policy']),
      /frame-ancestors 'none'/,
    );
    assert.equal(root.headers['x-content-type-options'], 'nosniff');
    for (const url of [
      '/.env',
      '/src/server/app.ts',
      '/.store/managed/t3-auth.json',
      '/assets/../.env',
      '/assets/../../.env',
    ]) {
      assert.equal((await f.app.inject({ url })).statusCode, 404);
    }
    assert.equal(
      (await f.app.inject({ url: '/api/not-a-page' })).statusCode,
      401,
    );
    assert.equal((await f.app.inject({ url: '/health' })).statusCode, 200);
  } finally {
    await f.dispose();
  }
});

/**
 * Proves the agent page's work list: what the agent was asked, newest first,
 * as the asking message's first line, and only where the reader can read.
 */
await test("an agent's work is what it was asked, newest first, only from channels the reader can read", async () => {
  const f = await taskFixture();
  try {
    const ask = (channelId: z.infer<typeof ChannelId>, body: string) =>
      f.store.messages.post(
        f.principal,
        f.teamId,
        channelId,
        postInput({ body, mentions: [{ kind: 'agent', id: f.agent.id }] }),
      );
    await ask(f.channelId, '\n  Check the release notes  \nsecond line');
    const closed = await f.store.channels.createChannel(f.principal, f.teamId, {
      operationKey: key(),
      name: 'closed',
    });
    await f.store.channels.enroll(
      f.principal,
      f.teamId,
      closed.id,
      { operationKey: key(), member: { kind: 'agent', id: f.agent.id } },
      'invite',
    );
    await ask(closed.id, 'Private question');
    const mine = await f.store.inboxViews.agentWork(
      f.principal,
      f.teamId,
      f.agent.id,
    );
    assert.deepEqual(
      mine.work.map((w) => [w.channelName, w.asked, w.state, w.outcome]),
      [
        ['closed', 'Private question', 'ready', null],
        [mine.work[1]?.channelName, 'Check the release notes', 'ready', null],
      ],
    );
    assert.ok(mine.channels.some((c) => c.id === closed.id));
    assert.equal(mine.workTruncated, false);
    // Grace is of the team but not in the private channel: none of it shows.
    await signInAs(f.app, 'grace@example.com');
    const grace = {
      kind: 'human',
      humanId: (await f.store.signIn(feishuPerson('grace@example.com'))).id,
    } as const;
    const hers = await f.store.inboxViews.agentWork(
      grace,
      f.teamId,
      f.agent.id,
    );
    assert.deepEqual(
      hers.work.map((w) => w.asked),
      ['Check the release notes'],
    );
    assert.ok(!hers.channels.some((c) => c.id === closed.id));
    // An agent reads no one's work list.
    const grant = await f.store.agents.issue(
      f.principal,
      f.teamId,
      f.agent.id,
      {
        label: 'Work list test',
        scopes: ['agents:read'],
        lifetimeSeconds: 600,
      },
    );
    await assert.rejects(
      f.store.inboxViews.agentWork(
        await f.store.agents.resolveToken(grant.token),
        f.teamId,
        f.agent.id,
      ),
    );
    await assert.rejects(
      f.store.inboxViews.agentWork(
        f.principal,
        f.teamId,
        AgentId.parse(randomUUID()),
      ),
    );
  } finally {
    await f.dispose();
  }
});
