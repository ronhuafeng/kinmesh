import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { ExecutionFailure } from '../src/domain/execution.js';
import { T3Backend, stepLine } from '../src/adapters/t3/backend.js';
import {
  Capabilities,
  ValidatedTools,
  ToolList,
} from '../src/adapters/t3/contracts.js';
import { offer } from '../src/adapters/t3/providers.js';
import {
  backendFixture,
  MockWire,
  captured,
  launch,
  intent,
  reference,
  options,
  mockRead,
  launched,
} from './t3-helpers.js';
function failure(kind: string) {
  return (error: unknown) =>
    error instanceof ExecutionFailure && error.kind === kind;
}

await test('MOCK: captured v0.1.5 schemas validate inputs and nested authoritative run state', async () => {
  const f = await backendFixture();
  try {
    const result = await f.backend.launch(launch, intent);
    assert.equal(result.kind, 'known');
    const observed = await f.backend.read(reference);
    assert.equal(observed.state, 'succeeded');
    assert.equal(observed.backendStatus, 'completed');
    assert.equal(observed.acceptance, 'not-evaluated');
    const call = f.wire.calls.find((c) => c.name === 't3_thread_launch');
    assert.ok(call);
    assert.equal(call.args.scratch, true);
    assert.equal(call.args.projectId, undefined);
    assert.ok(typeof call.args.clientRequestId === 'string');
  } finally {
    await f.dispose();
  }
});
await test('MOCK: explicit project selection is not replaced by linked environmentId', async () => {
  const f = await backendFixture();
  try {
    await f.backend.launch(
      { ...launch, target: { kind: 'project', projectId: 'project-fixture' } },
      intent,
    );
    const call = f.wire.calls.find((c) => c.name === 't3_thread_launch');
    assert.ok(call);
    assert.equal(call.args.projectId, 'project-fixture');
    assert.equal(call.args.scratch, undefined);
    assert.equal(call.args.environmentId, undefined);
  } finally {
    await f.dispose();
  }
});
await test('MOCK: versions below 0.1.5 and missing idempotency support fail before mutation', async () => {
  const f = await backendFixture();
  try {
    const at = (serverVersion: string) => ({
      ...z.record(z.string(), z.unknown()).parse(captured.t3_environment_read),
      serverVersion,
    });
    for (const old of ['0.1.4', '0.0.9', '0.1.5-rc.1', 'v0.1.6']) {
      f.wire.values.t3_environment_read = at(old);
      await assert.rejects(
        T3Backend.connect(f.wire, f.store.operations, options),
        failure('incompatible'),
        old,
      );
    }
    // Newer releases connect; each call is still held to the advertised schemas.
    for (const newer of ['0.1.6', '0.2.0', '1.0.0']) {
      f.wire.values.t3_environment_read = at(newer);
      await T3Backend.connect(f.wire, f.store.operations, options);
    }
    f.wire.values.t3_environment_read = captured.t3_environment_read;
    for (const name of [
      't3_thread_launch',
      't3_thread_send',
      't3_thread_interrupt',
    ]) {
      const list = ToolList.parse(structuredClone(new MockWire().listValue));
      const tool = list.tools.find((t) => t.name === name);
      assert.ok(tool);
      const properties = z
        .object({ properties: z.record(z.string(), z.unknown()) })
        .parse(tool.inputSchema).properties;
      delete properties.clientRequestId;
      tool.inputSchema.properties = properties;
      f.wire.listValue = list;
      await assert.rejects(
        T3Backend.connect(f.wire, f.store.operations, options),
        failure('incompatible'),
      );
    }
    assert.equal(
      f.wire.calls.filter((c) => c.name === 't3_thread_launch').length,
      0,
    );
  } finally {
    await f.dispose();
  }
});
await test('MOCK: model/provider and runtime ceilings are checked; tool visibility is not privilege', async () => {
  const f = await backendFixture();
  try {
    await assert.rejects(
      f.backend.launch({ ...launch, mode: 'full-access' }, intent),
      failure('permission'),
    );
    await assert.rejects(
      f.backend.launch(
        { ...launch, model: { providerId: 'unknown', modelId: 'anything' } },
        intent,
      ),
      failure('incompatible'),
    );
    const reader = await T3Backend.connect(f.wire, f.store.operations, {
      ...options,
      scopes: ['orchestration:read'],
    });
    await assert.rejects(reader.launch(launch, intent), failure('permission'));
  } finally {
    await f.dispose();
  }
});
/**
 * Proves the adapter reads what T3's advertised schemas allow: a field T3
 * may send as null is not a reason to refuse the connection or a read.
 */
