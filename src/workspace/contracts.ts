import { z } from 'zod';
import {
  TaskPullRequestView,
  TASK_PULL_REQUESTS_MOST,
} from '../domain/pull-requests.js';
import { ChannelLevel, NotifyHours } from '../domain/notify.js';
import { EventType, PROTOCOL_VERSION } from '@ag-ui/core';
import { StateSnapshotEventSchema } from '@ag-ui/core/schemas';
import { Agent } from '../domain/agents.js';
import { Reference } from '../domain/execution.js';
import { nativeThreadUrl, trustedLinkOrigin } from './links.js';
import { RUNTIME_MODES, Status, TERMINAL } from '../adapters/t3/contracts.js';
import {
  HumanId,
  Person,
  Team,
  AgentId,
  ChannelId,
} from '../domain/contracts.js';
import {
  MessageId,
  MessageReactions,
  DirectChannel,
  PINS_MOST,
  Pinned,
  REACTIONS,
  TopicId,
} from '../domain/communication.js';
import {
  ChannelLatest,
  ChannelView,
  Message,
  REACH,
  NAMED_TOPICS_MOST,
  TOPICS_FIRST,
  TOPICS_MOST,
  Topic,
  pageOf,
} from '../domain/communication.js';
import {
  BOARD_FINISHED_FIRST,
  BOARD_OPEN_MOST,
  Task,
  TaskId,
} from '../domain/tasks.js';
import { InboxState } from '../domain/inbox.js';

/** A delivery as people see it: no leases, launches or native references. */
export const DeliveryView = z.strictObject({
  id: z.uuid(),
  agentId: AgentId,
  messageId: z.uuid().nullable(),
  taskId: z.uuid().nullable(),
  state: InboxState,
  reason: z.string().regex(/^[a-z][a-z-]{0,63}$/),
  queuedAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime().nullable(),
  resultMessageId: z.uuid().nullable(),
  /** A person asked to stop it. */
  stopRequested: z.boolean(),
  /**
   * While its run is under way in T3, what it is on: what waits on a
   * person's approval, or the step it is taking; null when not known.
   */
  step: z
    .strictObject({ waiting: z.boolean(), text: z.string().max(300) })
    .nullable()
    .default(null),
});
/** Names what one read shows: equal revisions, equal screens. */
export const Revision = z.string().regex(/^[a-f0-9]{64}$/);
/**
 * The place a workspace snapshot shows: channel, topic, the task open on
 * it, and pages. Messages are always the newest; `messagesCursor`, one the
 * snapshot issued, reaches further back from them.
 */
