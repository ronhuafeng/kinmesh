import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { spaceServer } from '../deploy/t3/space.js';
import { createApp } from '../src/server/app.js';
import type { Config } from '../src/server/config.js';
import { TEAM_MCP_GRANT } from '../src/server/connect.js';
import {
  feishuKeyFile,
  managedDirectory,
  readFeishuKey,
} from '../src/runtime/managed.js';
import { agentFixture } from './agent-helpers.js';
import { standInFeishu } from './feishu.js';
import { rawDatabase } from './raw.js';

const TEAM_MCP = 'http://127.0.0.1:3001/mcp';
/** The Team MCP credential an agent's Codex home holds. */
const credentialIn = (home: string) =>
  /Authorization = "Bearer ([^"]+)"/.exec(
    readFileSync(join(home, 'config.toml'), 'utf8'),
  )?.[1] ?? null;
/** The key an agent's Codex home signs its Feishu requests with. */
const keyIn = (home: string) =>
  /^LARKSUITE_CLI_PROXY_KEY = "([^"]+)"$/m.exec(
    readFileSync(join(home, 'config.toml'), 'utf8'),
  )?.[1] ?? null;

/**
 * An agent's team app with the provisioner beside T3 writing Codex homes,
 * configured as `overrides` says: a person signed in, T3 connected.
 */
async function codexFixture(overrides: Partial<Config>) {
  const f = await agentFixture();
  const dir = mkdtempSync(join(tmpdir(), 'kinmesh-codex-'));
  const tokenFile = join(dir, 'space-token');
  writeFileSync(tokenFile, 'space-secret\n', { mode: 0o600 });
  mkdirSync(join(dir, 'space'));
  const provisioner = spaceServer({
    space: join(dir, 'space'),
    token: 'space-secret',
    t3: 'unused',
    agents: join(dir, 'agents'),
    codexAuth: null,
  });
  provisioner.listen(0, '127.0.0.1');
  await once(provisioner, 'listening');
  const address = provisioner.address();
  assert.ok(address !== null && typeof address === 'object');
  const app = await createApp(
    {
      ...f.config,
      space: {
        endpoint: `http://127.0.0.1:${String(address.port)}`,
        tokenFile,
      },
      ...overrides,
    },
    f.store,
    undefined,
    undefined,
    { ensureWorker: () => Promise.resolve() },
    { feishu: standInFeishu },
  );
  const agentPath = `/api/teams/${f.teamId}/agents/${f.agent.id}`;
  const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
    app.inject({
      method,
      url,
      cookies: f.cookies,
      ...(payload ? { payload } : {}),
    });
  await f.store.t3Connections.saveConnection(
    f.principal,
    f.teamId,
    'https://t3.test/mcp',
    'env-live',
  );
  return {
    ...f,
    provisioner,
    agentPath,
    call,
    connect: () =>
      call('POST', agentPath + '/connect', {
        providerId: 'kinmesh_ada',
        modelId: 'gpt-test',
      }),
    /** The agent's Codex home beside T3. */
    home: join(dir, 'agents', f.agent.id, 'codex'),
    /** The hub's private directory, where it keeps the agent's key. */
    managed: managedDirectory(f.config.state),
    async close() {
      provisioner.close();
      await app.close();
      await f.dispose();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Proves an agent connected from the workspace gets its Codex home beside
 * T3 written through the provisioner, so nobody copies a credential: the
 * home holds a Team MCP credential that acts as the agent and the key its
 * Feishu requests are signed with, which the hub keeps privately too, never
 * shown to the browser; connecting again replaces the credential and
 * revokes the old one but keeps the key, which a Codex already running
 * still signs with; once disconnected, which forgets the key, connecting
 * gives a new one; the hub renews the credential like the worker's; when
 * the home cannot be written, no new credential is left behind and the hub
 * keeps knowing the key the home still holds; disconnecting revokes the
 * credential and forgets the key.
 */
await test('connecting an agent writes its Codex home beside T3, with a credential and a key only the home and the hub hold', async () => {
  const f = await codexFixture({ teamMcpUrl: TEAM_MCP });
  const raw = rawDatabase(f.dbPath);
  const actsAs = async (token: string | null) => {
    assert.ok(token);
    const p = await f.store.agents.resolveToken(token);
    return p.kind === 'agent' ? p.agentId : null;
  };
  const keyFile = feishuKeyFile(f.managed, f.agent.id);
  try {
    // Where its home is, for its T3 provider, before anything is written.
    const asked = await f.call('GET', f.agentPath + '/codex');
    assert.equal(asked.statusCode, 200);
    assert.deepEqual(asked.json(), { home: f.home });
    assert.equal(existsSync(keyFile), false);
    const first = await f.connect();
    assert.equal(first.statusCode, 200);
    assert.doesNotMatch(first.body, /kma_/);
    const firstToken = credentialIn(f.home);
    assert.equal(await actsAs(firstToken), f.agent.id);
    const config = readFileSync(join(f.home, 'config.toml'), 'utf8');
    assert.match(config, new RegExp(`^url = "${TEAM_MCP}"$`, 'm'));
    // lark-cli signs with the key the hub keeps, and sends to the hub.
    const firstKey = keyIn(f.home);
    assert.ok(firstKey);
    assert.equal(readFeishuKey(f.managed, f.agent.id), firstKey);
    assert.equal(statSync(keyFile).mode & 0o777, 0o600);
    assert.ok(!first.body.includes(firstKey));
    assert.match(
      config,
      new RegExp(
        `^LARKSUITE_CLI_AUTH_PROXY = "${f.config.larkProxy ?? ''}"$`,
        'm',
      ),
    );
    assert.match(
      config,
      new RegExp(`^LARKSUITE_CLI_APP_ID = "${f.config.feishu.appId}"$`, 'm'),
    );
    // Connecting again: a new credential, and the old one no longer works;
    // the key stays, in the home and in the hub.
    assert.equal((await f.connect()).statusCode, 200);
    const againToken = credentialIn(f.home);
    assert.notEqual(againToken, firstToken);
    assert.equal(await actsAs(againToken), f.agent.id);
    await assert.rejects(actsAs(firstToken));
    assert.equal(keyIn(f.home), firstKey);
    assert.equal(readFeishuKey(f.managed, f.agent.id), firstKey);
    // Once disconnected, which forgets the key, connecting gives a new one.
    assert.equal(
      (await f.call('POST', f.agentPath + '/disconnect')).statusCode,
      204,
    );
    assert.equal(existsSync(keyFile), false);
    await assert.rejects(actsAs(againToken));
    assert.equal((await f.connect()).statusCode, 200);
    const secondToken = credentialIn(f.home);
    assert.equal(await actsAs(secondToken), f.agent.id);
    const secondKey = keyIn(f.home);
    assert.ok(secondKey);
    assert.notEqual(secondKey, firstKey);
    assert.equal(readFeishuKey(f.managed, f.agent.id), secondKey);
    // The hub renews it while it serves the agent, as it does the worker's.
    const Grants = z.object({
      grants: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
          revokedAt: z.string().nullable(),
        }),
      ),
    });
    const live = async () =>
      Grants.parse(
        (await f.call('GET', f.agentPath + '/grants')).json(),
      ).grants.filter(
        (g) => g.label === TEAM_MCP_GRANT.label && g.revokedAt === null,
      );
    const [kept] = await live();
    assert.ok(kept);
    assert.equal((await live()).length, 1);
    await raw
      .prepare('UPDATE agent_grants SET expires_at = ? WHERE id = ?')
      .run(new Date(Date.now() + 86_400_000).toISOString(), kept.id);
    assert.equal(
      await f.store.managed.renewWorkerGrants(TEAM_MCP_GRANT.lifetimeSeconds),
      1,
    );
    // Without the provisioner, connecting says so, keeps no new credential,
    // and the hub still knows the key the home holds.
    f.provisioner.close();
    const unwritten = await f.connect();
    assert.equal(unwritten.statusCode, 503);
    assert.deepEqual(
      (await live()).map((g) => g.id),
      [kept.id],
    );
    assert.equal(keyIn(f.home), secondKey);
    assert.equal(readFeishuKey(f.managed, f.agent.id), secondKey);
    // Disconnecting revokes the credential and forgets the key.
    assert.equal(
      (await f.call('POST', f.agentPath + '/disconnect')).statusCode,
      204,
    );
    await assert.rejects(actsAs(secondToken));
    assert.deepEqual(await live(), []);
    assert.equal(existsSync(keyFile), false);
  } finally {
    await raw.close();
    await f.close();
  }
});