await test('MOCK: a provider without runtime modes and a thread without a link, both null, are read', async () => {
  const f = await backendFixture();
  try {
    const capabilities = z
      .object({ providers: z.array(z.record(z.string(), z.unknown())) })
      .loose()
      .parse(structuredClone(captured.orchestrator_capabilities));
    f.wire.values.orchestrator_capabilities = {
      ...capabilities,
      providers: capabilities.providers.map((p) => ({
        ...p,
        runtimeModes: null,
      })),
    };
    const read = mockRead();
    f.wire.values.t3_thread_read = {
      ...read,
      thread: { ...read.thread, link: null },
    };
    const backend = await T3Backend.connect(
      f.wire,
      f.store.operations,
      options,
    );
    // A provider T3 names no modes for runs in the mode Kinmesh asks.
    assert.equal((await backend.launch(launch, intent)).kind, 'known');
    assert.equal((await backend.read(reference)).state, 'succeeded');
  } finally {
    await f.dispose();
  }
});
await test('MOCK: only typed native capability denial or explicit HTTP auth status is denial evidence', async () => {
  const wire = new MockWire();
  const tools = new ValidatedTools(wire, await wire.list());
  wire.handler = () => Promise.resolve(captured['native-denial']);
  await assert.rejects(
    tools.call('t3_thread_read', { threadId: reference.threadId }),
    failure('permission'),
  );
  wire.handler = () =>
    Promise.reject(new Error('generic network permission-ish message'));
  await assert.rejects(
    tools.call('t3_thread_read', { threadId: reference.threadId }),
    failure('unavailable'),
  );
  wire.handler = () =>
    Promise.reject(Object.assign(new Error('HTTP fixture'), { code: 401 }));
  await assert.rejects(
    tools.call('t3_thread_read', { threadId: reference.threadId }),
    failure('authentication'),
  );
  wire.handler = () =>
    Promise.reject(Object.assign(new Error('HTTP fixture'), { code: 403 }));
  await assert.rejects(
    tools.call('t3_thread_read', { threadId: reference.threadId }),
    failure('permission'),
  );
});
await test('MOCK: malformed nested responses are rejected, not mistaken for completion', async () => {
  const f = await backendFixture();
  try {
    f.wire.values.t3_thread_read = {
      status: 'completed',
      runId: reference.runId,
    };
    await assert.rejects(f.backend.read(reference), failure('unreadable'));
    const tools = new ValidatedTools(f.wire, await f.wire.list());
    const before = f.wire.calls.length;
    await assert.rejects(
      tools.call('t3_thread_read', {}),
      failure('invalid-input'),
    );
    assert.equal(f.wire.calls.length, before);
  } finally {
    await f.dispose();
  }
});
await test('MOCK: wait timeout is not terminal; waiting remains nonterminal', async () => {
  const f = await backendFixture();
  try {
    f.wire.values.t3_thread_wait = {
      threadId: reference.threadId,
      runId: reference.runId,
      status: 'completed',
      timedOut: true,
    };
    assert.equal((await f.backend.wait(reference, 1)).kind, 'timeout');
    f.wire.values.t3_thread_wait = {
      threadId: reference.threadId,
      runId: reference.runId,
      status: 'waiting',
      timedOut: false,
    };
    f.wire.values.t3_thread_read = mockRead('waiting');
    const result = await f.backend.wait(reference, 100);
    assert.equal(result.kind, 'observed');
    {
      assert.equal(result.observation.state, 'waiting');
      assert.equal(result.observation.terminal, false);
    }
  } finally {
    await f.dispose();
  }
});
await test('MOCK: interrupt_requested requires authoritative terminal reconciliation', async () => {
  const f = await backendFixture();
  try {
    f.wire.values.t3_thread_read = mockRead('running');
    const stopped = await f.backend.stop(reference, intent);
    assert.equal(stopped.kind, 'requested');
    assert.equal(stopped.observation.terminal, false);
    f.wire.values.t3_thread_read = mockRead('interrupted');
    assert.equal((await f.backend.read(reference)).state, 'stopped');
    assert.equal((await f.backend.read(reference)).terminal, true);
  } finally {
    await f.dispose();
  }
});
await test('MOCK: run-specific reads do not substitute latest thread status for an unknown run', async () => {
  const f = await backendFixture();
  try {
    assert.equal(
      (await f.backend.read({ ...reference, runId: 'not-in-window' })).state,
      'uncertain',
    );
    assert.equal(
      (await f.backend.read({ ...reference, runId: 'not-in-window' })).terminal,
      false,
    );
    const data = mockRead('running');
    data.recentRuns.push({
      ...data.recentRuns[0],
      runId: launched.runId,
      status: 'completed',
    });
    const newest = data.recentRuns[0];
    assert.ok(newest);
    data.recentRuns[0] = { ...newest, runId: 'newer-run' };
    f.wire.values.t3_thread_read = data;
    assert.equal((await f.backend.read(reference)).state, 'succeeded');
  } finally {
    await f.dispose();
  }
});
await test('MOCK: endpoint identities and response thread/run mismatches fail closed', async () => {
  const f = await backendFixture();
  try {
    await assert.rejects(
      T3Backend.connect(f.wire, f.store.operations, {
        ...options,
        expectedEnvironmentId: 'other',
      }),
      failure('incompatible'),
    );
    await assert.rejects(
      f.backend.read({ ...reference, environmentId: 'other' }),
      failure('invalid-input'),
    );
    f.wire.values.t3_thread_wait = {
      threadId: 'other',
      runId: reference.runId,
      status: 'completed',
      timedOut: false,
    };
    await assert.rejects(f.backend.wait(reference, 1), failure('incompatible'));
  } finally {
    await f.dispose();
  }
});
/**
 * Proves choosing an agent's runtime hides nothing T3 offers: each model's
 * options with T3's defaults, the count of models left out of the short
 * list, and a provider T3 can't run now, with T3's reason.
 */
