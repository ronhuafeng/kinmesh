import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { ValidatedTools } from '../src/adapters/t3/contracts.js';
import { ExecutionFailure } from '../src/domain/execution.js';
import type {
  MessagePage,
  Project,
  ProjectReader,
  ThreadSummary,
} from '../src/adapters/t3/projects.js';
import { itemMessage, topicTitle } from '../src/domain/t3-mirror.js';
import { linkProjects, mirrorChannel } from '../src/server/t3-mirror.js';
import {
  listProjects,
  notChannels,
  readThread,
} from '../src/server/t3-projects.js';
import { rawDatabase } from './raw.js';
import { communicationFixture, postInput } from './communication-helpers.js';

const ENDPOINT = 'https://t3.example/mcp';
const ENVIRONMENT = 'env-one';
const NOW = Date.parse('2026-12-09T12:00:00.000Z');
const at = (minutesAgo: number) =>
  new Date(NOW - minutesAgo * 60_000).toISOString();

interface Item {
  itemId: string;
  position: number;
  type: string;
  status: string;
  text: string;
  createdBy?: 'user' | 'agent';
}
/**
 * A T3 that holds projects and threads as a test sets them, answering as
 * `t3_project_list`, `t3_thread_list` and `t3_thread_read` do: threads the
 * most recently changed first, messages after a position.
 */