export const WorkspaceQuery = z.strictObject({
  channelId: ChannelId.optional(),
  topicId: TopicId.optional(),
  taskId: TaskId.optional(),
  messagesCursor: z.string().min(1).max(2048).optional(),
  /** How many of the channel's topics to list (`topics`), at least the first. */
  topicsShown: z.coerce
    .number()
    .int()
    .min(TOPICS_FIRST)
    .max(TOPICS_MOST)
    .optional(),
  channelsCursor: z.string().min(1).max(2048).optional(),
});
export type WorkspaceQuery = z.infer<typeof WorkspaceQuery>;
export const WorkspaceSnapshot = z.strictObject({
  observedAt: z.iso.datetime(),
  revision: Revision,
  nativeT3Origin: z
    .url()
    .refine((origin) => new URL(origin).origin === origin)
    .nullable(),
  /** Where an agent's Team MCP token is used; null where Team MCP isn't served. */
  teamMcpUrl: z.url().nullable(),
  /**
   * The agents Kinmesh runs may use Feishu as the person who asked: their
   * Codex homes carry lark-cli's settings.
   */
  feishuForAgents: z.boolean(),
  /**
   * In what is open (the channel, or its topic), the first message someone
   * else wrote after your read position; null when nothing is unread there.
   */
  firstUnread: MessageId.nullable(),
  /** The reactions to the messages shown, by message and reaction. */
  reactions: z.array(MessageReactions).max(REACH * REACTIONS.length),
  /** The open channel's pinned messages, the latest pinned first. */
  pinned: z.array(Pinned).max(PINS_MOST),
  /** Archived channels you are in: out of the lists, still opened and read. */
  archivedChannels: z.array(ChannelView).max(100),
  /** Whether the open channel is archived: read, never written to. */
  channelArchived: z.boolean(),
  /** Your own conversations with others, each by who it is with. */
  direct: z.array(DirectChannel).max(500),
  human: Person,
  /** The channels you muted or follow; every other is at the default. */
  levels: z
    .array(z.strictObject({ channelId: ChannelId, level: ChannelLevel }))
    .max(100),
  /**
   * What just concerned you while you were in Kinmesh, shown here instead
   * of being pushed: what it says and where it opens.
   */
  notices: z
    .array(
      z.strictObject({
        id: z.string(),
        title: z.string(),
        body: z.string(),
        url: z.string(),
      }),
    )
    .max(5),
  pausedUntil: z.iso.datetime().nullable(),
  /** Minutes unread before a notification also goes to Feishu; null: never. */
  forwardAfter: z.number().int().nonnegative().nullable(),
  /** The hours notifications may reach you; null: any time. */
  hours: NotifyHours.nullable(),
  team: Team,
  /**
   * Everyone of the team, you included, and who is online now. A picture is
   * fetched by its own URL.
   */
  people: z.array(Person.extend({ online: z.boolean() })).max(100),
  /** The people in the open channel. */
  joinedHumanIds: z.array(HumanId).max(100),
  channels: pageOf(ChannelView),
  /** The newest message of each listed channel that has one. */
  latest: z.array(ChannelLatest).max(100),
  channel: ChannelView.nullable(),
  /** Channels the human left and may rejoin (never removed ones). */
  leftChannels: z.array(ChannelView).max(100),
  /** Public channels the human has never been in: to look in and join. */
  publicChannels: z.array(ChannelView).max(100),
  agents: z.array(Agent).max(100),
  agentsTruncated: z.boolean(),
  joinedAgentIds: z.array(AgentId).max(100),
  /** Inbox deliveries for the visible messages, and each agent’s latest for the board’s unfinished tasks (allow-listed fields only). */
  deliveries: z.array(DeliveryView).max(2000),
  /** Where each visible agent reply came from; shown beside it, never in it. */
  replies: z
    .array(
      z.strictObject({
        messageId: z.uuid(),
        agentId: AgentId,
        state: z.enum(['succeeded', 'failed', 'stopped']),
        answered: z.boolean(),
        excerpt: z.boolean(),
        providerId: z.string().max(256).nullable(),
        modelId: z.string().max(256).nullable(),
        environmentId: z.string().max(256),
        threadId: z.string().max(256),
        runId: z.string().max(256),
      }),
    )
    .max(REACH),
  /** What waits on this human across the team: one list, grouped by action. */
  attention: z.strictObject({
    decide: z
      .array(z.strictObject({ task: Task, channelName: z.string().max(80) }))
      .max(50),
    unstuck: z
      .array(
        DeliveryView.extend({
          channelId: ChannelId,
          channelName: z.string().max(80),
        }),
      )
      .max(50),
    connect: z
      .array(
        z.strictObject({
          agentId: AgentId,
          queued: z.number().int().positive(),
        }),
      )
      .max(100),
    /**
     * A person's T3 sign-in, from a week before it ends until someone signs
     * in again (or a session the deployment no longer provides); null
     * otherwise.
     */
    t3: z
      .strictObject({
        endpoint: z.url(),
        expiresAt: z.iso.datetime(),
        expired: z.boolean(),
        /** The mode runs use once it has ended, under the deployment's session; null: they wait. */
        fallback: z.enum(RUNTIME_MODES).nullable(),
        /** Approval returns to the person's own computer; they paste its address. */
        pasteCallback: z.boolean(),
        signIn: z.enum(['waiting', 'failed']).nullable(),
        /** The approval page of the sign-in under way, for whoever started it. */
        authorizationUrl: z.url().nullable(),
      })
      .nullable(),
  }),
  /** Inbox worker liveness per agent; absent means no worker has ever claimed it. */
  wake: z
    .array(
      z.strictObject({
        agentId: AgentId,
        connected: z.boolean(),
        lastSeenAt: z.iso.datetime(),
      }),
    )
    .max(100),
  /** Agents the hub's own worker serves (connected from the workspace). */
  managed: z
    .array(
      z.strictObject({
        agentId: AgentId,
        providerId: z.string(),
        grantId: z.uuid(),
      }),
    )
    .max(100),
  /** Last authenticated Team MCP request per agent: evidence its provider is set up. */
  teamMcp: z
    .array(z.strictObject({ agentId: AgentId, lastSeenAt: z.iso.datetime() }))
    .max(100),
  /** Agents with a picture; the image itself is fetched by its own URL. */
  avatars: z
    .array(z.strictObject({ agentId: AgentId, updatedAt: z.iso.datetime() }))
    .max(100),
  /** The newest messages, oldest first; `nextCursor` reaches further back. */
  messages: z.strictObject({
    items: z.array(Message).max(REACH),
    nextCursor: z.string().nullable(),
  }),
  /** The channel's topics, the most recently active first. */
  topics: z.strictObject({
    items: z.array(Topic).max(TOPICS_MOST),
    more: z.boolean(),
  }),
  /**
   * The topics something here names: the one open, those the channel's
   * tasks are in and those of the messages shown, newest first.
   */
  namedTopics: z.array(Topic).max(NAMED_TOPICS_MOST),
  /**
   * The channel's board: its unfinished tasks, newest first, then its most
   * recently finished; `nextCursor` reads older finished tasks.
   */
  tasks: z.strictObject({
    items: z.array(Task).max(BOARD_OPEN_MOST + BOARD_FINISHED_FIRST),
    nextCursor: z.string().nullable(),
  }),
  /** The task open on the board, when it is older than those. */
  openTask: Task.nullable(),
  /** The pull requests linked to the open task, with what GitHub last said. */
  taskPullRequests: z.array(TaskPullRequestView).max(TASK_PULL_REQUESTS_MOST),
});
export type WorkspaceSnapshot = z.infer<typeof WorkspaceSnapshot>;
/** How many of an agent's requests its page shows. */
export const AGENT_WORK_MOST = 20;
/**
 * One thing an agent was asked, as its page shows it: the delivery, where it
 * came from and what came of it. Only from channels the reader can read.
 */
