import { and, asc, desc, eq, inArray, isNull, max, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import * as s from './schema.js';
import type { agentRepository } from './agents.js';
import type { channelRepository } from './channels.js';
import type { Database } from './database.js';
import type { Principal } from '../domain/agents.js';
import { DomainError } from '../domain/errors.js';
import type {
  AgentId,
  ChannelId as ChannelIdSchema,
  TeamId,
} from '../domain/contracts.js';
import { FrozenLaunch, InboxState, PublishedOutcome } from '../domain/inbox.js';
import { REACH } from '../domain/communication.js';
import { BOARD_OPEN_MOST } from '../domain/tasks.js';
import { AGENT_WORK_MOST } from '../workspace/contracts.js';

type ChannelId = z.infer<typeof ChannelIdSchema>;
const decode = (value: string): unknown => JSON.parse(value);

/**
 * What the workspace shows a person about deliveries, replies and workers.
 * Every read checks its caller in the same transaction: a person of the
 * team, and one who can read the channel where a channel is named. Agents
 * never read these; worker internals never leave them.
 */
export function inboxViews(
  d: Database,
  agents: ReturnType<typeof agentRepository>,
  channels: ReturnType<typeof channelRepository>,
) {
  const { q, atomic } = d;
  const t = s.agentInbox;
  async function person(p: Principal, teamId: TeamId) {
    // Agents are refused before their grant is looked at.
    if (p.kind !== 'human') throw new DomainError('forbidden');
    await agents.person(p, teamId);
    return p;
  }
  async function inChannel(p: Principal, teamId: TeamId, channelId: ChannelId) {
    await person(p, teamId);
    await channels.channel(p, teamId, channelId);
  }
  /** First and last recorded transition, for "queued 2 h ago" copy. */
  async function withTimes<
    R extends {
      id: string;
      state: string;
      stopRequestedAt: number | null;
      step: string | null;
      stepWaiting: boolean;
    },
  >(rows: R[]) {
    if (rows.length === 0) return [];
    const times = new Map(
      (
        await q()
          .select({
            id: s.inboxHistory.deliveryId,
            first: sql<number>`min(${s.inboxHistory.createdAt})::float8`,
            last: sql<number>`max(${s.inboxHistory.createdAt})::float8`,
          })
          .from(s.inboxHistory)
          .where(
            inArray(
              s.inboxHistory.deliveryId,
              rows.map((r) => r.id),
            ),
          )
          .groupBy(s.inboxHistory.deliveryId)
      ).map((r) => [r.id, r]),
    );
    return rows.map(({ stopRequestedAt, step, stepWaiting, ...r }) => ({
      ...r,
      stopRequested: stopRequestedAt !== null,
      step: step === null ? null : { waiting: stepWaiting, text: step },
      state: InboxState.parse(r.state),
      queuedAt: times.get(r.id)?.first ?? null,
      updatedAt: times.get(r.id)?.last ?? null,
    }));
  }
  return {
    /**
     * A channel page's deliveries: mention deliveries of the given messages,
     * deliveries answered by them, and task wakes.
     */
    deliveriesFor(
      p: Principal,
      teamId: TeamId,
      channelId: ChannelId,
      messageIds: string[],
      taskIds: string[],
    ) {
      return atomic(async () => {
        await inChannel(p, teamId, channelId);
        const ids = z.array(z.uuid()).max(REACH).parse(messageIds);
        // The board's unfinished tasks, and the one open beside it.
        const tasks = z
          .array(z.uuid())
          .max(BOARD_OPEN_MOST + 1)
          .parse(taskIds);
        if (ids.length === 0 && tasks.length === 0) return [];
        const rows = await q()
          .select({
            id: t.id,
            position: t.position,
            agentId: t.agentId,
            messageId: t.messageId,
            taskId: t.taskId,
            state: t.state,
            reason: t.reason,
            resultMessageId: t.resultMessageId,
            stopRequestedAt: t.stopRequestedAt,
            step: t.step,
            stepWaiting: t.stepWaiting,
          })
          .from(t)
          .where(
            and(
              eq(t.teamId, teamId),
              eq(t.channelId, channelId),
              or(
                ids.length ? inArray(t.messageId, ids) : undefined,
                ids.length ? inArray(t.resultMessageId, ids) : undefined,
                // Of a task, only each agent's latest delivery.
                tasks.length
                  ? inArray(
                      t.position,
                      q()
                        .select({ position: max(t.position) })
                        .from(t)
                        .where(
                          and(
                            eq(t.teamId, teamId),
                            eq(t.channelId, channelId),
                            inArray(t.taskId, tasks),
                          ),
                        )
                        .groupBy(t.taskId, t.agentId),
                    )
                  : undefined,
              ),
            ),
          )
          .orderBy(asc(t.position));
        return withTimes(rows);
      });
    },
    /**
     * Blocked deliveries the caller caused — the root of what woke the agent
     * is theirs — in channels they are joined to, newest first. Anyone may
     * resume one; each person is asked only about their own.
     */
    blockedIn(p: Principal, teamId: TeamId) {
      return atomic(async () => {
        const { humanId } = await person(p, teamId);
        const member = `human:${humanId}`;
        const rows = await q()
          .select({
            id: t.id,
            agentId: t.agentId,
            channelId: t.channelId,
            channelName: s.channels.name,
            messageId: t.messageId,
            taskId: t.taskId,
            state: t.state,
            reason: t.reason,
            resultMessageId: t.resultMessageId,
            stopRequestedAt: t.stopRequestedAt,
            step: t.step,
            stepWaiting: t.stepWaiting,
          })
          .from(t)
          .innerJoin(s.channels, eq(s.channels.id, t.channelId))
          .innerJoin(
            s.channelParticipants,
            and(
              eq(s.channelParticipants.channelId, t.channelId),
              eq(s.channelParticipants.memberKey, member),
              eq(s.channelParticipants.state, 'joined'),
            ),
          )
          .innerJoin(s.inboxCauses, eq(s.inboxCauses.eventId, t.eventId))
          .innerJoin(
            s.communicationOutbox,
            eq(s.communicationOutbox.id, s.inboxCauses.rootId),
          )
          .where(
            and(
              eq(t.teamId, teamId),
              eq(t.state, 'blocked'),
              sql`(${s.communicationOutbox.fact}::jsonb -> 'author' ->> 'kind') = 'human'`,
              sql`(${s.communicationOutbox.fact}::jsonb -> 'author' ->> 'humanId') = ${humanId}`,
            ),
          )
          .orderBy(sql`${t.position} DESC`)
          .limit(50);
        return withTimes(rows);
      });
    },
    /** Deliveries still waiting for a worker to pick them up, per agent. */
    queuedPerAgent(p: Principal, teamId: TeamId) {
      return atomic(async () => {
        await person(p, teamId);
        return await q()
          .select({ agentId: t.agentId, count: sql<number>`count(*)::int` })
          .from(t)
          .where(and(eq(t.teamId, teamId), eq(t.state, 'ready')))
          .groupBy(t.agentId);
      });
    },
    /**
     * Where each visible agent reply came from: the run's outcome, the model
     * it ran on and its T3 identifiers. No prompts or tokens.
     */
    repliesFor(
      p: Principal,
      teamId: TeamId,
      channelId: ChannelId,
      messageIds: string[],
    ) {
      return atomic(async () => {
        await inChannel(p, teamId, channelId);
        const ids = z.array(z.uuid()).max(REACH).parse(messageIds);
        if (ids.length === 0) return [];
        return (
          await q()
            .select({
              messageId: s.inboxResults.messageId,
              result: s.inboxResults.result,
              agentId: t.agentId,
              launch: t.launch,
            })
            .from(s.inboxResults)
            .innerJoin(t, eq(t.id, s.inboxResults.deliveryId))
            .where(
              and(
                eq(t.teamId, teamId),
                eq(t.channelId, channelId),
                inArray(s.inboxResults.messageId, ids),
              ),
            )
        ).map((r) => {
          const outcome = PublishedOutcome.parse(decode(r.result));
          const model =
            r.launch === null
              ? null
              : FrozenLaunch.parse(decode(r.launch)).input.model;
          return {
            messageId: r.messageId,
            agentId: r.agentId,
            state: outcome.state,
            answered: !('kind' in outcome),
            excerpt: 'kind' in outcome ? false : outcome.truncated,
            providerId: model?.providerId ?? null,
            modelId: model?.modelId ?? null,
            environmentId: outcome.reference.environmentId,
            threadId: outcome.reference.threadId,
            runId: outcome.reference.runId,
          };
        });
      });
    },
    /**
     * What one agent was asked, newest first, and the channels it is in:
     * only in channels the caller reads (joined, or public and not removed
     * from). Each request says where it came from and what came of it.
     */
    agentWork(p: Principal, teamId: TeamId, agentId: AgentId) {
      return atomic(async () => {
        const { humanId } = await person(p, teamId);
        await agents.authorize(p, teamId, agentId, 'agents:read');
        const me = `human:${humanId}`;
        const readable = sql`(EXISTS (SELECT 1 FROM channel_participants j WHERE j.channel_id = ${s.channels.id} AND j.member_key = ${me} AND j.state = 'joined') OR (${s.channels.visibility} = 'public' AND NOT EXISTS (SELECT 1 FROM channel_participants r WHERE r.channel_id = ${s.channels.id} AND r.member_key = ${me} AND r.state = 'removed')))`;
        const other = (directKey: string | null) =>
          directKey === null
            ? null
            : (directKey.split(' ').find((id) => id !== humanId) ?? humanId);
        const channels = await q()
          .select({
            id: s.channels.id,
            name: s.channels.name,
            directKey: s.channels.directKey,
          })
          .from(s.channelParticipants)
          .innerJoin(
            s.channels,
            eq(s.channels.id, s.channelParticipants.channelId),
          )
          .where(
            and(
              eq(s.channels.teamId, teamId),
              eq(s.channelParticipants.memberKey, `agent:${agentId}`),
              eq(s.channelParticipants.state, 'joined'),
              isNull(s.channels.archivedAt),
              readable,
            ),
          )
          .orderBy(asc(s.channels.position))
          .limit(100);
        const rows = await q()
          .select({
            id: t.id,
            agentId: t.agentId,
            channelId: t.channelId,
            channelName: s.channels.name,
            directKey: s.channels.directKey,
            messageId: t.messageId,
            taskId: t.taskId,
            state: t.state,
            reason: t.reason,
            resultMessageId: t.resultMessageId,
            stopRequestedAt: t.stopRequestedAt,
            step: t.step,
            stepWaiting: t.stepWaiting,
            body: s.messages.body,
            withdrawnAt: s.messages.withdrawnAt,
            title: s.tasks.title,
            result: s.inboxResults.result,
          })
          .from(t)
          .innerJoin(s.channels, eq(s.channels.id, t.channelId))
          .leftJoin(s.messages, eq(s.messages.id, t.messageId))
          .leftJoin(s.tasks, eq(s.tasks.id, t.taskId))
          .leftJoin(s.inboxResults, eq(s.inboxResults.deliveryId, t.id))
          .where(and(eq(t.teamId, teamId), eq(t.agentId, agentId), readable))
          .orderBy(desc(t.position))
          .limit(AGENT_WORK_MOST + 1);
        const shown = rows.slice(0, AGENT_WORK_MOST);
        const tasks = [
          ...new Set(shown.flatMap((r) => (r.taskId ? [r.taskId] : []))),
        ];
        // Each task's pull request linked last.
        const pulls = new Map<string, { repository: string; number: number }>();
        if (tasks.length > 0)
          for (const pr of await q()
            .select({
              taskId: s.taskPullRequests.taskId,
              repository: s.taskPullRequests.repository,
              number: s.taskPullRequests.number,
            })
            .from(s.taskPullRequests)
            .where(inArray(s.taskPullRequests.taskId, tasks))
            .orderBy(asc(s.taskPullRequests.position)))
            pulls.set(pr.taskId, {
              repository: pr.repository,
              number: pr.number,
            });
        const firstLine = (body: string) =>
          body
            .split('\n')
            .map((line) => line.trim())
            .find((line) => line !== '')
            ?.slice(0, 200) ?? null;
        const work = await withTimes(
          shown.map(
            ({ body, withdrawnAt, title, result, directKey, ...row }) => ({
              ...row,
              directWith: other(directKey),
              asked:
                body !== null
                  ? withdrawnAt === null
                    ? firstLine(body)
                    : null
                  : (title?.slice(0, 200) ?? null),
              outcome:
                result === null
                  ? null
                  : PublishedOutcome.parse(decode(result)).state,
              pullRequest: row.taskId ? (pulls.get(row.taskId) ?? null) : null,
            }),
          ),
        );
        return {
          channels: channels.map(({ directKey, ...c }) => ({
            ...c,
            directWith: other(directKey),
          })),
          work,
          workTruncated: rows.length > AGENT_WORK_MOST,
        };
      });
    },
    /** When a worker last vouched for each of the team's agents. */
    liveness(p: Principal, teamId: TeamId) {
      return atomic(async () => {
        await person(p, teamId);
        return await q()
          .select({
            agentId: s.inboxBindings.agentId,
            lastSeenAt: s.inboxBindings.lastSeenAt,
          })
          .from(s.inboxBindings)
          .where(eq(s.inboxBindings.teamId, teamId));
      });
    },
  };
}
