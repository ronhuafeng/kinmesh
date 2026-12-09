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
import { itemMessage, threadTitle } from '../src/domain/t3-projects.js';
import { listProjects, readThread, shown } from '../src/server/t3-projects.js';
import { rawDatabase } from './raw.js';
import { communicationFixture } from './communication-helpers.js';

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
  assert.equal(threadTitle('  '), 'T3');
  assert.equal(threadTitle('a'.repeat(200)).length, 160);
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

await test("the threads people opened in T3 are read from its projects as asked, a channel's by those in it", async () => {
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

    // Someone in the channel reads its project by the channel's name, and
    // every other project by its own; a project nobody opened a thread in
    // has nothing to read. Nothing of T3 is kept or shown in the channel.
    const name = (await f.store.teamFor(f.owner.id))?.channels[0]?.name;
    const folders = await f.store.projects.folders(f.principal, f.teamId);
    assert.deepEqual(folders, [{ directory: 'billing-1', channel: name }]);
    const open = shown(projects, folders);
    assert.deepEqual(await listProjects(t3.reader, open), {
      items: [
        {
          id: 'project-1',
          name,
          threads: [
            { id: 't-person', title: 'Fix invoices', updatedAt: at(10) },
            { id: 't-old', title: 'Last month', updatedAt: at(60 * 24 * 30) },
          ],
        },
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
    assert.deepEqual(
      (await f.store.topics.topics(f.principal, f.teamId, channel.id)).items,
      [],
    );
    // Someone who isn't in the channel is told neither it nor its project.
    const outside = await f.store.projects.folders(f.agentPrincipal, f.teamId);
    assert.deepEqual(outside, [{ directory: 'billing-1', channel: null }]);
    assert.deepEqual(
      shown(projects, outside).map((p) => p.project.id),
      ['project-2', 'project-3', 'project-4'],
    );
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
    // Never an agent's thread, nor a project the person isn't shown.
    await assert.rejects(
      readThread(t3.reader, open, ENVIRONMENT, 'project-3', 't-scratch'),
      { message: 'not-found' },
    );
    await assert.rejects(
      readThread(
        t3.reader,
        shown(projects, outside),
        ENVIRONMENT,
        'project-1',
        't-person',
      ),
      { message: 'not-found' },
    );
  } finally {
    await raw.close();
    await f.dispose();
  }
});
