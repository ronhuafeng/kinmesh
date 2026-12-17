import { z } from 'zod';
import { rawDatabase } from '../raw.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './fixture.js';
import {
  agentRow,
  openAgent,
  refreshNow,
  register,
  signIn,
  untilReady,
} from './ui.js';
import { snapshot } from './helpers.js';

// API identity spoofing and cross-team denials are server tests:
// tests/workspace.test.ts and tests/agents.test.ts.
/**
 * Proves the agent page shows what the agent was asked, in its own words,
 * that a request leads back to where it was asked, and that the page asks
 * it something in a channel it is in.
 */
test("an agent's page lists what it was asked, each leading to the conversation", async ({
  page,
  hub,
}) => {
  await signIn(page, hub);
  await register(page, 'Observer', 'assistant');
  await page.getByRole('link', { name: '聊天', exact: true }).click();
  const composer = page.getByRole('form', { name: '给团队发消息' });
  await composer
    .getByLabel('消息', { exact: true })
    .fill('@Observer please check the release notes');
  await composer.getByRole('button', { name: '发送消息' }).click();
  const agent = await openAgent(page, 'Observer');
  // Where it is, among what it reaches, as links to the channel.
  await expect(
    agent
      .getByRole('region', { name: '它能接触到', exact: true })
      .getByRole('link', { name: /^# / }),
  ).toBeVisible();
  const work = agent.getByRole('list', { name: '请求' });
  const asked = work.getByRole('link', {
    name: 'please check the release notes',
  });
  await expect(asked).toBeVisible();
  // Its own name goes without saying on its page.
  await expect(work).toContainText('离线，还没人接手');
  await expect(work).not.toContainText('Observer');
  await asked.click();
  await expect(
    page
      .getByRole('list', { name: '频道消息' })
      .getByText('please check the release notes'),
  ).toBeVisible();
  // Asked from its page: a channel it is in opens with its name typed.
  const again = await openAgent(page, 'Observer');
  await again.getByRole('button', { name: /^在 # .+ 问它$/ }).click();
  await expect(
    page
      .getByRole('form', { name: '给团队发消息' })
      .getByLabel('消息', { exact: true }),
  ).toHaveValue('@Observer ');
});

/**
 * Proves adding an agent never strands it: when joining the channel fails,
 * the agent's page still opens and offers to add it to the channel.
 */
test('an agent whose channel invite fails still opens, with the way into the channel', async ({
  page,
  hub,
}) => {
  await signIn(page, hub);
  let refuse = true;
  await page.route('**/participants/invite', (route) =>
    refuse ? route.fulfill({ status: 500, json: {} }) : route.continue(),
  );
  await page.getByRole('link', { name: '成员', exact: true }).click();
  await page
    .getByRole('region', { name: '成员', exact: true })
    .getByRole('button', { name: '添加智能体', exact: true })
    .click();
  const form = page.getByRole('form', { name: '智能体资料' });
  await form.getByLabel('智能体名称').fill('Ada');
  await form.getByLabel('角色', { exact: true }).selectOption('developer');
  await form.getByRole('button', { name: '添加智能体', exact: true }).click();
  const agent = page.getByRole('region', { name: 'Ada', exact: true });
  await expect(agent).toBeVisible();
  const join = agent.getByRole('button', { name: /^加入 # / });
  refuse = false;
  await join.click();
  await expect(join).toHaveCount(0);
});

/**
 * Proves the T3 step recovers: a failed read says so and is read again by
 * itself, and a sign-in under way is still there to finish after a reload.
 */
test('the T3 step says when it can’t read T3, recovers, and keeps a sign-in under way across a reload', async ({
  page,
  hub,
}) => {
  await signIn(page, hub);
  await register(page, 'Ada', 'developer');
  // MOCK T3's status only: first unreadable, then a sign-in under way.
  let unreadable = true;
  await page.route('**/api/teams/*/t3', (route) =>
    unreadable
      ? route.fulfill({ status: 500, json: {} })
      : route.fulfill({
          json: {
            connection: null,
            signIn: 'waiting',
            authorizationUrl: 'https://t3.example.com/authorize?state=x',
            pasteCallback: true,
            provisioned: false,
            revision: 'waiting',
          },
        }),
  );
  await page.route('**/api/teams/*/t3/local', (route) =>
    route.fulfill({ json: { endpoint: null } }),
  );
  await agentRow(page, 'Ada').click();
  const agent = page.getByRole('region', { name: 'Ada', exact: true });
  await expect(agent).toContainText('暂时读不到 T3 的状态');
  // Read again by itself once T3 answers, it shows the approval this
  // person started.
  unreadable = false;
  const approve = agent.getByRole('link', { name: '在 T3 中批准 ↗' });
  await expect(approve).toHaveAttribute(
    'href',
    'https://t3.example.com/authorize?state=x',
  );
  // The agent's page is open again by its address.
  await page.reload();
  await expect(
    page
      .getByRole('region', { name: 'Ada', exact: true })
      .getByRole('link', { name: '在 T3 中批准 ↗' }),
  ).toBeVisible();
});

/**
 * Proves an agent's name and role change in place on its page, and that
 * disabling it (a second press) keeps it out of the @ list until enabled.
 */
test('an agent is renamed, given another role, disabled and enabled from its page', async ({
  page,
  context,
  hub,
}) => {
  await signIn(page, hub);
  await register(page, 'Ada', 'developer');
  const ada = await openAgent(page, 'Ada');
  // The name is the page's title, typed where it is shown.
  const name = ada.getByLabel('名称');
  await name.fill('Ada Lovelace');
  await name.press('Enter');
  const about = page.getByRole('region', { name: 'Ada Lovelace', exact: true });
  await expect(about.getByLabel('名称')).toHaveValue('Ada Lovelace');
  await about.getByLabel('角色').selectOption('reviewer');
  await expect
    .poll(async () => {
      const state = await snapshot(context.request, hub.origin);
      return state.agents.find((a) => a.name === 'Ada Lovelace')?.role;
    })
    .toBe('reviewer');
  const disable = about.getByRole('button', { name: '停用智能体' });
  await disable.click();
  await about.getByRole('button', { name: /^确认停用：Ada Lovelace/ }).click();
  await expect(
    about.getByRole('button', { name: '重新启用智能体' }),
  ).toBeVisible();
  // Disabled, it isn't offered in the @ list.
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: '聊天', exact: true }).click();
  const field = page
    .getByRole('form', { name: '给团队发消息' })
    .getByLabel('消息', { exact: true });
  await field.pressSequentially('@Ada');
  await expect(page.getByRole('listbox', { name: '可提及的成员' })).toHaveCount(
    0,
  );
  await field.fill('');
  const again = await openAgent(page, 'Ada Lovelace');
  await again.getByRole('button', { name: '重新启用智能体' }).click();
  await expect(again.getByRole('button', { name: '停用智能体' })).toBeVisible();
});

test('a T3 on another computer: the person pastes the address its approval opened', async ({
  page,
  hub,
}) => {
  await signIn(page, hub);
  await register(page, 'Ada', 'developer');
  // MOCK T3 only, as a team-mode hub sees it: no local T3, approval by paste.
  let t3: 'none' | 'waiting' | 'operate' = 'none';
  const pasted: string[] = [];
  await page.route('**/api/teams/*/t3', (route) =>
    route.fulfill({
      json: {
        connection:
          t3 === 'operate'
            ? {
                endpoint: 'https://t3.example.com/mcp',
                environmentId: 'env-team',
                connectedAt: new Date().toISOString(),
                access: 'operate',
                ceiling: 'approval-required',
                expired: false,
              }
            : null,
        signIn: t3 === 'waiting' ? 'waiting' : null,
        pasteCallback: true,
        provisioned: false,
        revision: t3,
      },
    }),
  );
  await page.route('**/api/teams/*/t3/local', (route) =>
    route.fulfill({ json: { endpoint: null } }),
  );
  await page.route('**/api/teams/*/t3/connect', (route) => {
    t3 = 'waiting';
    return route.fulfill({
      json: { authorizationUrl: 'https://t3.example.com/authorize?state=x' },
    });
  });
  await page.route('**/api/teams/*/t3/callback', (route) => {
    const { url } = z
      .object({ url: z.string() })
      .parse(route.request().postDataJSON());
    pasted.push(url);
    if (!url.includes('state=x'))
      return route.fulfill({ status: 400, json: {} });
    t3 = 'operate';
    return route.fulfill({ status: 204 });
  });
  await page.route('**/api/teams/*/t3/providers', (route) =>
    route.fulfill({ json: { providers: [] } }),
  );
  await agentRow(page, 'Ada').click();
  const connectT3 = page
    .getByRole('region', { name: 'Ada', exact: true })
    .getByRole('region', { name: '配置' })
    .getByRole('group', { name: '连接 T3' });
  await connectT3
    .getByLabel('T3 的 MCP URL')
    .fill('https://t3.example.com/mcp');
  await connectT3.getByRole('button', { name: '连接 T3', exact: true }).click();
  // The pairing code comes from the T3 being connected, named by its address.
  await expect(connectT3).toContainText('在 t3.example.com 的 Settings');
  const address = connectT3.getByLabel('批准后的地址');
  await address.fill('http://127.0.0.1:49871/callback?state=y&code=c&iss=z');
  await connectT3.getByRole('button', { name: '完成' }).click();
  await expect(connectT3).toContainText('这不是这次批准打开的地址。');
  const right = 'http://127.0.0.1:49871/callback?state=x&code=c&iss=z';
  await address.fill(right);
  await connectT3.getByRole('button', { name: '完成' }).click();
  // Connected: the next step is choosing what Ada runs on.
  await expect(
    page.getByRole('form', { name: '选择 Ada 使用的模型' }),
  ).toBeVisible();
  expect(pasted.at(-1)).toBe(right);
});

test('connect T3 and an agent in two clicks: the hub keeps the credential and wakes the agent', async ({
  page,
  context,
  hub,
}) => {
  await signIn(page, hub);
  await register(page, 'Ada', 'developer');
  const state = await snapshot(context.request, hub.origin);
  const ada = state.agents[0];
  if (!ada) throw new Error('Local fixture unavailable');
  // MOCK T3 only: discovery, the sign-in and the model list. The rest is real.
  let t3: 'none' | 'waiting' | 'read' | 'operate' = 'none';
  await page.route('**/api/teams/*/t3', (route) =>
    route.fulfill({
      json: {
        connection:
          t3 === 'read' || t3 === 'operate'
            ? {
                endpoint: 'http://127.0.0.1:3773/mcp',
                environmentId: 'env-live',
                connectedAt: new Date().toISOString(),
                access: t3,
                // Approved with Full access once T3 lets Ada run.
                ceiling: t3 === 'operate' ? 'full-access' : null,
                expired: false,
              }
            : null,
        signIn: t3 === 'waiting' ? 'waiting' : null,
        pasteCallback: false,
        provisioned: false,
        revision: t3,
      },
    }),
  );
  await page.route('**/api/teams/*/t3/local', (route) =>
    route.fulfill({ json: { endpoint: 'http://127.0.0.1:3773/mcp' } }),
  );
  await page.route('**/api/teams/*/t3/connect', (route) => {
    t3 = 'waiting';
    return route.fulfill({
      json: { authorizationUrl: 'http://127.0.0.1:3773/authorize?state=x' },
    });
  });
  // T3 is out of reach the first time its models are asked for.
  let reachable = false;
  await page.route('**/api/teams/*/t3/providers', (route) =>
    reachable
      ? route.fulfill({
          json: {
            providers: [
              {
                id: 'cursor',
                driverKind: 'cursor',
                models: [],
                omitted: 0,
                launchMode: null,
                unavailable: ['Provider instance is disabled.'],
              },
              {
                id: 'isolated-ada',
                driverKind: 'codex',
                models: [
                  {
                    id: 'model-x',
                    options: [
                      {
                        id: 'reasoningEffort',
                        values: ['low', 'high'],
                        default: 'low',
                      },
                      { id: 'cyberAccessProgram', values: ['standard'] },
                    ],
                  },
                ],
                omitted: 0,
                launchMode: 'full-access',
                unavailable: [],
              },
            ],
          },
        })
      : route.fulfill({ status: 503, json: { error: 'unavailable' } }),
  );
  await agentRow(page, 'Ada').click();
  const setup = page
    .getByRole('region', { name: 'Ada', exact: true })
    .getByRole('region', { name: '配置' });
  // T3 on this Mac is found: no URL to look up, one button.
  const connectT3 = setup.getByRole('group', { name: '连接 T3' });
  await expect(connectT3).toContainText('T3 正在这台 Mac 上运行');
  await expect(connectT3.getByLabel('T3 的 MCP URL')).toHaveCount(0);
  await connectT3.getByRole('button', { name: '连接 T3', exact: true }).click();
  await expect(
    connectT3.getByRole('link', { name: '在 T3 中批准 ↗' }),
  ).toHaveAttribute('href', 'http://127.0.0.1:3773/authorize?state=x');
  await expect(connectT3).toContainText('配对码');
  await expect(connectT3).toContainText('监督（改动前先问人）');
  // On this Mac the approval comes straight back: nothing to paste.
  await expect(connectT3.getByLabel('批准后的地址')).toHaveCount(0);
  // Approved read-only by mistake: said plainly, before anyone waits.
  // The mocked hub cannot push, so the test reads again in its place.
  t3 = 'read';
  await refreshNow(page);
  const permission = setup.getByRole('group', {
    name: '允许 T3 运行',
  });
  await expect(permission).toContainText('选择运行方式');
  await permission
    .getByRole('button', { name: '连接 T3', exact: true })
    .click();
  // Approved with Full access; the hub records the connection.
  const sql = rawDatabase(hub.database);
  try {
    await sql
      .prepare(
        'INSERT INTO t3_connections (team_id, endpoint, environment_id, connected_at) VALUES (?, ?, ?, ?)',
      )
      .run(state.team.id, 'http://127.0.0.1:3773/mcp', 'env-live', Date.now());
  } finally {
    await sql.close();
  }
  t3 = 'operate';
  const adaPage = page.getByRole('region', { name: 'Ada', exact: true });
  const model = adaPage.getByLabel('模型', { exact: true });
  // Out of reach is said as such, not turned into typing model names.
  await expect(adaPage).toContainText('现在连不上 T3');
  await expect(model).toHaveCount(0);
  // Once T3 answers, reading again lists its models in the model row.
  reachable = true;
  await refreshNow(page);
  // Grouped by provider; one T3 can't run is listed with T3's own words,
  // and can't be chosen.
  await expect(model.locator('optgroup')).toHaveCount(2);
  await expect(model.locator('optgroup').first()).toHaveAttribute(
    'label',
    'cursor — Provider instance is disabled.',
  );
  // Choosing the model connects Ada at once.
  await model.selectOption('isolated-ada\nmodel-x');
  // The hub started its own worker for Ada; no file was edited.
  await untilReady(page);
  // Each option T3 reports for the model is a row named in words (a known
  // one in Chinese, any other split at its capitals), at T3's default; one
  // with a single value is that value.
  const effort = adaPage.getByLabel('推理强度', { exact: true });
  await expect(effort).toHaveValue('s:low');
  await expect(adaPage.getByText('Cyber access program')).toBeVisible();
  await expect(adaPage.getByText('standard')).toBeVisible();
  // A choice applies as it is made.
  await effort.selectOption('s:high');
  await expect(effort).toHaveValue('s:high');
  const mode = adaPage.getByLabel('交互方式', { exact: true });
  await mode.selectOption('plan');
  await expect(mode).toHaveValue('plan');
  await expect(model).toHaveValue('isolated-ada\nmodel-x');
  // How Ada runs is what the person chose in T3, said as what it means.
  await expect(
    page.getByRole('button', { name: /^权限\s*全部自动，不再询问$/ }),
  ).toBeVisible();
  // What Ada can use beyond answering, the team's GitHub among it.
  await expect(
    page.getByRole('region', { name: '它能接触到', exact: true }),
  ).toContainText('GitHub');
  const tokenFile = join(hub.state, 'managed', 'agents', ada.id + '.json');
  // File mode and saved preferences: tests/connect.test.ts.
  const { token } = z
    .object({ token: z.string() })
    .parse(JSON.parse(readFileSync(tokenFile, 'utf8')));
  expect(await page.content()).not.toContain(token);
});

/**
 * Proves running the worker by hand is three steps, lists only credentials
 * that work, and never shows a token twice.
 */
test('an operator runs the worker by hand: a credential, T3 access and the binding', async ({
  page,
  context,
  hub,
}) => {
  await signIn(page, hub);
  await register(page, 'Ada', 'developer');
  const state = await snapshot(context.request, hub.origin);
  const ada = state.agents[0];
  if (!ada) throw new Error('Local fixture unavailable');
  await agentRow(page, 'Ada').click();
  // Running the worker by hand opens beside the agent's page.
  await page
    .getByRole('region', { name: 'Ada', exact: true })
    .getByRole('button', { name: /^工作进程/ })
    .click();
  const setup = page.getByRole('region', {
    name: '工作进程',
    exact: true,
  });
  // A step is a row of the steps list; the credentials it lists are not.
  const step = (title: string) =>
    setup.locator('.setup-steps > li').filter({ hasText: title });
  // Kinmesh doesn't run it, so there is nothing to take over.
  await expect(setup.getByRole('button', { name: '改为自己运行' })).toHaveCount(
    0,
  );
  await expect(step('收件箱工作进程绑定')).toContainText('（待完成）');
  // IDs are typed as they are: a phone neither capitalises, corrects nor
  // marks them misspelt.
  for (const label of ['T3 环境 ID', '隔离的提供方 ID', '模型 ID']) {
    const id = setup.getByLabel(label);
    await expect(id).toHaveAttribute('autocapitalize', 'none');
    await expect(id).toHaveAttribute('autocorrect', 'off');
    await expect(id).toHaveAttribute('spellcheck', 'false');
  }
  await setup.getByLabel('T3 环境 ID').fill('env-primary');
  await setup.getByLabel('隔离的提供方 ID').fill('isolated-ada');
  await setup.getByLabel('模型 ID').fill('model-x');
  await setup.getByRole('button', { name: '保存偏好' }).click();
  await expect(step('收件箱工作进程绑定')).toContainText(
    '它在 T3 环境 env-primary 中用 model-x 运行',
  );
  await setup
    .getByRole('button', { name: '签发工作进程凭据', exact: true })
    .click();
  const shown = step('工作进程凭据').locator('.token-once code.reference');
  await expect(shown).toHaveText(/^kma_/);
  const token = await shown.innerText();
  await expect(step('工作进程凭据')).toContainText('（已完成）');
  // The credential is shown once: neither the API nor the page can repeat it.
  await setup.getByRole('button', { name: '我已保存' }).click();
  await expect(shown).toHaveCount(0);
  const grantsUrl = `${hub.origin}/api/teams/${state.team.id}/agents/${ada.id}/grants`;
  const listed = await (await context.request.get(grantsUrl)).text();
  expect(listed).not.toContain(token);
  expect(listed).not.toContain('"token"');
  expect(await page.content()).not.toContain(token);
  // Rotating replaces it: only the credential that works is listed.
  const credentials = setup.getByRole('list', { name: '凭据' });
  await credentials.getByRole('button', { name: '轮换' }).click();
  await expect(shown).toHaveText(/^kma_/);
  await expect(shown).not.toHaveText(token);
  await setup.getByRole('button', { name: '我已保存' }).click();
  await expect(credentials.getByRole('listitem')).toHaveCount(1);
  await expect(setup).not.toContainText('已吊销');
  // Revoking stops the worker that uses it: a second press says so.
  await credentials.getByRole('button', { name: '吊销' }).click();
  await credentials
    .getByRole('button', { name: /^确认吊销：用它的工作进程会停下/ })
    .click();
  await expect(step('工作进程凭据')).toContainText('（待完成）');
  await expect(
    setup.getByRole('button', { name: '签发工作进程凭据' }),
  ).toBeVisible();
  // The binding is generated for this agent and carries no secret.
  const snippet = step('收件箱工作进程绑定').locator('pre');
  await expect(snippet).toContainText(ada.id);
  await expect(snippet).toContainText('"isolatedProviderId": "isolated-ada"');
  await expect(snippet).not.toContainText('kma_');
});

test('AG-UI access revocation clears what the agent was asked while a transient outage keeps it', async ({
  page,
  context,
  hub,
}) => {
  await signIn(page, hub);
  await register(page, 'Revoker', 'assistant');
  const state = await snapshot(context.request, hub.origin);
  const agent = state.agents.find((a) => a.name === 'Revoker');
  if (!agent) throw new Error('Test agent missing');
  const asked = 'former authorized request';
  await page.getByRole('link', { name: '聊天', exact: true }).click();
  const composer = page.getByRole('form', { name: '给团队发消息' });
  await composer.getByLabel('消息', { exact: true }).fill('@Revoker ' + asked);
  await composer.getByRole('button', { name: '发送消息' }).click();
  const page_ = await openAgent(page, 'Revoker');
  const shown = page_.getByRole('link', { name: asked });
  await expect(shown).toBeVisible();

  await page.route('**/api/agui/**', async (route) => {
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: '{}',
    });
  });
  await refreshNow(page);
  await expect(
    page.getByText('现在无法加载活动，下次刷新时会再试。'),
  ).toBeVisible();
  await expect(shown).toBeVisible();

  await page.unroute('**/api/agui/**');
  let denied = 0;
  await page.route('**/api/agui/**', async (route) => {
    denied++;
    await route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: '{}',
    });
  });
  await refreshNow(page);
  await expect(
    page.getByText('你已无权查看这些活动。请重新登录。'),
  ).toBeVisible();
  await expect(shown).toHaveCount(0);
  expect(denied).toBeGreaterThan(0);
  expect(
    (
      await context.request.get(
        `${hub.origin}/api/agui/${state.team.id}/${agent.id}`,
      )
    ).status(),
  ).toBe(200);
});