function fakeT3(projects: Project[]) {
  const threads: ThreadSummary[] = [];
  const items = new Map<string, Item[]>();
  const reader: ProjectReader = {
    projects: () => Promise.resolve(projects),
    threads: (projectId) =>
      Promise.resolve({
        threads: threads
          .filter((t) => t.projectId === projectId)
          .toSorted(
            (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
          ),
        nextCursor: null,
      }),
    messages: (threadId, after): Promise<MessagePage> => {
      const thread = threads.find((t) => t.threadId === threadId);
      if (!thread) throw new Error('No thread');
      const page = (items.get(threadId) ?? []).filter(
        (i) => after === null || i.position > after,
      );
      return Promise.resolve({
        thread: {
          threadId,
          projectId: thread.projectId,
          status: 'completed',
          latestRunId: null,
          activeRunId: null,
          pendingRequestCount: 0,
          itemCount: page.length,
          providerInstanceId: 'codex',
          model: thread.model,
        },
        recentRuns: [],
        items: page.map((i) => ({
          ...i,
          runId: null,
          textTruncated: false,
          createdBy: i.createdBy ?? 'user',
          updatedAt: at(1),
        })),
        nextPosition: page.at(-1)?.position ?? null,
        hasMore: false,
      });
    },
    close: () => Promise.resolve(),
  };
  return {
    reader,
    thread(
      t: Omit<ThreadSummary, 'projectId' | 'model'>,
      said: Item[],
      projectId = 'project-1',
    ) {
      threads.push({ ...t, projectId, model: 'gpt-5.3-codex' });
      items.set(t.threadId, said);
    },
    /** An item written, or one being written finished, at `updatedAt`. */
    say(threadId: string, item: Item, updatedAt: string) {
      const said = items.get(threadId) ?? [];
      items.set(threadId, [
        ...said.filter((i) => i.itemId !== item.itemId),
        item,
      ]);
      const thread = threads.find((t) => t.threadId === threadId);
      if (thread) thread.updatedAt = updatedAt;
    },
  };
}

await test('a thread item becomes a message once it is whole, by whoever wrote it in T3', () => {
  const thread = { model: 'gpt-5.3-codex' };
  const now = at(0);
  const item = {
    itemId: 'i1',
    type: 'user_message',
    status: 'completed',
    text: '  Fix the login page  ',
    textTruncated: false,
    createdBy: 'user' as const,
    updatedAt: at(3),
  };
  // A person in T3 is T3's user: T3 doesn't say which person.
  assert.deepEqual(itemMessage(item, thread, now), {
    itemId: 'i1',
    author: { kind: 't3', actor: 'user', model: null },
    body: 'Fix the login page',
    createdAt: at(3),
  });
  // The agent answering is the model its thread runs.
  const answer = itemMessage(
    { ...item, type: 'assistant_message', createdBy: 'agent' },
    thread,
    now,
  );
  assert.deepEqual(answer !== 'wait' && answer !== 'skip' && answer.author, {
    kind: 't3',
    actor: 'agent',
    model: 'gpt-5.3-codex',
  });
  // Still being written: read again whole, later.
  assert.equal(
    itemMessage(
      { ...item, type: 'assistant_message', status: 'running' },
      thread,
      now,
    ),
    'wait',
  );
  // A plan, or nothing said, is no message.
  assert.equal(itemMessage({ ...item, type: 'plan' }, thread, now), 'skip');
  assert.equal(itemMessage({ ...item, text: '   ' }, thread, now), 'skip');
  // Cut short by T3, it stays within a message, and says it was cut.
  const long = itemMessage(
    { ...item, text: 'x'.repeat(9000), textTruncated: true },
    thread,
    now,
  );
  assert.ok(long !== 'wait' && long !== 'skip');
  assert.equal(long.body.length, 8000);
  assert.ok(long.body.endsWith('…'));
  // A title within a topic's.
  assert.equal(topicTitle('  '), 'T3');
  assert.equal(topicTitle('a'.repeat(200)).length, 160);
});

await test('the thread tools match what T3 0.1.15 advertises', () => {
  const advertised: unknown = JSON.parse(
    readFileSync(
      new URL('./fixtures/t3-0.1.15-thread-list.json', import.meta.url),
      'utf8',
    ),
  );
  const listed = z.object({ name: z.string() }).loose().parse(advertised);
  assert.equal(listed.name, 't3_thread_list');
  // Kinmesh asks with exactly the arguments T3 takes.
  const tools = new ValidatedTools(
    {
      list: () => Promise.resolve({ tools: [advertised] }),
      call: () => Promise.resolve({ structuredContent: {} }),
      close: () => Promise.resolve(),
    },
    { tools: [advertised] },
    ['t3_thread_list'],
  );
  return assert.rejects(
    tools.call('t3_thread_list', { projectId: 'p', limit: 20 }),
    // An empty answer is held to T3's own output schema.
    (error: unknown) =>
      error instanceof ExecutionFailure && error.kind === 'unreadable',
  );
});

await test("a channel mirrors the threads people opened in its projects; the other projects' are read as asked", async () => {
  const f = await communicationFixture();
  const raw = rawDatabase(f.dbPath);
  try {
    // Without T3 there is nothing to read: a conflict to the person, not
    // T3 out of reach.
    const projectsPath = `/api/teams/${f.teamId}/t3/projects`;
    for (const url of [projectsPath, `${projectsPath}/project-3/threads/t-1`])
      assert.equal(
        (await f.app.inject({ method: 'GET', url, cookies: f.cookies }))
          .statusCode,
        409,
      );
    await f.store.t3Connections.saveConnection(
      f.principal,
      f.teamId,
      ENDPOINT,
      ENVIRONMENT,
    );
    // The channel's folder in the space is a project. The others are no
    // channel's, a folder inside the channel's among them.
    const projects = [
      { id: 'project-1', title: 'Billing', workspaceRoot: '/space/billing-1' },
      { id: 'project-2', title: 'api', workspaceRoot: '/space/billing-1/api' },
      { id: 'project-3', title: 'Notes', workspaceRoot: '/work/notes' },
      { id: 'project-4', title: 'Empty', workspaceRoot: '/work/empty' },
    ];
    const t3 = fakeT3(projects);
    const channel = { id: f.channelId };
    await raw
      .prepare(
        'INSERT INTO channel_spaces (channel_id, team_id, directory) VALUES (?, ?, ?)',
      )
      .run(channel.id, f.teamId, 'billing-1');
    // A person's thread, an agent's (Kinmesh's own, or delegated work), and
    // one older than the days brought in when the project becomes a channel.
    t3.thread(
      {
        threadId: 't-person',
        title: 'Fix invoices',
        createdBy: 'user',
        updatedAt: at(10),
      },
      [
        {
          itemId: 'a',
          position: 0,
          type: 'user_message',
          status: 'completed',
          text: 'Invoices round wrong',
        },
        {
          itemId: 'b',
          position: 2,
          type: 'assistant_message',
          status: 'completed',
          text: 'Fixed the rounding',
          createdBy: 'agent',
        },
        {
          itemId: 'c',
          position: 3,
          type: 'assistant_message',
          status: 'running',
          text: 'Now the tests',
          createdBy: 'agent',
        },
      ],
    );
    t3.thread(
      {
        threadId: 't-agent',
        title: 'Delegated',
        createdBy: 'agent',
        updatedAt: at(5),
      },
      [
        {
          itemId: 'd',
          position: 0,
          type: 'user_message',
          status: 'completed',
          text: 'Do this',
          createdBy: 'agent',
        },
      ],
    );
    t3.thread(
      {
        threadId: 't-old',
        title: 'Last month',
        createdBy: 'user',
        updatedAt: at(60 * 24 * 30),
      },
      [
        {
          itemId: 'e',
          position: 0,
          type: 'user_message',
          status: 'completed',
          text: 'Old',
        },
      ],
    );

    t3.thread(
      {
        threadId: 't-nested',
        title: 'API keys',
        createdBy: 'user',
        updatedAt: at(20),
      },
      [
        {
          itemId: 'n',
          position: 0,
          type: 'user_message',
          status: 'completed',
          text: 'Rotate the keys',
        },
      ],
      'project-2',
    );
    t3.thread(
      {
        threadId: 't-notes',
        title: 'Reading list',
        createdBy: 'user',
        updatedAt: at(3),
      },
      [
        {
          itemId: 'r',
          position: 0,
          type: 'user_message',
          status: 'completed',
          text: 'What to read',
        },
        {
          itemId: 's',
          position: 1,
          type: 'assistant_message',
          status: 'completed',
          text: 'Start here',
          createdBy: 'agent',
        },
      ],
      'project-3',
    );
    // An agent's thread in a project no channel is: a scratch thread of a
    // conversation in some channel.
    t3.thread(
      {
        threadId: 't-scratch',
        title: 'Kinmesh: an agent',
        createdBy: 'agent',
        updatedAt: at(2),
      },
      [
        {
          itemId: 'x',
          position: 0,
          type: 'user_message',
          status: 'completed',
          text: 'Private',
          createdBy: 'agent',
        },
      ],
      'project-3',
    );

    // The channel's project is found, once however often asked.
    for (let again = 0; again < 2; again++)
      await linkProjects(f.store, t3.reader, await f.store.projects.spaces());
    const mine = async () =>
      (await f.store.projects.mirrored()).filter(
        (c) => c.channelId === channel.id,
      );
    assert.deepEqual(
      (await mine()).map((c) => c.projectId),
      ['project-1'],
    );
    const look = async () => {
      for (const mirrored of await mine())
        await mirrorChannel(f.store, t3.reader, mirrored, NOW);
    };
    await look();

    const topics = (
      await f.store.topics.topics(f.principal, f.teamId, channel.id)
    ).items;
    // Only the threads people opened, each a topic named for it.
    assert.deepEqual(
      topics
        .filter((t) => t.thread !== null)
        .map((t) => [t.title, t.thread?.threadId])
        .toSorted(),
      [['Fix invoices', 't-person']],
    );
    const topicId = topics.find((t) => t.title === 'Fix invoices')?.id;
    assert.ok(topicId);
    const said = async () =>
      (
        await f.store.messages.history(
          f.principal,
          f.teamId,
          channel.id,
          {},
          topicId,
        )
      ).items.map((m) => [m.author, m.body]);
    // The answer still being written waits until it is whole.
    assert.deepEqual(await said(), [
      [{ kind: 't3', actor: 'user', model: null }, 'Invoices round wrong'],
      [
        { kind: 't3', actor: 'agent', model: 'gpt-5.3-codex' },
        'Fixed the rounding',
      ],
    ]);

    // Looking again changes nothing; once T3 finishes the answer and the
    // person writes again, those come in, each once.
    await look();
    assert.equal((await said()).length, 2);
    t3.say(
      't-person',
      {
        itemId: 'c',
        position: 3,
        type: 'assistant_message',
        status: 'completed',
        text: 'Now the tests pass',
        createdBy: 'agent',
      },
      at(0),
    );
    t3.say(
      't-person',
      {
        itemId: 'f',
        position: 5,
        type: 'user_message',
        status: 'completed',
        text: 'Thanks',
      },
      at(0),
    );
    t3.thread(
      {
        threadId: 't-person-2',
        title: 'Refunds',
        createdBy: 'user',
        updatedAt: at(0),
      },
      [
        {
          itemId: 'g',
          position: 0,
          type: 'user_message',
          status: 'completed',
          text: 'Refunds next',
        },
      ],
    );
    await look();
    assert.deepEqual(
      (await said()).map(([, body]) => body),
      [
        'Invoices round wrong',
        'Fixed the rounding',
        'Now the tests pass',
        'Thanks',
      ],
    );
    assert.equal(
      (
        await f.store.topics.topics(f.principal, f.teamId, channel.id)
      ).items.filter((t) => t.thread !== null).length,
      2,
    );

    // A mirrored thread goes on in T3: nobody writes to it here.
    await assert.rejects(
      f.store.messages.post(
        f.principal,
        f.teamId,
        channel.id,
        postInput({ topicId }),
      ),
      { message: 'conflict' },
    );

    // The projects no channel is, for anyone of the team to read: those
    // with a thread a person opened, and what was said in it.
    const open = notChannels(
      projects,
      await f.store.projects.directories(f.teamId),
    );
    assert.deepEqual(
      open.map((p) => p.id),
      ['project-2', 'project-3', 'project-4'],
    );
    assert.deepEqual(await listProjects(t3.reader, open), {
      items: [
        {
          id: 'project-2',
          name: 'api',
          threads: [{ id: 't-nested', title: 'API keys', updatedAt: at(20) }],
        },
        {
          id: 'project-3',
          name: 'Notes',
          threads: [{ id: 't-notes', title: 'Reading list', updatedAt: at(3) }],
        },
      ],
    });
    const thread = await readThread(
      t3.reader,
      open,
      ENVIRONMENT,
      'project-3',
      't-notes',
    );
    assert.deepEqual(
      [thread.title, thread.project, thread.messages.map((m) => m.body)],
      ['Reading list', 'Notes', ['What to read', 'Start here']],
    );
    // Never an agent's thread, nor one of a channel's project.
    for (const [projectId, threadId] of [
      ['project-3', 't-scratch'],
      ['project-1', 't-person'],
    ] as const)
      await assert.rejects(
        readThread(t3.reader, open, ENVIRONMENT, projectId, threadId),
        { message: 'not-found' },
      );
  } finally {
    await raw.close();
    await f.dispose();
  }
});
