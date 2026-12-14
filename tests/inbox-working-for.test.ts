/**
 * Proves the hub can tell whom an agent is working for right now: nobody
 * before a message reached T3, the person whose message its run answers
 * while that run is under way, both people when a second person's message
 * is steered into the same run, and nobody again once the run answered;
 * and that a blocked delivery, whose run Kinmesh can't see, vouches for
 * nobody even though its run may be in T3.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { deliver } from '../src/inbox/worker.js';
import type { Principal } from '../src/domain/agents.js';
import { assistantRead, due, inboxFixture } from './inbox-helpers.js';
import { postInput } from './communication-helpers.js';
import { launched } from './t3-helpers.js';
import { feishuPerson } from './feishu.js';

type Fixture = Awaited<ReturnType<typeof inboxFixture>>;
const signal = () => new AbortController().signal;
/** The run T3 reports for the thread's first message. */
const RUN = z.string().parse(launched.runId);

async function mention(f: Fixture, as: Principal = f.principal) {
  await f.store.messages.post(
    as,
    f.teamId,
    f.channelId,
    postInput({ mentions: [{ kind: 'agent', id: f.agent.id }] }),
  );
}
/** One worker attempt at whatever is due for the agent. */
async function attempt(f: Fixture) {
  await due(f.dbPath);
  const claim = await f.inbox.claim([f.agent.id]);
  assert.ok(claim);
  await deliver(f.store, claim, f.binding, f.factory, signal());
  return f.inbox.get(claim.id);
}
/** T3's view of the thread: one run, and its answer once it has one. */
function thread(status: string, text?: string) {
  const base = assistantRead();
  const [template] = base.items;
  const [run] = base.recentRuns;
  assert.ok(template && run);
  const busy = ['running', 'waiting'].includes(status);
  return {
    ...base,
    thread: {
      ...base.thread,
      status,
      activeRunId: busy ? RUN : null,
      latestRunId: RUN,
      pendingRequestCount: status === 'waiting' ? 1 : 0,
    },
    recentRuns: [{ ...run, runId: RUN, status }],
    items:
      text === undefined
        ? []
        : [{ ...template, runId: RUN, text, position: 4 }],
  };
}
const sorted = (ids: readonly string[]) => [...ids].sort();

await test('an agent works for whoever its runs in T3 answer: nobody, one person, or several', async () => {
  const f = await inboxFixture();
  try {
    const grace = await f.store.signIn(feishuPerson('grace@example.com'));
    const asGrace: Principal = { kind: 'human', humanId: grace.id };
    assert.deepEqual(await f.inbox.workingFor(f.agent.id), []);

    // A message waiting for the worker has not reached T3: nobody yet.
    await mention(f);
    assert.deepEqual(await f.inbox.workingFor(f.agent.id), []);

    // Its run is under way in T3, waiting for an approval.
    f.wire.values.t3_thread_read = thread('waiting');
    const first = await attempt(f);
    assert.equal(first.state, 'waiting', first.reason);
    assert.deepEqual(await f.inbox.workingFor(f.agent.id), [f.owner.id]);

    // Grace's message is steered into the same run: now it is for both.
    await mention(f, asGrace);
    f.wire.values.t3_thread_send = {
      threadId: launched.threadId,
      messageId: 'fixture-sent-message',
      runId: RUN,
      status: 'running',
      delivery: 'steered',
    };
    const next = await f.inbox.claim([f.agent.id]);
    assert.ok(next);
    await deliver(f.store, next, f.binding, f.factory, signal());
    const steered = await f.inbox.get(next.id);
    assert.equal(steered.steered, true);
    assert.equal(steered.reference, first.reference);
    assert.deepEqual(
      sorted(await f.inbox.workingFor(f.agent.id)),
      sorted([f.owner.id, grace.id]),
    );

    // The run's one reply answers both: it works for nobody again.
    f.wire.values.t3_thread_read = thread('completed', 'Both');
    assert.equal((await attempt(f)).state, 'acked');
    assert.equal((await attempt(f)).state, 'acked');
    assert.deepEqual(await f.inbox.workingFor(f.agent.id), []);
  } finally {
    await f.dispose();
  }
});

await test('a blocked delivery whose run may be in T3 works for nobody', async () => {
  const f = await inboxFixture();
  try {
    await mention(f);
    f.wire.values.t3_thread_read = thread('waiting');
    const first = await attempt(f);
    assert.equal(first.state, 'waiting', first.reason);
    assert.deepEqual(await f.inbox.workingFor(f.agent.id), [f.owner.id]);

    // Its run can no longer be read: Kinmesh can't vouch it is under way.
    await due(f.dbPath);
    const held = await f.inbox.claim([f.agent.id]);
    assert.ok(held);
    await f.inbox.defer(held, 'blocked', 'native-unreadable');
    const blocked = await f.inbox.get(first.id);
    assert.equal(blocked.state, 'blocked');
    assert.notEqual(blocked.reference, null);
    assert.deepEqual(await f.inbox.workingFor(f.agent.id), []);
  } finally {
    await f.dispose();
  }
});