await test('MOCK: the runtime choice keeps every option, the omitted count and unavailable providers', () => {
  const capabilities = Capabilities.parse(
    structuredClone(captured.orchestrator_capabilities),
  );
  const [codex] = capabilities.providers;
  assert.ok(codex);
  const offered = offer({
    ...capabilities,
    providers: [
      codex,
      {
        ...codex,
        providerInstanceId: 'claudeAgent',
        driverKind: 'claudeAgent',
        constraints: ['Provider instance is disabled.'],
      },
    ],
  });
  const [first, disabled] = offered.providers;
  assert.ok(first && disabled);
  assert.equal(first.omitted, 5);
  assert.equal(first.launchMode, 'approval-required');
  assert.deepEqual(first.unavailable, []);
  assert.deepEqual(first.models[0]?.options[0], {
    id: 'fixture-id-2',
    values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    default: 'low',
  });
  assert.deepEqual(disabled.unavailable, ['Provider instance is disabled.']);
  assert.equal(disabled.models.length, codex.models.length);
});

await test('a run’s step is one line: a tool call is its name, a command its first line', () => {
  assert.equal(
    stepLine(
      '{"toolName":"kinmesh.team_task_progress","input":{"channelId":"c","note":"cut sho',
    ),
    'kinmesh.team_task_progress',
  );
  assert.equal(stepLine('$ npm test\nok'), 'npm test');
  assert.equal(stepLine('{\n  "a": 1\n}'), '{ "a": 1 }');
  assert.equal(stepLine(null), '');
});
