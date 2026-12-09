import { test } from '@playwright/test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { rawDatabase, type RawDatabase } from '../raw.js';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Native, Executor, models, roles } from './native.js';
import { Hub } from './hub.js';
import {
  Activity,
  approvalCandidates,
  completedCalls,
  reviewProof,
  identityLinks,
} from './proof.js';
import { readActivity } from './activity.js';
import { threadLink } from '../../src/workspace/links.js';
import { NativeObservation } from '../../src/workspace/contracts.js';
import { requireLiveDispatch } from './safety.js';
import { until, ready } from './processes.js';
import { SdkWire } from '../../src/adapters/t3/sdk.js';
import { T3Backend } from '../../src/adapters/t3/backend.js';
import { authority, type Credential } from '../../src/adapters/t3/oauth.js';
import {
  type ValidatedTools,
  Capabilities,
} from '../../src/adapters/t3/contracts.js';
import { liveTools } from '../../scripts/t3-live-tools.js';
import {
  Reference,
  ExecutionFailure,
  type Observation,
} from '../../src/domain/execution.js';
import { openStore, type Store } from '../../src/persistence/store.js';
import { FrozenLaunch } from '../../src/domain/inbox.js';
import { assistantResult } from '../../src/inbox/worker.js';

const rowSchema = z.object({
  id: z.string(),
  event_id: z.string(),
  agent_id: z.string(),
  state: z.string(),
  generation: z.number(),
  lease_until: z.number(),
  claim_token: z.string().nullable(),
  reference: z.string().nullable(),
  launch: z.string().nullable(),
  result_message_id: z.string().nullable(),
});
const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const grants = z.object({
  result: z.object({
    ok: z.boolean(),
    error: z.object({ code: z.string() }).optional(),
  }),
});

/** The stages, in order. A dispatch may stop after any of them. */
const STAGES = [
  'native-bootstrap',
  'workspace-onboarding',
  'native-provider-configuration',
  'native-read-only-oauth',
  'native-capability-preflight',
  'workspace-oauth-models-and-managed-worker',
  'first-workflow-and-worker-crash',
  'repeated-human-source',
  'agent-human-boundary',
  't3-outage-and-human-rework',
  'second-collaboration-cycle',
  'rework-artifact-and-independent-review',
  'hub-restart',
  'human-acceptance',
  'real-native-workspace',
  'cross-channel-authority',
  'grant-revocation',
] as const;
type Stage = (typeof STAGES)[number];
/** The run stopped where its dispatch asked: what came after was not run. */
class Stopped extends Error {}