/**
 * Proves a deployment that serves no Team MCP still gives agents Feishu: the
 * home is written with lark-cli's settings alone and no Team MCP credential
 * is issued; and with neither, there is no Codex home to ask for.
 */
await test('without Team MCP, an agent’s Codex home holds Feishu alone; with neither, there is none', async () => {
  const f = await codexFixture({ teamMcpUrl: null });
  try {
    assert.ok(f.config.larkProxy);
    assert.equal((await f.call('GET', f.agentPath + '/codex')).statusCode, 200);
    assert.equal((await f.connect()).statusCode, 200);
    const config = readFileSync(join(f.home, 'config.toml'), 'utf8');
    assert.doesNotMatch(config, /mcp_servers|Bearer/);
    const key = keyIn(f.home);
    assert.ok(key);
    assert.equal(readFeishuKey(f.managed, f.agent.id), key);
    assert.deepEqual(
      (await f.store.agents.grants(f.principal, f.teamId, f.agent.id)).filter(
        (g) => g.label === TEAM_MCP_GRANT.label,
      ),
      [],
    );
  } finally {
    await f.close();
  }
  const none = await codexFixture({ teamMcpUrl: null, larkProxy: null });
  try {
    assert.equal(
      (await none.call('GET', none.agentPath + '/codex')).statusCode,
      409,
    );
    assert.equal((await none.connect()).statusCode, 200);
    assert.equal(existsSync(none.home), false);
    assert.equal(readFeishuKey(none.managed, none.agent.id), null);
  } finally {
    await none.close();
  }
});
