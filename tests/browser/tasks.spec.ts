import type { APIRequestContext } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { rawDatabase } from '../raw.js';
import { Task, TaskResult } from '../../src/domain/tasks.js';
import { pageOf } from '../../src/domain/communication.js';
import { test, expect } from './fixture.js';
import {
  backToBoard,
  inStage,
  newTask,
  register,
  signIn,
  taskPage,
} from './ui.js';
import { snapshot, agentGrant } from './helpers.js';
import { auditScreen } from './design-audit.js';

test('two independent task cards: real agent handoff, the acceptor reviewing accepts at once, and rework', async ({
  page,
  context,
  playwright,
  hub,
}) => {
  await signIn(page, hub);
  await register(page, 'Developer', 'developer');
  const state = await snapshot(context.request, hub.origin);
  const developer = state.agents[0];
  if (!developer || !state.channel)
    throw new Error('Local fixture unavailable');
  const token = await agentGrant(
    context.request,
    hub.origin,
    state.team.id,
    developer.id,
  );
  // An independent authenticated local Agent HTTP client, not a model or native T3 call.
  const agent = await playwright.request.newContext({
    extraHTTPHeaders: { authorization: 'Bearer ' + token },
  });
  try {
    for (const title of ['Ship alpha', 'Ship beta']) {
      await newTask(page, {
        title,
        description: 'Browser responsibility test',
        criteria: ['Reviewed and human accepted'],
        owner: 'agent:' + developer.id,
        reviewer: 'human:' + state.human.id,
      });
      await backToBoard(page);
      await expect(
        page.getByRole('article', { name: title, exact: true }),
      ).toBeVisible();
    }
    const base = `${hub.origin}/api/teams/${state.team.id}/channels/${state.channel.id}/tasks`;
    const tasksResponse = await context.request.get(base);
    const tasks = pageOf(Task).parse(await tasksResponse.json()).items;
    expect(tasks).toHaveLength(2);
    const ids = await page
      .locator('[id]')
      .evaluateAll((elements) => elements.map((e) => e.id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const task of tasks) {
      const handoff = await agent.post(
        base + '/' + task.id + '/request-review',
        {
          data: {
            operationKey: randomUUID(),
            expectedVersion: task.version,
            note: 'Ready for human technical review',
            reviewer: { kind: 'human', id: state.human.id },
          },
        },
      );
      expect(handoff.status()).toBe(200);
      expect(TaskResult.parse(await handoff.json()).task.state.status).toBe(
        'review-requested',
      );
    }
    const alpha = page.getByRole('article', {
      name: 'Ship alpha',
      exact: true,
    });
    const beta = page.getByRole('article', { name: 'Ship beta', exact: true });
    // Each task opens as its own page in place of the board; decisions are
    // explicit buttons, and Esc returns to the board.
    const alphaPage = taskPage(page, 'Ship alpha');
    const betaPage = taskPage(page, 'Ship beta');
    await expect(inStage(page, '审核中', 'Ship alpha')).toBeVisible();
    await alpha.getByRole('link', { name: 'Ship alpha' }).click();
    await expect(page.getByRole('region', { name: '任务看板' })).toBeHidden();
    // You review and accept it: approving is accepting, one decision, and
    // its progress never had a step of its own for accepting.
    const progress = alphaPage.getByRole('list', { name: '任务进度' });
    await expect(progress.getByText('待验收', { exact: true })).toHaveCount(0);
    await alphaPage.getByLabel('决定备注').fill('I accept the alpha outcome');
    await alphaPage
      .getByRole('button', { name: '验收通过', exact: true })
      .click();
    await expect(progress.locator('[aria-current="step"]')).toHaveText(
      '已完成',
    );
    await backToBoard(page);
    await expect(inStage(page, '已完成', 'Ship alpha')).toBeVisible();
    await expect(inStage(page, '审核中', 'Ship beta')).toBeVisible();
    await beta.getByRole('link', { name: 'Ship beta' }).click();
    await expect(alphaPage).toHaveCount(0);
    // Reviewing, sending it back is the review's own 要求修改, said once.
    await expect(
      betaPage.getByRole('button', { name: '退回修改', exact: true }),
    ).toHaveCount(0);
    await betaPage.getByLabel('决定备注').fill('Beta needs more work');
    await betaPage
      .getByRole('button', { name: '要求修改', exact: true })
      .click();
    // Sent back, the task's progress returns to Working.
    await expect(
      betaPage
        .getByRole('list', { name: '任务进度' })
        .locator('[aria-current="step"]'),
    ).toHaveText('进行中');
    await backToBoard(page);
    // Sent back is still Working, and the card says so in words.
    await expect(inStage(page, '进行中', 'Ship beta')).toBeVisible();
    await expect(beta.getByText('已退回', { exact: true })).toBeVisible();
    await expect(inStage(page, '已完成', 'Ship alpha')).toBeVisible();
    await page.reload();
    await page.getByRole('link', { name: '看板', exact: true }).click();
    await expect(inStage(page, '已完成', 'Ship alpha')).toBeVisible();
    await expect(inStage(page, '进行中', 'Ship beta')).toBeVisible();
  } finally {
    await agent.dispose();
  }
});

/**
 * Proves every unfinished task is on the board however many came after it,
 * and the board narrows to yours, keeping that in the address across a
 * reload.
 */
test('every unfinished task is on the board, which narrows to yours, kept across a reload', async ({
  page,
  browser,
  context,
  hub,
}) => {
  test.setTimeout(120_000);
  await signIn(page, hub, 'ada@example.com');
  const state = await snapshot(context.request, hub.origin);
  if (!state.channel) throw new Error('Local channel missing');
  const tasks = `${hub.origin}/api/teams/${state.team.id}/channels/${state.channel.id}/tasks`;
  const create = (request: APIRequestContext, title: string) =>
    request.post(tasks, {
      data: {
        operationKey: randomUUID(),
        title,
        description: '',
        criteria: ['done'],
        topicId: null,
        owner: null,
        reviewer: null,
        sourceMessageId: null,
        sourceEventId: null,
      },
    });
  // The oldest first, then a hundred more.
  expect((await create(context.request, 'The very first task')).status()).toBe(
    201,
  );
  for (let n = 0; n < 100; n++)
    expect((await create(context.request, `Task ${String(n)}`)).status()).toBe(
      201,
    );
  // Someone else's task: not Ada's.
  const theirs = await browser.newContext();
  try {
    const grace = await theirs.newPage();
    await signIn(grace, hub, 'grace@example.com');
    expect((await create(theirs.request, 'Grace decides this')).status()).toBe(
      201,
    );
  } finally {
    await theirs.close();
  }
  await page.getByRole('link', { name: '看板', exact: true }).click();
  const board = page.getByRole('region', { name: '任务看板' });
  await expect(board.getByText('Grace decides this')).toBeVisible();
  // However old, open work is in its column, with nothing to page through.
  await expect(inStage(page, '待开始', 'The very first task')).toBeVisible();
  await expect(board.getByRole('button', { name: '更早的任务' })).toHaveCount(
    0,
  );
  // Yours: Grace's task goes, and the address keeps it.
  await board.getByRole('button', { name: '我的', exact: true }).click();
  await expect(board.getByText('Grace decides this')).toHaveCount(0);
  await expect(page).toHaveURL(/who=mine/);
  await page.reload();
  await expect(
    page
      .getByRole('region', { name: '任务看板' })
      .getByRole('button', { name: '我的', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.getByRole('region', { name: '任务看板' }).getByText('Task 99'),
  ).toBeVisible();
  await expect(page.getByText('Grace decides this')).toHaveCount(0);
});

test('human claim and request-review controls, plus leave/rejoin of known membership', async ({
  page,
  context,
  hub,
}) => {
  await signIn(page, hub);
  await register(page, 'Reviewer', 'reviewer');
  const state = await snapshot(context.request, hub.origin);
  if (!state.channel || !state.agents[0])
    throw new Error('Local fixture unavailable');
  // Created, the task stays on screen as its own page.
  const task = await newTask(page, {
    title: 'Human owned task',
    criteria: ['Review requested with a recorded note'],
  });
  await task.getByRole('button', { name: '认领任务', exact: true }).click();
  await task.getByRole('button', { name: '请求审核', exact: true }).click();
  await task
    .getByLabel('接收人', { exact: true })
    .selectOption('agent:' + state.agents[0].id);
  await task.getByLabel('决定备注').fill('Please review the human work');
  await task.getByRole('button', { name: '请求审核', exact: true }).click();
  await expect(
    task.getByRole('definition').filter({ hasText: /^Reviewer$/ }),
  ).toBeVisible();
  // Esc returns from the task's page to the board, where it moved on.
  await backToBoard(page);
  await expect(inStage(page, '审核中', 'Human owned task')).toBeVisible();
  // Leaving has no place in the sidebar: it is an action in the palette.
  await page.getByRole('link', { name: '聊天', exact: true }).click();
  await expect(
    page.locator('aside.sidebar').getByRole('button', { name: '退出频道' }),
  ).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+k');
  const search = page.getByRole('combobox', { name: /搜索/ });
  await search.fill('退出');
  await expect(
    page
      .getByRole('listbox', { name: '结果' })
      .getByRole('option', { name: '退出 #general' }),
  ).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(search).toBeHidden();
  await expect(
    page.getByText('欢迎来到你的团队', { exact: true }),
  ).toBeVisible();
  // A channel you left is offered back by name; no IDs to copy.
  const left = page.getByRole('list', { name: '可加入的频道' });
  await expect(left.getByRole('listitem')).toHaveText([/general/]);
  // #general is public: it opens to read, with joining where the composer was.
  await left.getByRole('link', { name: 'general', exact: true }).click();
  await expect(page.getByRole('heading', { name: '# general' })).toBeVisible();
  await expect(page.getByRole('form', { name: '给团队发消息' })).toHaveCount(0);
  await page
    .getByRole('button', { name: '加入 #general', exact: true })
    .click();
  await expect(page.getByRole('form', { name: '给团队发消息' })).toBeVisible();
  // Nothing left to join: the list disappears.
  await expect(left).toHaveCount(0);
  await page.getByRole('link', { name: '看板', exact: true }).click();
  await expect(inStage(page, '审核中', 'Human owned task')).toBeVisible();
});

/**
 * Proves finished work runs the most recently finished first and reaches
 * back with 更早的任务, and a finished task the board doesn't hold still
 * opens by its address.
 */
test('finished work reaches back with 更早的任务, and an old one still opens by its address', async ({
  page,
  context,
  hub,
}) => {
  await signIn(page, hub);
  const oldest = await newTask(page, {
    title: 'The oldest task',
    criteria: ['Still reachable'],
  });
  await expect(oldest).toBeVisible();
  const state = await snapshot(context.request, hub.origin);
  const created = state.tasks.items[0];
  if (!created || !state.channel) throw new Error('Task missing');
  const cancelled = await context.request.post(
    `${hub.origin}/api/teams/${state.team.id}/channels/${state.channel.id}/tasks/${created.id}/cancel`,
    {
      data: {
        operationKey: randomUUID(),
        expectedVersion: created.version,
        note: 'Superseded',
      },
    },
  );
  expect(cancelled.status()).toBe(200);
  const task = TaskResult.parse(await cancelled.json()).task;
  // A hundred newer finished tasks, copied from it below the API.
  const sql = rawDatabase(hub.database);
  try {
    await sql
      .prepare(
        `INSERT INTO tasks (id, team_id, channel_id, topic_id, title, description, criteria, creator,
           acceptor_human_id, state, status, owner_key, version, created_at, updated_at)
         SELECT gen_random_uuid()::text, team_id, channel_id, topic_id, 'Newer task ' || g, description,
           criteria, creator, acceptor_human_id, state, status, owner_key, version, created_at, updated_at
         FROM tasks, generate_series(1, 100) AS g WHERE id = ? ORDER BY g`,
      )
      .run(task.id);
  } finally {
    await sql.close();
  }
  await page.goto(hub.origin + '/?task=' + task.id);
  await expect(taskPage(page, 'The oldest task')).toBeVisible();
  // The board starts with the most recently finished; 更早的任务 reaches
  // the rest.
  await page.keyboard.press('Escape');
  const board = page.getByRole('region', { name: '任务看板' });
  await board.getByRole('button', { name: '显示已取消' }).click();
  const done = board.getByRole('region', { name: '已完成' });
  await expect(done.getByRole('article').first()).toHaveAccessibleName(
    'Newer task 100',
  );
  await expect(
    board.getByRole('article', { name: 'The oldest task', exact: true }),
  ).toHaveCount(0);
  await board.getByRole('button', { name: '更早的任务' }).click();
  await expect(done.getByRole('article').last()).toHaveAccessibleName(
    'The oldest task',
  );
});

/**
 * Proves a high-priority task leads its column even when older, and a task
 * past its day shows the day in the danger colour, on its card and page.
 */
test('a high-priority task leads its column; a late one shows its day as late', async ({
  page,
  hub,
}) => {
  await signIn(page, hub);
  const urgent = await newTask(page, {
    title: 'Urgent fix',
    criteria: ['Fixed'],
    priority: 'high',
    due: '2020-01-02',
  });
  await expect(urgent.locator('.task-due')).toHaveAttribute(
    'data-late',
    'true',
  );
  await backToBoard(page);
  await newTask(page, { title: 'Routine', criteria: ['Done'] });
  await backToBoard(page);
  // Newer, yet after: what matters most comes first.
  await expect(
    page
      .getByRole('region', { name: '待开始', exact: true })
      .locator('.task-card'),
  ).toHaveText([/Urgent fix/, /Routine/]);
  const card = inStage(page, '待开始', 'Urgent fix');
  await expect(card.getByTitle('高优先级')).toBeVisible();
  await expect(card.locator('.card-due')).toHaveAttribute('data-late', 'true');
  await expect(
    inStage(page, '待开始', 'Routine').locator('.card-due'),
  ).toHaveCount(0);
});

/**
 * Proves a task's acceptor edits it on its own page (Esc leaves it as it
 * was), the page shows it as edited, and history says what changed.
 */
test('the acceptor edits a task in place and history says what changed', async ({
  page,
  hub,
}) => {
  await signIn(page, hub);
  let task = await newTask(page, {
    title: 'Draft title',
    criteria: ['Tests pass'],
  });
  // Nobody has started it: its acceptor can give it to someone.
  await expect(
    task.getByRole('button', { name: '指派负责人', exact: true }),
  ).toBeVisible();
  await task.getByRole('button', { name: '编辑任务', exact: true }).click();
  const form = task.getByRole('form', { name: '编辑任务' });
  await form.getByLabel('任务标题').fill('Something else');
  await form.getByLabel('任务标题').press('Escape');
  await expect(form).toHaveCount(0);
  await expect(
    task.getByRole('heading', { name: 'Draft title' }),
  ).toBeVisible();
  await task.getByRole('button', { name: '编辑任务', exact: true }).click();
  await form.getByLabel('任务标题').fill('Final title');
  await form.getByLabel('完成标准', { exact: true }).press('Enter');
  await form.getByLabel('完成标准 2', { exact: true }).fill('Docs updated');
  await form.getByRole('button', { name: '保存', exact: true }).click();
  task = taskPage(page, 'Final title');
  await expect(
    task.getByRole('heading', { name: 'Final title' }),
  ).toBeVisible();
  await expect(task.locator('.criteria li')).toHaveText([
    'Tests pass',
    'Docs updated',
  ]);
  await expect(task.getByRole('region', { name: '记录' })).toContainText(
    '修改了标题、完成标准',
  );
});

/**
 * Proves a criterion row removed with Backspace is gone from the kept draft
 * too: a reload brings back exactly the rows left.
 */
test('a criterion row removed with Backspace stays removed after a reload', async ({
  page,
  hub,
}) => {
  await signIn(page, hub);
  await page.getByRole('link', { name: '看板', exact: true }).click();
  await page.getByRole('button', { name: '新任务' }).click();
  const form = page.getByRole('form', { name: '新任务' });
  await form.getByLabel('任务标题').fill('Ship it');
  const first = form.getByLabel('完成标准', { exact: true });
  await first.fill('Tests pass');
  await first.press('Enter');
  const second = form.getByLabel('完成标准 2', { exact: true });
  await expect(second).toBeFocused();
  await second.press('Backspace');
  await expect(second).toHaveCount(0);
  await page.reload();
  const restored = page.getByRole('form', { name: '新任务' });
  await expect(restored.getByLabel('完成标准', { exact: true })).toHaveValue(
    'Tests pass',
  );
  await expect(restored.getByLabel('完成标准 2', { exact: true })).toHaveCount(
    0,
  );
});
test('a wide tablet keeps the board, as its list, beside the task that is open', async ({
  page,
  hub,
}) => {
  await signIn(page, hub);
  await page.setViewportSize({ width: 1194, height: 834 });
  await page.getByRole('link', { name: '看板', exact: true }).click();
  await page.getByRole('button', { name: '新任务' }).first().click();
  const task = page.getByRole('region', { name: '新任务', exact: true });
  await expect(task).toBeVisible();
  // The board stays as the narrow list, its filter on top, and the page
  // leads back by touch: the task has no back bar, the 看板 tab lit above
  // it closes it.
  const board = page.getByRole('region', { name: '任务看板' });
  await expect(board).toBeVisible();
  await expect(board.getByRole('group', { name: '筛选任务' })).toBeVisible();
  await expect(page.locator('.board-column')).toHaveCount(0);
  const [left, right] = await Promise.all([
    board.boundingBox(),
    task.boundingBox(),
  ]);
  expect(left && right && left.x + left.width <= right.x).toBe(true);
  await expect(
    task.getByRole('button', { name: '返回', exact: true }),
  ).toBeHidden();
  const boardTab = page.getByRole('link', { name: '看板', exact: true });
  await expect(boardTab).toHaveAttribute('aria-current', 'page');
  await boardTab.click();
  await expect(task).toHaveCount(0);
  await expect(board).toBeVisible();
});

/**
 * Proves a card is a link to its task's page: a modified click opens that
 * address in a new tab, a plain one opens the task here and the title
 * follows; a card's title is a heading one level under its stage's.
 */
test('a card is a link to its task, titled one level under its stage', async ({
  page,
  context,
  hub,
}) => {
  await signIn(page, hub);
  await newTask(page, { title: 'Ship links', criteria: ['Links open'] });
  await backToBoard(page);
  await expect(page).toHaveTitle('看板 · # general · Kinmesh');
  const stage = page.getByRole('region', { name: '待开始', exact: true });
  await expect(
    stage.getByRole('heading', { level: 3, name: '待开始' }),
  ).toBeVisible();
  const card = stage.getByRole('article', { name: 'Ship links' });
  await expect(
    card.getByRole('heading', { level: 4, name: 'Ship links' }),
  ).toBeVisible();
  const link = card.getByRole('link', { name: 'Ship links' });
  const href = await link.getAttribute('href');
  expect(href).toMatch(/^\/\?(channel=[^&]+&)?task=[0-9a-f-]{36}$/);
  const [tab] = await Promise.all([
    context.waitForEvent('page'),
    link.click({ modifiers: ['ControlOrMeta'] }),
  ]);
  await expect(tab).toHaveURL(hub.origin + (href ?? ''));
  await expect(taskPage(tab, 'Ship links')).toBeVisible();
  await expect(tab).toHaveTitle('Ship links · Kinmesh');
  await tab.close();
  // Here the board stays.
  await expect(card).toBeVisible();
  await link.click();
  await expect(taskPage(page, 'Ship links')).toBeVisible();
  await expect(page).toHaveURL(hub.origin + (href ?? ''));
  await expect(page).toHaveTitle('Ship links · Kinmesh');
});

/**
 * Proves an open task's page has the screen at every layout, so no rule
 * meant for one width leaves the board showing under it at another: only a
 * wide tablet keeps the board beside the task.
 */
test('an open task replaces the board at every width but a wide tablet', async ({
  page,
  hub,
}) => {
  await signIn(page, hub);
  await newTask(page, { title: 'Open at every width', criteria: ['Open'] });
  const task = taskPage(page, 'Open at every width');
  const board = page.getByRole('region', { name: '任务看板' });
  for (const { width, height, beside } of [
    { width: 402, height: 874, beside: false },
    { width: 800, height: 1180, beside: false },
    { width: 1194, height: 834, beside: true },
    { width: 1440, height: 900, beside: false },
  ]) {
    await page.setViewportSize({ width, height });
    await expect(task).toBeVisible();
    if (beside) await expect(board).toBeVisible();
    else await expect(board).toBeHidden();
  }
});

/**
 * Proves a board too narrow for five columns is the phone's list at any
 * width: every stage a group that counts its tasks, the same filter on
 * top, and what it narrows to kept when the columns return.
 */
test('a tablet’s board is the stages as groups, under the same filter', async ({
  page,
  hub,
}) => {
  await signIn(page, hub);
  await newTask(page, { title: 'Listed on a tablet', criteria: ['Listed'] });
  await backToBoard(page);
  await page.setViewportSize({ width: 800, height: 900 });
  const board = page.getByRole('region', { name: '任务看板' });
  const proposed = board.getByRole('region', { name: '待开始 1' });
  await expect(
    proposed.getByRole('button', { name: /^Listed on a tablet/ }),
  ).toBeVisible();
  await expect(page.locator('.board-column')).toHaveCount(0);
  const filter = board.getByRole('group', { name: '筛选任务' });
  await filter.getByRole('button', { name: '我的', exact: true }).click();
  await expect(proposed).toBeVisible();
  // Wide enough for the columns, the board narrows as it did.
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const name of ['待开始', '进行中', '审核中', '待验收', '已完成'])
    await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
  await expect(
    filter.getByRole('button', { name: '我的', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
});

/**
 * Proves the reviewer, with the task open, sees under each criterion what
 * its agent offered for it the moment it asks for review: its words, its PR
 * (said there and not again under PR), an address and a message that opens
 * in the conversation; a criterion it offered nothing for shows nothing.
 */
test('asking for review, the agent’s proof appears under each criterion on the open task', async ({
  page,
  context,
  playwright,
  hub,
}) => {
  await signIn(page, hub);
  await register(page, 'Developer', 'developer');
  const state = await snapshot(context.request, hub.origin);
  const developer = state.agents[0];
  if (!developer || !state.channel)
    throw new Error('Local fixture unavailable');
  const token = await agentGrant(
    context.request,
    hub.origin,
    state.team.id,
    developer.id,
  );
  const agent = await playwright.request.newContext({
    extraHTTPHeaders: { authorization: 'Bearer ' + token },
  });
  try {
    await newTask(page, {
      title: 'Ship gamma',
      criteria: ['Tests pass', 'Deployed', 'Docs updated'],
      owner: 'agent:' + developer.id,
      reviewer: 'human:' + state.human.id,
    });
    const open = taskPage(page, 'Ship gamma');
    await expect(open).toBeVisible();
    const channel = `${hub.origin}/api/teams/${state.team.id}/channels/${state.channel.id}`;
    const base = channel + '/tasks';
    let task = pageOf(Task).parse(
      await (await context.request.get(base)).json(),
    ).items[0];
    if (!task) throw new Error('The task was not created');
    const message = await agent.post(channel + '/messages', {
      data: {
        operationKey: randomUUID(),
        body: 'Deployed to staging',
        topicId: null,
        mentions: [],
        sourceMessageId: null,
        sourceEventId: null,
      },
    });
    expect(message.status()).toBe(201);
    const messageId = z
      .object({ id: z.string() })
      .parse(await message.json()).id;
    const linked = await agent.post(
      base + '/' + task.id + '/link-pull-request',
      {
        data: {
          operationKey: randomUUID(),
          expectedVersion: task.version,
          pullRequest: { repository: 'acme/widgets', number: 7 },
        },
      },
    );
    expect(linked.status()).toBe(200);
    task = TaskResult.parse(await linked.json()).task;
    const asked = await agent.post(base + '/' + task.id + '/request-review', {
      data: {
        operationKey: randomUUID(),
        expectedVersion: task.version,
        note: 'Ready',
        reviewer: { kind: 'human', id: state.human.id },
        proof: [
          {
            criterion: 0,
            words: 'CI passes on the PR',
            pieces: [
              {
                kind: 'pull-request',
                pullRequest: { repository: 'acme/widgets', number: 7 },
              },
              { kind: 'link', url: 'https://ci.example.com/build/12' },
            ],
          },
          { criterion: 1, pieces: [{ kind: 'message', messageId }] },
        ],
      },
    });
    expect(asked.status()).toBe(200);

    const criterion = (text: string) =>
      open
        .getByRole('listitem')
        .filter({ has: page.getByText(text, { exact: true }) });
    const tests = criterion('Tests pass');
    await expect(tests.getByText('CI passes on the PR')).toBeVisible();
    await expect(
      tests.getByRole('link', { name: 'acme/widgets#7' }),
    ).toBeVisible();
    await expect(
      tests.getByRole('link', { name: 'ci.example.com/build/12' }),
    ).toHaveAttribute('href', 'https://ci.example.com/build/12');
    await expect(criterion('Docs updated')).toHaveText('Docs updated');
    // The PR is said under its criterion, not again under PR.
    await expect(
      open
        .getByRole('region', { name: 'PR' })
        .getByRole('link', { name: 'acme/widgets#7' }),
    ).toHaveCount(0);
    // Under review the criteria the proof is for are shown, not written.
    await open.getByRole('button', { name: '编辑任务', exact: true }).click();
    const editing = page.getByRole('form', { name: '编辑任务' });
    await expect(
      editing.getByText('Tests pass', { exact: true }),
    ).toBeVisible();
    await expect(editing.getByLabel('完成标准', { exact: true })).toHaveCount(
      0,
    );
    await editing.getByRole('button', { name: '取消', exact: true }).click();
    await criterion('Deployed')
      .getByRole('button', { name: /Developer 的消息/ })
      .click();
    await expect(
      page
        .getByRole('list', { name: '频道消息' })
        .getByText('Deployed to staging'),
    ).toBeVisible();
  } finally {
    await agent.dispose();
  }
});

/**
 * Proves a card moving between columns moves alone: as its transition
 * starts, the page isn't captured to cross-fade, and a click on the board's
 * filter reaches the filter, not the transition's layer.
 */
test('a card moving on the board leaves the page still and taking clicks', async ({
  page,
  context,
  hub,
}) => {
  // What the page is like as each transition is ready to run.
  await page.addInitScript(() => {
    const seen: { root: string; rootAnimated: boolean; hit: boolean }[] = [];
    Reflect.set(window, '__transitions', seen);
    const start = document.startViewTransition.bind(document);
    document.startViewTransition = (update?: ViewTransitionUpdateCallback) => {
      const transition = start(update);
      void transition.ready.then(() => {
        const filter = document.querySelector('.board-filter button');
        if (!filter) return;
        const box = filter.getBoundingClientRect();
        seen.push({
          root: getComputedStyle(document.documentElement).viewTransitionName,
          rootAnimated: document
            .getAnimations()
            .some(
              (a) =>
                a.effect instanceof KeyframeEffect &&
                (a.effect.pseudoElement ?? '').includes('(root)'),
            ),
          hit:
            document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            ) === filter,
        });
      });
      return transition;
    };
  });
  await signIn(page, hub);
  await newTask(page, { title: 'Moves on', criteria: ['Moved'] });
  await backToBoard(page);
  const state = await snapshot(context.request, hub.origin);
  const task = state.tasks.items[0];
  if (!task || !state.channel) throw new Error('Task missing');
  // Someone else moves it: the board shows it travel.
  const cancelled = await context.request.post(
    `${hub.origin}/api/teams/${state.team.id}/channels/${state.channel.id}/tasks/${task.id}/cancel`,
    {
      data: {
        operationKey: randomUUID(),
        expectedVersion: task.version,
        note: 'Not needed',
      },
    },
  );
  expect(cancelled.status()).toBe(200);
  const seen = async () =>
    z
      .array(
        z.object({
          root: z.string(),
          rootAnimated: z.boolean(),
          hit: z.boolean(),
        }),
      )
      .parse(
        await page.evaluate((): unknown =>
          Reflect.get(window, '__transitions'),
        ),
      );
  await expect.poll(async () => (await seen()).length).toBeGreaterThan(0);
  expect((await seen())[0]).toEqual({
    root: 'none',
    rootAnimated: false,
    hit: true,
  });
});

/**
 * Proves a phone's board is its stages as groups, each saying how many it
 * holds; that the cancelled come into finished work only when asked for, as
 * on a desk; that finished work shows its latest three and the way to all of
 * them; that 我的 narrows it to yours; and that 新任务 stays at the foot of
 * the screen, on the gutter, without the page scrolling sideways.
 */
test('a phone’s board is its stages as groups, the finished few and 新任务 at the foot', async ({
  page,
  browser,
  context,
  hub,
}) => {
  await signIn(page, hub);
  await page.setViewportSize({ width: 402, height: 874 });
  const state = await snapshot(context.request, hub.origin);
  if (!state.channel) throw new Error('Local channel missing');
  const tasks = `${hub.origin}/api/teams/${state.team.id}/channels/${state.channel.id}/tasks`;
  const create = async (title: string, request = context.request) => {
    const made = await request.post(tasks, {
      data: {
        operationKey: randomUUID(),
        title,
        description: '',
        criteria: ['done'],
        topicId: null,
        owner: null,
        reviewer: null,
        sourceMessageId: null,
        sourceEventId: null,
      },
    });
    expect(made.status()).toBe(201);
    return TaskResult.parse(await made.json()).task;
  };
  await create('Still to start');
  // Someone else's task: they accept it, so it is not yours.
  const theirs = await browser.newContext();
  try {
    await signIn(await theirs.newPage(), hub, 'grace@example.com');
    await create('Grace decides this', theirs.request);
  } finally {
    await theirs.close();
  }
  // Five finished, so the group has more than it shows.
  for (let n = 0; n < 5; n++) {
    const task = await create(`Finished ${String(n)}`);
    const cancelled = await context.request.post(`${tasks}/${task.id}/cancel`, {
      data: {
        operationKey: randomUUID(),
        expectedVersion: task.version,
        note: 'Not needed',
      },
    });
    expect(cancelled.status()).toBe(200);
  }
  await page.goto(`${hub.origin}/?channel=${state.channel.id}&view=board`);
  const board = page.getByRole('region', { name: '任务看板' });
  await expect(board.getByRole('region', { name: '待开始 2' })).toBeVisible();
  // The cancelled are kept out of finished work until asked for, as on a
  // desk's board.
  await board
    .getByRole('region', { name: '已完成', exact: true })
    .getByRole('button', { name: '显示已取消' })
    .click();
  const done = board.getByRole('region', { name: '已完成 5' });
  const finished = done.getByRole('button', { name: /^Finished/ });
  await expect(finished).toHaveCount(3);
  await done.getByRole('button', { name: '全部 5 个已完成' }).click();
  await expect(finished).toHaveCount(5);
  // Yours: the one you accept stays, Grace's goes.
  await board.getByRole('button', { name: '我的', exact: true }).click();
  await expect(board.getByText('Grace decides this')).toHaveCount(0);
  await expect(board.getByText('Still to start')).toBeVisible();
  const add = board.getByRole('button', { name: '新任务' });
  const box = await add.boundingBox();
  if (!box) throw new Error('新任务 missing');
  expect(box.x + box.width).toBeLessThanOrEqual(402 - 16 + 0.5);
  expect(box.y + box.height).toBeLessThanOrEqual(874 - 16 + 0.5);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

/** The type tokens the stylesheet is generated with. */
const textTokens = [
  ...new Set(
    [
      ...readFileSync('web/shared/tokens.css', 'utf8').matchAll(
        /(--text-[a-z-]+)\s*:/g,
      ),
    ].map((match) => match[1] ?? ''),
  ),
];

/**
 * Proves DESIGN.md's rules hold over the whole screen at every width a
 * change can reach, with a decision waiting on you: the type tokens alone, a
 * phone's values only on a phone, the caption only for times and counts, one
 * size per kind of control, and the decision outweighing everything else.
 * Each screen is kept as a picture in the run's results.
 */
test('the board and a task waiting on you keep the design at every width', async ({
  page,
  context,
  playwright,
  hub,
}) => {
  await signIn(page, hub);
  await register(page, 'Developer', 'developer');
  const state = await snapshot(context.request, hub.origin);
  const developer = state.agents[0];
  if (!developer || !state.channel)
    throw new Error('Local fixture unavailable');
  const channel = state.channel.id;
  await newTask(page, {
    title: 'Review the release notes',
    description: 'Read them as a person new to the product would.',
    criteria: ['Every change is said in plain words'],
    owner: 'agent:' + developer.id,
    reviewer: 'human:' + state.human.id,
  });
  const base = `${hub.origin}/api/teams/${state.team.id}/channels/${channel}/tasks`;
  const [task] = pageOf(Task).parse(
    await (await context.request.get(base)).json(),
  ).items;
  if (!task) throw new Error('The task was not created');
  const agent = await playwright.request.newContext({
    extraHTTPHeaders: {
      authorization:
        'Bearer ' +
        (await agentGrant(
          context.request,
          hub.origin,
          state.team.id,
          developer.id,
        )),
    },
  });
  try {
    const handoff = await agent.post(`${base}/${task.id}/request-review`, {
      data: {
        operationKey: randomUUID(),
        expectedVersion: task.version,
        note: 'Ready for your review',
        reviewer: { kind: 'human', id: state.human.id },
      },
    });
    expect(handoff.status()).toBe(200);
    expect(TaskResult.parse(await handoff.json()).task.state.status).toBe(
      'review-requested',
    );
  } finally {
    await agent.dispose();
  }

  const board = `${hub.origin}/?channel=${channel}&view=board`;
  const opened = `${hub.origin}/?channel=${channel}&task=${task.id}`;
  const screens = [
    { name: 'board on a desk', width: 1280, height: 800, url: board },
    { name: 'task on a desk', width: 1280, height: 800, url: opened },
    { name: 'task beside the board', width: 1194, height: 834, url: opened },
    { name: 'board on a tablet', width: 800, height: 1000, url: board },
    { name: 'task on a tablet', width: 800, height: 1000, url: opened },
    { name: 'board on a phone', width: 402, height: 874, url: board },
    { name: 'task on a phone', width: 402, height: 874, url: opened },
  ];
  for (const screen of screens) {
    await page.setViewportSize({ width: screen.width, height: screen.height });
    await page.goto(screen.url);
    await expect(
      screen.url === board
        ? page.getByRole('region', { name: '任务看板' })
        : taskPage(page, 'Review the release notes'),
    ).toBeVisible();
    if (screen.url === opened)
      await expect(page.getByRole('form', { name: '等你决定' })).toBeVisible();
    // Measured at rest: fonts in, no colour or size still on its way.
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        document
          .getAnimations()
          .filter((animation) => animation instanceof CSSTransition)
          .map((animation) => animation.finished),
      );
    });
    await page.screenshot({
      path: test.info().outputPath(`${screen.name}.png`),
    });
    expect(
      await page.evaluate(auditScreen, {
        textTokens,
        phone: screen.width <= 575,
      }),
      `${screen.name}, ${String(screen.width)} px`,
    ).toEqual([]);
  }
});