export const AgentWork = DeliveryView.extend({
  channelId: ChannelId,
  channelName: z.string().max(80),
  /** The other person, when the channel is two people's own conversation. */
  directWith: HumanId.nullable(),
  /** The first line of the message that asked, or the task's title; null once withdrawn. */
  asked: z.string().max(200).nullable(),
  /** How its run ended, once its reply was published. */
  outcome: z.enum(['succeeded', 'failed', 'stopped']).nullable(),
  /** The pull request last linked to its task. */
  pullRequest: z
    .strictObject({
      repository: z.string().max(201),
      number: z.number().int().positive(),
    })
    .nullable(),
});
export type AgentWork = z.infer<typeof AgentWork>;
/**
 * An agent as its page shows it: the profile, the channels it is in and
 * what it was asked, newest first. Only what the reader can read.
 */
export const ExecutionSnapshot = z.strictObject({
  protocolVersion: z.literal(PROTOCOL_VERSION),
  source: z.literal('kinmesh-persisted-reports'),
  observedAt: z.iso.datetime(),
  revision: Revision,
  agent: Agent,
  channels: z
    .array(
      z.strictObject({
        id: ChannelId,
        name: z.string().max(80),
        directWith: HumanId.nullable(),
      }),
    )
    .max(100),
  work: z.array(AgentWork).max(AGENT_WORK_MOST),
  workTruncated: z.boolean(),
});
export type ExecutionSnapshot = z.infer<typeof ExecutionSnapshot>;
/** AG-UI 1.0 state snapshots only: no lifecycle, token or approval events. */
export function executionEvent(snapshot: ExecutionSnapshot) {
  return StateSnapshotEventSchema.parse({
    type: EventType.STATE_SNAPSHOT,
    timestamp: Date.now(),
    snapshot: ExecutionSnapshot.parse(snapshot),
  });
}
export function decodeExecutionEvent(value: unknown): ExecutionSnapshot {
  const event = StateSnapshotEventSchema.parse(value);
  return ExecutionSnapshot.parse(event.snapshot);
}

/** One fresh authoritative native read, never a fabricated AG-UI lifecycle stream. */
export const NativeObservation = z
  .strictObject({
    source: z.literal('t3-native-verified'),
    observedAt: z.iso.datetime(),
    reference: Reference,
    status: z.union([Status, z.literal('unobserved')]),
    terminal: z.boolean(),
    threadPendingRequests: z.number().int().nonnegative(),
    providerId: z.string().min(1).nullable(),
    modelId: z.string().min(1).nullable(),
    verifiedUrl: z.url().nullable(),
  })
  .refine(
    (value) =>
      value.verifiedUrl === null ||
      nativeThreadUrl(value.verifiedUrl, value.reference) !== null,
    { error: 'Invalid native thread URL' },
  )
  .refine((value) => value.terminal === TERMINAL.has(value.status), {
    error: 'Inconsistent native terminal state',
  });
export type NativeObservation = z.infer<typeof NativeObservation>;

/** Bind every response to the immutable association requested by the browser. */
export function decodeNativeObservation(
  value: unknown,
  expected: z.infer<typeof Reference>,
  trustedOrigin: string | null,
): NativeObservation {
  const result = NativeObservation.parse(value);
  if (
    result.reference.environmentId !== expected.environmentId ||
    result.reference.threadId !== expected.threadId ||
    result.reference.runId !== expected.runId
  )
    throw new Error('Mismatched native reference');
  if (
    result.verifiedUrl !== null &&
    (trustedOrigin === null ||
      !trustedLinkOrigin(result.verifiedUrl, trustedOrigin))
  )
    throw new Error('Mismatched native origin');
  return result;
}