test('complete real two-agent workflow, Human rework/acceptance, recovery and authority', async () => {
  requireLiveDispatch();
  process.umask(0o077);
  const executor = Executor.parse(process.env.KINMESH_LIVE_EXECUTOR);
  // Checked before anything runs, so a misspelt stage costs nothing.
  const asked = process.env.KINMESH_LIVE_THROUGH;
  const through = asked ? z.enum(STAGES).parse(asked) : undefined;
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kinmesh-live-')));
  const native = new Native(root, executor);
  const hub = new Hub(root, native);
  let db: RawDatabase | undefined;
  let store: Store | undefined;
  let wire: SdkWire | undefined;
  let backend: T3Backend | undefined;
  let tools: ValidatedTools | undefined;
  let stage: Stage | 'prepare' = 'prepare';
  const enter = (next: Stage) => {
    if (stage === through) throw new Stopped();
    stage = next;
    hub.stage = next;
    console.info('LIVE_PHASE ' + next);
  };
  const evidence: Record<string, unknown> = {
    sourceCommit:
      process.env.GITHUB_SHA ??
      execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    workingTreeDirty:
      execFileSync('git', ['status', '--porcelain'], {
        encoding: 'utf8',
      }).trim().length > 0,
    releaseEvidence: process.env.GITHUB_ACTIONS === 'true',
    executor,
    t3Version: '0.1.5',
    providerVersion: executor === 'codex' ? '0.166.0' : '1.0.70',
    model: models[executor],
    scenario: 'complete-two-cycle-collaboration',
    simulatedHuman: true,
    realT3: true,
    realProvider: true,
    transport: 'official OAuth MCP',
    result: 'FAIL',
    plannedNativeRuns: 4,
    checks: {},
  };
  const checks: Record<string, boolean> = {};
  evidence.checks = checks;
  evidence.hubTraffic = hub.traffic;
  const rows = async () => {
    if (!db) throw new Error('DATABASE_REQUIRED');
    return z
      .array(rowSchema)
      .parse(
        await db
          .prepare('select *from agent_inbox where task_id=? order by position')
          .all(hub.taskId),
      );
  };
  async function connectRead(credential: Credential) {
    if (!store) throw new Error('STORE_REQUIRED');
    await wire?.close();
    wire = new SdkWire(credential);
    backend = await T3Backend.connect(wire, store.operations, {
      endpoint: native.endpoint,
      expectedEnvironmentId: credential.environmentId,
      authority: authority(credential),
      scopes: credential.tokens.scope?.split(' ') ?? [],
    });
    tools = await liveTools(wire);
  }
  async function activityFor(ref: Reference): Promise<Activity> {
    if (!tools) throw new Error('NATIVE_AUDIT_REQUIRED');
    const client = tools;
    return readActivity(
      (input) =>
        client.call('t3_thread_read', input, AbortSignal.timeout(15000)),
      ref.threadId,
    );
  }
  const reviewWitnesses = new Set<string>();
  async function auditNative() {
    if (!backend || !db) throw new Error('AUDIT_NOT_READY');
    const results = [];
    const runIds = new Set<string>();
    const requestIds = new Set<string>();
    for (const row of await rows()) {
      assert.equal(row.state, 'acked');
      const binding = z
        .object({ grant_id: z.string(), provider_id: z.string() })
        .parse(
          await db
            .prepare(
              'select grant_id,provider_id from managed_bindings where agent_id=? and team_id=?',
            )
            .get(row.agent_id, hub.teamId),
        );
      const frozen = FrozenLaunch.parse(
        JSON.parse(row.launch ?? 'null') as unknown,
      );
      assert.equal(frozen.grantId, binding.grant_id);
      assert.equal(frozen.input.model.providerId, binding.provider_id);
      const ref = Reference.parse(
        JSON.parse(row.reference ?? 'null') as unknown,
      );
      const role = roles.find((r) => hub.agent(r).profile.id === row.agent_id);
      assert.ok(role);
      assert.ok(ref.runId);
      assert.ok(!runIds.has(ref.runId));
      runIds.add(ref.runId);
      const activity = await activityFor(ref);
      const successfulCalls = completedCalls(activity, ref.runId);
      for (const name of [
        'team_task_get',
        'team_tasks_history',
        'team_messages_send',
        role === 'developer' ? 'team_task_handoff' : 'team_task_review',
      ]) {
        assert.ok(
          successfulCalls.some(
            (call) =>
              call.name === name && call.input.channelId === hub.channelId,
          ),
        );
      }
      assert.ok(
        successfulCalls.some(
          (call) =>
            ['team_messages_read', 'team_message_get'].includes(call.name) &&
            call.input.channelId === hub.channelId,
        ),
      );
      const decisionIndex = successfulCalls.findIndex(
        (call) =>
          call.name ===
            (role === 'developer' ? 'team_task_handoff' : 'team_task_review') &&
          call.input.taskId === hub.taskId &&
          call.input.channelId === hub.channelId,
      );
      assert.ok(decisionIndex >= 0);
      const beforeDecision = successfulCalls.slice(0, decisionIndex);
      for (const name of ['team_task_get', 'team_tasks_history'])
        assert.ok(
          beforeDecision.some(
            (call) =>
              call.name === name &&
              call.input.taskId === hub.taskId &&
              call.input.channelId === hub.channelId,
          ),
        );
      if (role === 'reviewer')
        assert.ok(
          reviewWitnesses.has(ref.runId),
          'REVIEW_PREAPPROVAL_WITNESS_MISSING',
        );
      const publications = successfulCalls.filter(
        (call) => call.name === 'team_messages_send',
      );
      const actionIds = new Map<string, string>();
      const publishedIds = new Set<string>();
      for (const publication of publications) {
        const id = z.object({ id: z.string() }).parse(publication.data).id;
        const action = JSON.stringify({
          channelId: publication.input.channelId,
          body: publication.input.body,
          mentions: publication.input.mentions,
          topicId: publication.input.topicId,
          sourceMessageId: publication.input.sourceMessageId,
          sourceEventId: publication.input.sourceEventId,
        });
        assert.ok(
          !actionIds.has(action) || actionIds.get(action) === id,
          'DUPLICATE_NATIVE_PUBLICATION',
        );
        actionIds.set(action, id);
        publishedIds.add(id);
      }
      const storedPublications = z
        .array(z.object({ id: z.string() }))
        .parse(
          await db
            .prepare(
              "select id from messages where source_event_id=? and (author::jsonb ->> 'agentId')=? and id<>?",
            )
            .all(row.event_id, row.agent_id, row.result_message_id),
        );
      assert.deepEqual(
        new Set(storedPublications.map((message) => message.id)),
        publishedIds,
      );
      const observed: Observation = await backend.read(ref);
      assert.equal(observed.state, 'succeeded');
      assert.equal(observed.model.providerId, native.provider(role));
      assert.equal(observed.model.modelId, models[executor]);
      const actual = await assistantResult(
        backend,
        ref,
        observed.model,
        AbortSignal.timeout(30_000),
      );
      assert.equal(actual.kind, 'result');
      const saved = z
        .array(
          z.object({
            result: z.string(),
            message_id: z.string(),
            correlation_id: z.string(),
            task_link_id: z.string(),
          }),
        )
        .parse(
          await db
            .prepare('select *from inbox_results where delivery_id=?')
            .all(row.id),
        );
      assert.equal(saved.length, 1);
      const savedResult = saved[0];
      assert.ok(savedResult);
      assert.deepEqual(
        JSON.parse(savedResult.result) as unknown,
        actual.result,
      );
      const message = z
        .object({
          author: z.string(),
          source_event_id: z.string(),
          body: z.string(),
        })
        .parse(
          await db
            .prepare('select *from messages where id=?')
            .get(savedResult.message_id),
        );
      assert.equal(
        z
          .object({ agentId: z.string() })
          .parse(JSON.parse(message.author) as unknown).agentId,
        row.agent_id,
      );
      assert.equal(message.source_event_id, row.event_id);
      assert.ok(message.body.includes(actual.result.text));
      const op = z
        .object({
          phase: z.string(),
          request_id: z.string(),
          reference: z.string(),
        })
        .parse(
          await db
            .prepare('select *from execution_operations where operation_key=?')
            .get('inbox:' + row.id),
        );
      assert.equal(op.phase, 'known');
      assert.ok(!requestIds.has(op.request_id));
      requestIds.add(op.request_id);
      assert.deepEqual(JSON.parse(op.reference) as unknown, ref);
      identityLinks(
        await db
          .prepare('select *from agent_correlations where id=?')
          .get(savedResult.correlation_id),
        await db
          .prepare('select *from task_executions where id=?')
          .get(savedResult.task_link_id),
        {
          teamId: hub.teamId,
          agentId: row.agent_id,
          taskId: hub.taskId,
          reference: ref,
        },
      );
      results.push({
        role,
        eventDigest: hash(row.event_id),
        deliveryDigest: hash(row.id),
        runDigest: hash(JSON.stringify(ref)),
        requestDigest: hash(op.request_id),
        assistantDigest: hash(actual.result.text),
        nativeState: observed.state,
      });
    }
    evidence.executions = results;
    evidence.nativeRunCount = results.length;
    checks.nativeItemJournalAuthorSourceAndTaskMatch = true;
    checks.actualRoleToolCallsAndReviewerArtifactReads = true;
    checks.actualRunsUseWorkspaceManagedGrants = true;
  }
  async function approve(row: z.infer<typeof rowSchema>) {
    if (!tools || !row.reference || !native.page) return;
    native.assertOwnedServer();
    const ref = Reference.parse(JSON.parse(row.reference) as unknown);
    assert.ok(ref.runId);
    const activity = await activityFor(ref);
    if (!activity.thread.pendingRequestCount) return;
    assert.equal(activity.thread.activeRunId, ref.runId);
    assert.equal(activity.thread.latestRunId, ref.runId);
    const role = roles.find(
      (role) => hub.agent(role).profile.id === row.agent_id,
    );
    assert.ok(role);
    const { requests: pending, calls } = approvalCandidates(
      activity,
      ref.runId,
      activity.thread.pendingRequestCount,
    );
    // Validate all pending inputs before approving even one concurrent request.
    for (const call of calls) {
      const tool = call.name;
      assert.equal(call.input.channelId, hub.channelId);
      if (
        role === 'reviewer' &&
        (tool === 'team_task_review' ||
          (tool === 'team_messages_send' && !reviewWitnesses.has(ref.runId)))
      ) {
        const index = (await rows()).findIndex(
          (candidate) => candidate.id === row.id,
        );
        reviewProof(activity, ref.runId, {
          channelId: hub.channelId,
          taskId: hub.taskId,
          developerId: hub.agent('developer').profile.id,
          developerEventId: (await rows())[index - 1]?.event_id ?? '',
          humanId: hub.humanId,
          marker: hub.marker,
          rework: index >= 2,
          reworkNote: hub.reworkNote,
        });
      }
      if (
        [
          'team_message_get',
          'team_messages_read',
          'team_task_get',
          'team_tasks_history',
        ].includes(tool)
      ) {
        if (tool.startsWith('team_task'))
          assert.equal(call.input.taskId, hub.taskId);
      } else if (tool === 'team_messages_send') {
        assert.equal(call.input.sourceEventId, row.event_id);
        assert.deepEqual(call.input.mentions, []);
        assert.equal(typeof call.input.body, 'string');
      } else {
        assert.equal(call.input.taskId, hub.taskId);
        assert.equal(call.input.expectedVersion, (await hub.task()).version);
        if (role === 'developer' && tool === 'team_task_handoff') {
          assert.equal(call.input.mode, 'review');
          assert.deepEqual(call.input.recipient, {
            kind: 'agent',
            id: hub.agent('reviewer').profile.id,
          });
        } else if (role === 'reviewer' && tool === 'team_task_review') {
          assert.equal(call.input.decision, 'approve');
          reviewWitnesses.add(ref.runId);
          evidence.readWitnesses = [...reviewWitnesses].map((runId) =>
            hash(runId),
          );
        } else throw new Error('UNEXPECTED_NATIVE_WRITE');
      }
      if (
        [
          'team_messages_send',
          'team_task_handoff',
          'team_task_review',
        ].includes(tool)
      )
        assert.equal(typeof call.input.operationKey, 'string');
    }
    const page = native.page;
    // Where T3's web UI opens the run's thread, as Kinmesh links it.
    const target = threadLink(native.origin, ref);
    assert.ok(target);
    if (page.url() !== target) await page.goto(target);
    // These are public T3 0.1.5 UI attributes. Each card closes over its own runtime request ID.
    const cards = page.locator('[data-v2-item-type="approval_request"]');
    await until(
      async () => (await cards.count()) === pending.length,
      'NATIVE_APPROVAL_CARDS_NOT_SYNCHRONIZED',
      10_000,
    );
    for (const card of await cards.all()) {
      assert.ok(
        [
          'App access approval',
          'App permission approval',
          ...(executor === 'grok' ? ['Command approval'] : []),
        ].includes((await card.getAttribute('aria-label')) ?? ''),
      );
      const detail = await card
        .locator('[data-approval-detail="complete"]')
        .innerText();
      assert.ok(
        pending.some(
          (request) =>
            request.text === detail || request.text?.startsWith(detail + '\n'),
        ),
      );
    }
    const detail = await cards
      .first()
      .locator('[data-approval-detail="complete"]')
      .innerText();
    const checked = cards.filter({ hasText: detail }).first();
    const button = checked.getByRole('button', {
      name: 'Approve',
      exact: true,
    });
    await button.waitFor();
    assert.equal(await button.count(), 1);
    await button.click();
  }
  let crashed = false;
  let originalRequest = '';
  let originalLease = 0;
  let originalReference = '';
  let originalGeneration = 0;
  async function progress(
    targetVersion: number,
    deliveries: number,
    injectCrash = false,
  ) {
    const deadline = Date.now() + 10 * 60_000;
    while (Date.now() < deadline) {
      const current = await rows();
      for (const row of current) {
        if (row.state === 'blocked') throw new Error('INBOX_BLOCKED');
        if (row.state === 'acked' || !row.reference) continue;
        if (
          injectCrash &&
          !crashed &&
          row.agent_id === hub.agent('developer').profile.id
        ) {
          if (!db || !store) throw new Error('CRASH_NOT_READY');
          const op = z
            .object({ request_id: z.string() })
            .parse(
              await db
                .prepare(
                  'select *from execution_operations where operation_key=?',
                )
                .get('inbox:' + row.id),
            );
          originalRequest = op.request_id;
          const worker = hub.workerPid();
          const leaseDeadline = Date.now() + 60_000;
          while (Date.now() < leaseDeadline) {
            const candidate = (await rows()).find(
              (candidate) => candidate.id === row.id,
            );
            if ((candidate?.lease_until ?? 0) > Date.now()) {
              process.kill(worker, 'SIGSTOP');
              const paused = (await rows()).find(
                (candidate) => candidate.id === row.id,
              );
              if ((paused?.lease_until ?? 0) > Date.now()) {
                originalLease = paused?.lease_until ?? 0;
                originalReference = paused?.reference ?? '';
                originalGeneration = paused?.generation ?? 0;
                assert.ok(originalReference);
                process.kill(worker, 'SIGKILL');
                crashed = true;
                assert.equal(
                  await store.inbox.claim([hub.agent('developer').profile.id]),
                  undefined,
                );
                checks.concurrentClaimFenced = true;
                break;
              }
              process.kill(worker, 'SIGCONT');
            }
            await delay(10);
          }
          assert.ok(crashed, 'ACTIVE_WORKER_LEASE_NOT_CAPTURED');
          checks.actualWorkerKilledAfterNativeLaunch = true;
          await delay(1000);
        }
        await approve(row);
      }
      if (!db) throw new Error('DATABASE_REQUIRED');
      const task = z
        .object({ version: z.number(), state: z.string() })
        .parse(
          await db
            .prepare('select version,state from tasks where id=?')
            .get(hub.taskId),
        );
      const taskState = z
        .object({ status: z.string() })
        .parse(JSON.parse(task.state) as unknown);
      if (
        task.version === targetVersion &&
        taskState.status === 'awaiting-human' &&
        current.length === deliveries &&
        current.every((r) => r.state === 'acked')
      )
        return;
      if (taskState.status === 'accepted')
        throw new Error('TASK_AUTO_ACCEPTED');
      await delay(2000);
    }
    throw new Error('COLLABORATION_NOT_TERMINAL');
  }
  try {
    if (process.env.GITHUB_ACTIONS === 'true') {
      assert.equal(evidence.workingTreeDirty, false);
      assert.equal(
        execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        process.env.GITHUB_SHA,
      );
    }
    enter('native-bootstrap');
    await native.start();
    enter('workspace-onboarding');
    await hub.start();
    await hub.startTeam();
    await hub.onboard();
    enter('native-provider-configuration');
    await native.addProviders();
    enter('native-read-only-oauth');
    const read = await native.oauth(true);
    assert.ok(!read.tokens.scope?.split(' ').includes('orchestration:operate'));
    // The harness reads T3 with its own Read only grant; the product checks
    // runs through the team's connection made with Connect T3.
    store = await openStore(hub.database);
    db = rawDatabase(hub.database);
    await connectRead(read);
    assert.ok(tools);
    assert.ok(backend);
    enter('native-capability-preflight');
    const liveTools = tools;
    await until(
      async () => {
        const capabilities = Capabilities.parse(
          await liveTools.call('orchestrator_capabilities', {}),
        );
        return roles.every((role) => {
          const provider = capabilities.providers.find(
            (p) => p.providerInstanceId === native.provider(role),
          );
          return (
            provider?.canRunChildTask === true &&
            !provider.constraints.length &&
            provider.models.some((m) => m.id === models[executor])
          );
        });
      },
      'CAPABILITIES_NOT_RUNNABLE',
      60_000,
    );
    checks.bothRealProvidersRunnable = true;
    try {
      await tools.call('t3_thread_organize', {
        threadId: randomUUID(),
        action: 'archive',
      });
      throw new Error('READ_ONLY_WRITE_ALLOWED');
    } catch (e) {
      if (!(e instanceof ExecutionFailure) || e.kind !== 'permission')
        throw new Error('NATIVE_READ_ONLY_DENIAL_MISSING');
    }
    checks.nativeReadOnlyMutationDenied = true;
    enter('workspace-oauth-models-and-managed-worker');
    await hub.bind(read.environmentId);
    checks.separateNativeOAuthScopes = true;
    checks.workspaceOAuthModelBindingsPersisted = true;
    checks.productManagedWorkerWithoutManualConfig = true;
    assert.deepEqual(
      await db
        .prepare('select count(*)::int as n from execution_operations')
        .get(),
      { n: 0 },
    );
    checks.noModelRunBeforeWorkspacePreflight = true;
    enter('first-workflow-and-worker-crash');
    await hub.createTask();
    if (!native.page) throw new Error('NO_NATIVE_PAGE');
    await native.page.goto(native.origin);
    await progress(3, 2, true);
    assert.equal(crashed, true);
    assert.ok(Date.now() >= originalLease);
    const first = (await rows())[0];
    assert.ok(first);
    assert.equal(
      z
        .object({ request_id: z.string() })
        .parse(
          await db
            .prepare('select *from execution_operations where operation_key=?')
            .get('inbox:' + first.id),
        ).request_id,
      originalRequest,
    );
    assert.deepEqual(
      JSON.parse(first.reference ?? 'null') as unknown,
      JSON.parse(originalReference) as unknown,
    );
    assert.ok(first.generation > originalGeneration);
    const recoveredReference = Reference.parse(
      JSON.parse(originalReference) as unknown,
    );
    assert.equal((await backend.read(recoveredReference)).state, 'succeeded');
    evidence.recoveredOriginalRunDigest = hash(originalReference);
    checks.workerRecoveryRetainsOriginalNativeRun = true;
    checks.workerRecoveryRetainsOriginalNativeRequest = true;
    enter('repeated-human-source');
    assert.ok(hub.createdInput);
    await hub.api(
      `/api/teams/${hub.teamId}/channels/${hub.channelId}/tasks`,
      hub.createdInput,
    );
    await hub.api(
      `/api/teams/${hub.teamId}/channels/${hub.channelId}/tasks`,
      hub.createdInput,
    );
    assert.equal((await rows()).length, 2);
    checks.sourceReplayDoesNotDuplicateDelivery = true;
    enter('agent-human-boundary');
    const developer = hub.agent('developer');
    const acceptanceUrl = `${hub.origin}/api/teams/${hub.teamId}/channels/${hub.channelId}/tasks/${hub.taskId}/accept`;
    for (const spoof of [false, true]) {
      const denied = await fetch(acceptanceUrl, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + developer.token,
          'content-type': 'application/json',
          ...(spoof ? { 'X-Kinmesh-Actor': hub.humanId } : {}),
        },
        body: JSON.stringify({
          operationKey: randomUUID(),
          expectedVersion: 3,
          note: 'Agent must not accept',
        }),
      });
      assert.equal(denied.status, spoof ? 400 : 403);
    }
    assert.equal((await hub.task()).state.status, 'awaiting-human');
    checks.agentCannotImpersonateHumanAcceptance = true;
    enter('t3-outage-and-human-rework');
    await native.server?.stop();
    await hub.decision('rework');
    await until(async () => (await rows()).length === 3, 'REWORK_NOT_ENQUEUED');
    await delay(2000);
    const queued = (await rows())[2];
    assert.ok(queued);
    assert.equal(queued.result_message_id, null);
    assert.equal(queued.reference, null);

    // Hold this fixture's idle worker while its credential is replaced. Otherwise
    // a fast reconnect could launch under the old authority before consent completes.
    const pausedWorker = hub.workerPid();
    await until(
      async () => {
        process.kill(pausedWorker, 'SIGSTOP');
        if (
          (await rows()).every(
            (row) => row.lease_until === 0 && row.claim_token === null,
          )
        )
          return true;
        process.kill(pausedWorker, 'SIGCONT');
        await delay(50);
        return false;
      },
      'IDLE_WORKER_NOT_PAUSED',
      10000,
    );
    const idle = (await rows()).find((row) => row.id === queued.id);
    assert.ok(idle);
    assert.equal(idle.launch, null);
    assert.equal(idle.reference, null);
    assert.deepEqual(
      await db
        .prepare(
          'select count(*)::int as n from execution_operations where operation_key=?',
        )
        .get('inbox:' + queued.id),
      { n: 0 },
    );
    checks.idleWorkerHeldBeforeOAuthReplacement = true;
    native.server?.start();
    await ready(native.origin + '/.well-known/t3/environment');
    await hub.connectT3(true);
    // Failure cleanup stops the owned group even if consent leaves it suspended.
    process.kill(pausedWorker, 'SIGCONT');
    checks.workspaceReconnectUsesExistingTask = true;
    await connectRead(read);
    enter('second-collaboration-cycle');
    await progress(6, 4);
    assert.equal((await rows())[2]?.id, queued.id);
    assert.equal((await rows())[2]?.event_id, queued.event_id);
    checks.nativeOutageRetainsAndResumesHumanRework = true;
    await auditNative();
    enter('rework-artifact-and-independent-review');
    const authored = z
      .array(z.object({ author: z.string(), body: z.string() }))
      .parse(
        await db
          .prepare(
            'select author,body from messages where channel_id=? order by position',
          )
          .all(hub.channelId),
      );
    const artifacts = authored.filter(
      (m) =>
        z
          .object({ kind: z.string(), agentId: z.string().optional() })
          .parse(JSON.parse(m.author) as unknown).agentId ===
          developer.profile.id && m.body.includes(hub.marker),
    );
    assert.ok(
      artifacts.some((m) => m.body.includes('7 x 8 = 56')) &&
        artifacts.some((m) => m.body.includes('verified')),
    );
    checks.actualReworkArtifactPresent = true;
    enter('hub-restart');
    const before = JSON.stringify(await hub.task());
    await hub.process?.stop();
    await hub.start();
    assert.equal(JSON.stringify(await hub.task()), before);
    assert.equal((await rows()).length, 4);
    checks.hubRestartRetainsTaskAndNativeCorrelations = true;
    enter('human-acceptance');
    await hub.decision('accept');
    await until(
      async () => (await hub.task()).state.status === 'accepted',
      'HUMAN_ACCEPTANCE_NOT_RECORDED',
    );
    assert.equal((await hub.task()).version, 7);
    const events = z
      .array(z.object({ event: z.string() }))
      .parse(
        await db
          .prepare(
            'select event from task_events where task_id=? order by position',
          )
          .all(hub.taskId),
      )
      .map((e) =>
        z
          .object({
            action: z.string(),
            author: z.object({
              kind: z.string(),
              humanId: z.string().optional(),
            }),
          })
          .parse(JSON.parse(e.event) as unknown),
      );
    assert.equal(
      events.filter(
        (e) =>
          e.action === 'rework' &&
          e.author.kind === 'human' &&
          e.author.humanId === hub.humanId,
      ).length,
      1,
    );
    assert.equal(
      events.filter(
        (e) =>
          e.action === 'accept' &&
          e.author.kind === 'human' &&
          e.author.humanId === hub.humanId,
      ).length,
      1,
    );
    checks.simulatedHumanReworkAndAcceptanceAudited = true;
    enter('real-native-workspace');
    const page = hub.page;
    assert.ok(page);
    await hub.openAgent('developer');
    // The developer's latest run, checked through the team's T3 connection;
    // the thread link it verified opens the run in T3.
    assert.ok(db);
    const run = z
      .object({ id: z.string() })
      .parse(
        await db
          .prepare(
            'select id from agent_correlations where agent_id=? order by position desc limit 1',
          )
          .get(developer.profile.id),
      );
    const observed = NativeObservation.parse(
      await hub.api(
        `/api/teams/${hub.teamId}/agents/${developer.profile.id}/executions/${run.id}/native`,
      ),
    );
    assert.ok(observed.verifiedUrl);
    const popup = await page.context().newPage();
    await popup.goto(observed.verifiedUrl);
    await popup.getByRole('heading', { name: /^Kinmesh inbox / }).waitFor();
    await popup.close();
    checks.realNativeObserverAndAuthenticatedThreadLink = true;
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      );
    }
    checks.realResponsiveWorkspace = true;
    enter('cross-channel-authority');
    const hidden = z.object({ id: z.string() }).parse(
      await hub.api(`/api/teams/${hub.teamId}/channels`, {
        operationKey: randomUUID(),
        name: 'private',
      }),
    );
    const client = new Client({ name: 'kinmesh-live-authority', version: '1' });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(hub.teamOrigin + '/mcp'), {
          requestInit: {
            headers: { authorization: 'Bearer ' + developer.token },
          },
        }),
      );
      const response = await client.callTool({
        name: 'team_messages_read',
        arguments: { channelId: hidden.id, limit: 10 },
      });
      const envelope = z
        .object({
          structuredContent: z.unknown().optional(),
          content: z.array(
            z.object({ type: z.string(), text: z.string().optional() }),
          ),
        })
        .parse(response);
      const raw =
        envelope.structuredContent ??
        (JSON.parse(
          envelope.content.find((c) => c.type === 'text')?.text ?? 'null',
        ) as unknown);
      const outcome = grants.parse(raw);
      assert.equal(outcome.result.ok, false);
      assert.equal(outcome.result.error?.code, 'not_found');
    } finally {
      await client.close();
    }
    checks.realTeamMcpCrossChannelDenied = true;
    enter('grant-revocation');
    await hub.api(
      `/api/teams/${hub.teamId}/agents/${developer.profile.id}/grants/${developer.grant.id}/revoke`,
      {},
    );
    assert.equal(
      (
        await fetch(hub.teamOrigin + '/mcp', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + developer.token },
        })
      ).status,
      401,
    );
    checks.realAgentGrantRevocationDenied = true;
    await auditNative();
    assert.equal((await rows()).length, 4);
    for (const [table, expected] of [
      ['tasks', 1],
      ['agent_inbox', 4],
      ['inbox_results', 4],
      ['execution_operations', 4],
      ['task_executions', 4],
    ] as const) {
      const count = z
        .object({ n: z.number() })
        .parse(
          await db.prepare('select count(*)::int as n from ' + table).get(),
        );
      assert.equal(count.n, expected);
    }
    checks.noExtraFixtureTasksDeliveriesOrNativeIntents = true;
    checks.fourUniqueNativeResults = true;
    evidence.result = 'PASS';
  } catch (error) {
    if (error instanceof Stopped) {
      evidence.result = 'PASS';
      evidence.stoppedAfter = stage;
      return;
    }
    evidence.failedStage = stage;
    evidence.nativeSetupStage = native.stage;
    evidence.errorClass = error instanceof Error ? error.name : 'Unknown';
    if (error instanceof Error) {
      evidence.sourceFrames = [
        ...(error.stack ?? '').matchAll(/tests\/live\/[a-z.-]+\.ts:\d+:\d+/g),
      ].map((m) => m[0]);
      if (/^[A-Z][A-Z0-9_]{1,100}$/.test(error.message))
        evidence.safeErrorCode = error.message;
    }
    if (error instanceof ExecutionFailure) evidence.failureKind = error.kind;
    try {
      if (tools && db) {
        const inspector = tools;
        evidence.nativeDiagnostics = await Promise.all(
          (await rows())
            .filter((row) => row.reference)
            .map(async (row) => {
              const ref = Reference.parse(
                JSON.parse(row.reference ?? 'null') as unknown,
              );
              try {
                const snapshot = Activity.parse(
                  await inspector.call(
                    't3_thread_read',
                    {
                      threadId: ref.threadId,
                      view: 'activity',
                      limit: 100,
                      maxCharsPerItem: 512,
                    },
                    AbortSignal.timeout(5000),
                  ),
                );
                return {
                  runDigest: hash(JSON.stringify(ref)),
                  deliveryState: row.state,
                  nativeState: snapshot.thread.status,
                  pendingRequests: snapshot.thread.pendingRequestCount,
                  items: snapshot.items.slice(-15).map((item) => ({
                    type: item.type,
                    status: item.status,
                    truncated: item.textTruncated,
                    teamTool:
                      /"toolName"\s*:\s*"(?:kinmesh\.|kinmesh__)(team_[a-z_]+)"/.exec(
                        item.text ?? '',
                      )?.[1] ?? null,
                  })),
                };
              } catch {
                return {
                  runDigest: hash(JSON.stringify(ref)),
                  inspection: 'unavailable',
                };
              }
            }),
        );
      }
    } catch {
      evidence.nativeDiagnosticRead = 'unavailable';
    }
    console.error(
      'LIVE_FAILURE ' +
        JSON.stringify({
          stage,
          errorClass: evidence.errorClass,
          safeErrorCode: evidence.safeErrorCode,
          sourceFrames: evidence.sourceFrames,
          checks,
        }),
    );
    // Raw errors, prompts, tool traffic and credential-bearing browser state stay private.
    throw new Error('LIVE_COLLABORATION_FAILED_AT_' + stage);
  } finally {
    const cleanupIssues: string[] = [];
    try {
      if (db) {
        const current = await rows();
        evidence.correlatedNativeRuns = new Set(
          current.flatMap((row) => (row.reference ? [row.reference] : [])),
        ).size;
        evidence.ackedDeliveries = current.filter(
          (row) => row.state === 'acked',
        ).length;
      }
    } catch {
      cleanupIssues.push('FINAL_DATABASE_READ_FAILED');
    }
    for (const close of [() => store?.close(), () => db?.close()]) {
      try {
        await close();
      } catch {
        cleanupIssues.push('DATABASE_CLOSE_FAILED');
      }
    }
    const [hubOutcome] = await Promise.allSettled([hub.close()]);
    const hubCleanup =
      hubOutcome.status === 'fulfilled'
        ? hubOutcome.value
        : { grantsRevoked: false, servicesStopped: false };
    const nativeClosed = await Promise.allSettled([
      native.close(),
      wire?.close(),
    ]);
    let cleanupPassed =
      hubCleanup.grantsRevoked &&
      hubCleanup.servicesStopped &&
      cleanupIssues.length === 0 &&
      nativeClosed.every((result) => result.status === 'fulfilled');
    evidence.cleanup = {
      ...hubCleanup,
      nativeErrors: native.cleanupErrors,
      issues: cleanupIssues,
      nativeStopped: nativeClosed[0].status === 'fulfilled',
      privateStateUploaded: false,
    };
    if (!cleanupPassed) evidence.result = 'FAIL';
    if (evidence.result === 'PASS') {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        cleanupIssues.push('PRIVATE_STATE_REMOVAL_FAILED');
        cleanupPassed = false;
        evidence.result = 'FAIL';
      }
    }
    mkdirSync('.live-evidence', { recursive: true });
    writeFileSync(
      join('.live-evidence', executor + '.json'),
      JSON.stringify(evidence, null, 2) + '\n',
    );
    if (!cleanupPassed && !evidence.failedStage)
      throw new Error('LIVE_CLEANUP_FAILED');
  }
});
