import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceSnapshot } from '../src/workspace/contracts.js';
import { DomainError, type Refusal } from '../src/domain/errors.js';
import { inboxFixture } from './inbox-helpers.js';
import { postInput } from './communication-helpers.js';
import { taskInput } from './task-helpers.js';
import { feishuPerson, signInAs } from './feishu.js';

type Fixture = Awaited<ReturnType<typeof inboxFixture>>;
const rejected = (kind: Refusal) => (e: unknown) =>
  e instanceof DomainError && e.kind === kind;
/** Grace, another person of the organization, signed in and in #general. */
async function grace(f: Fixture) {
  const cookies = await signInAs(f.app, 'grace@example.com');
  const human = await f.store.signIn(feishuPerson('grace@example.com'));
  return {
    cookies,
    human,
    principal: { kind: 'human', humanId: human.id } as const,
  };
}
const mention = async (f: Fixture, author: Fixture['principal']) =>
  f.store.messages.post(
    author,
    f.teamId,
    f.channelId,
    postInput({
      body: 'Ada, please take this on',
      mentions: [{ kind: 'agent', id: f.agent.id }],
    }),
  );

await test('a task is decided by the person who asked for it, or by whom they name', async () => {
  const f = await inboxFixture();
  try {
    const g = await grace(f);
    // Asked by Grace, not by whoever set up the team.
    const hers = (
      await f.store.tasks.create(
        g.principal,
        f.teamId,
        f.channelId,
        taskInput(),
      )
    ).task;
    assert.equal(hers.acceptorHumanId, g.human.id);
    // The owner of the team asks it of Grace.
    const named = (
      await f.store.tasks.create(
        f.principal,
        f.teamId,
        f.channelId,
        taskInput({ acceptor: g.human.id }),
      )
    ).task;
    assert.equal(named.acceptorHumanId, g.human.id);
    // Only someone in the channel can be named, and never by an agent.
    await assert.rejects(
      async () =>
        f.store.tasks.create(
          f.principal,
          f.teamId,
          f.channelId,
          taskInput({ acceptor: '00000000-0000-4000-8000-000000000009' }),
        ),
      rejected('not-found'),
    );
    await assert.rejects(
      async () =>
        f.store.tasks.create(
          f.developer,
          f.teamId,
          f.channelId,
          taskInput({ acceptor: g.human.id }),
        ),
      rejected('forbidden'),
    );
    // Only the acceptor decides: the person who set up the team cannot.
    let task = (await f.act(f.developer, hers, { type: 'claim' })).task;
    task = (
      await f.act(f.developer, task, {
        type: 'request-review',
        reviewer: { kind: 'agent', id: f.reviewer.id },
        note: 'Ready',
      })
    ).task;
    task = (
      await f.act(f.reviewPrincipal, task, {
        type: 'review',
        decision: 'approve',
        note: 'Fine',
      })
    ).task;
    await assert.rejects(
      () => f.act(f.principal, task, { type: 'accept', note: 'Not mine' }),
      rejected('forbidden'),
    );
    assert.equal(
      (await f.act(g.principal, task, { type: 'accept', note: 'Mine' })).task
        .state.status,
      'accepted',
    );
  } finally {
    await f.dispose();
  }
});

await test('the acceptor reviewing decides once; another reviewer leaves acceptance to them', async () => {
  const f = await inboxFixture();
  try {
    const g = await grace(f);
    const reviewedBy = async (
      reviewer: Fixture['principal'],
      id: typeof g.human.id,
    ) => {
      let task = (
        await f.store.tasks.create(
          g.principal,
          f.teamId,
          f.channelId,
          taskInput(),
        )
      ).task;
      task = (await f.act(f.developer, task, { type: 'claim' })).task;
      task = (
        await f.act(f.developer, task, {
          type: 'request-review',
          reviewer: { kind: 'human', id },
          note: 'Ready',
        })
      ).task;
      return (
        await f.act(reviewer, task, {
          type: 'review',
          decision: 'approve',
          note: 'Fine',
        })
      ).task;
    };
    const hers = await reviewedBy(g.principal, g.human.id);
    assert.equal(hers.state.status, 'accepted');
    assert.equal(
      'acceptedBy' in hers.state && hers.state.acceptedBy,
      g.human.id,
    );
    const theirs = await reviewedBy(f.principal, f.owner.id);
    assert.equal(theirs.state.status, 'awaiting-human');
  } finally {
    await f.dispose();
  }
});

await test('an agent’s task is decided by the person whose mention it answers', async () => {
  const f = await inboxFixture();
  try {
    const g = await grace(f);
    // The team's first person speaks last, but Grace asked.
    await mention(f, g.principal);
    const claim = await f.inbox.claim([f.agent.id]);
    assert.ok(claim);
    await f.store.messages.post(
      f.principal,
      f.teamId,
      f.channelId,
      postInput({ body: 'FYI' }),
    );
    const answered = (
      await f.store.tasks.create(
        f.developer,
        f.teamId,
        f.channelId,
        taskInput({ sourceEventId: claim.eventId }),
      )
    ).task;
    assert.equal(answered.acceptorHumanId, g.human.id);
    // With no cause given, the person who last spoke in the channel.
    const unprompted = (
      await f.store.tasks.create(
        f.developer,
        f.teamId,
        f.channelId,
        taskInput(),
      )
    ).task;
    assert.equal(unprompted.acceptorHumanId, f.owner.id);
  } finally {
    await f.dispose();
  }
});

await test('each person is asked to unstick only the deliveries they caused', async () => {
  const f = await inboxFixture();
  try {
    const g = await grace(f);
    const unstuck = async (cookies: Record<string, string>) =>
      WorkspaceSnapshot.parse(
        (
          await f.app.inject({ url: '/api/workspace', cookies })
        ).json<unknown>(),
      ).attention.unstuck.map((d) => d.id);
    await mention(f, f.principal);
    const mine = await f.inbox.claim([f.agent.id]);
    assert.ok(mine);
    await f.inbox.defer(mine, 'blocked', 'authority-or-contract-blocked');
    await mention(f, g.principal);
    const hers = await f.inbox.claim([f.agent.id]);
    assert.ok(hers);
    await f.inbox.defer(hers, 'blocked', 'authority-or-contract-blocked');
    assert.deepEqual(await unstuck(f.cookies), [mine.id]);
    assert.deepEqual(await unstuck(g.cookies), [hers.id]);
    // Anyone may still resume either.
    const resumed = await f.app.inject({
      method: 'POST',
      url: `/api/teams/${f.teamId}/deliveries/${mine.id}/resume`,
      cookies: g.cookies,
      payload: { operationKey: crypto.randomUUID() },
    });
    assert.equal(resumed.statusCode < 300, true);
  } finally {
    await f.dispose();
  }
});
