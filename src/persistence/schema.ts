import { sql } from 'drizzle-orm';
import {
  pgTable,
  text,
  integer,
  bigint,
  boolean,
  customType,
  primaryKey,
  check,
  uniqueIndex,
  unique,
  foreignKey,
  index,
} from 'drizzle-orm/pg-core';

/** Bytes, as PostgreSQL keeps them. */
const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
/** Milliseconds since the epoch: beyond 32 bits, within a JS number. */
const millis = (name: string) => bigint(name, { mode: 'number' });
/** Valid JSON, kept as the text it was written as. */
const json = (column: unknown) => sql`pg_input_is_valid(${column}, 'jsonb')`;

export const humans = pgTable(
  'humans',
  {
    id: text('id').primaryKey(),
    username: text('username').notNull().unique(),
    /**
     * Who the person is: their Feishu union_id, which outlives a renamed or
     * reassigned mailbox. Null until their first Feishu sign-in.
     */
    feishuId: text('feishu_id').unique(),
    /**
     * Their enterprise mailbox as Feishu last reported it. Not unique: a
     * mailbox can pass to someone new.
     */
    email: text('email'),
    /**
     * The name Feishu gives them, refreshed at each sign-in; null until a
     * sign-in brings one, when the handle stands in.
     */
    name: text('name'),
  },
  (t) => [
    check('username_length', sql`length(${t.username}) BETWEEN 3 AND 64`),
    check(
      'human_name_length',
      sql`${t.name} IS NULL OR length(${t.name}) BETWEEN 1 AND 80`,
    ),
  ],
);
/**
 * A person's picture as Feishu last gave it, kept here so browsers never
 * reach Feishu for it. The same small raster images as agents' pictures.
 */
export const humanAvatars = pgTable(
  'human_avatars',
  {
    humanId: text('human_id')
      .primaryKey()
      .references(() => humans.id, { onDelete: 'cascade' }),
    mime: text('mime').notNull(),
    bytes: bytea('bytes').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    check(
      'human_avatar_mime',
      sql`${t.mime} IN ('image/png','image/jpeg','image/webp')`,
    ),
    check('human_avatar_size', sql`length(${t.bytes}) BETWEEN 1 AND 131072`),
  ],
);
/**
 * A sign-in under way: the digest of its one-time state, until Feishu sends
 * the browser back or ten minutes pass.
 */
export const loginStates = pgTable('login_states', {
  stateHash: text('state_hash').primaryKey(),
  expiresAt: millis('expires_at').notNull(),
});
/**
 * A signed-in browser. Only the digest of its random token is kept, so a
 * copy of the database cannot be replayed as a session.
 */
export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    humanId: text('human_id')
      .notNull()
      .references(() => humans.id, { onDelete: 'cascade' }),
    createdAt: millis('created_at').notNull(),
    lastSeenAt: millis('last_seen_at').notNull(),
    revokedAt: millis('revoked_at'),
  },
  (t) => [index('session_human').on(t.humanId)],
);
export const teams = pgTable(
  'teams',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
  },
  (t) => [
    check('team_name_length', sql`length(trim(${t.name})) BETWEEN 1 AND 80`),
  ],
);
export const memberships = pgTable(
  'memberships',
  {
    humanId: text('human_id')
      .notNull()
      .references(() => humans.id, { onDelete: 'cascade' }),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    /** Nothing notifies this person until then. */
    pausedUntil: millis('paused_until'),
    /**
     * How long a notification may stay unread before it is also sent to the
     * person in Feishu; null: never.
     */
    forwardAfterMs: millis('forward_after_ms').default(600_000),
    /** The hours notifications may reach them (NotifyHours, JSON); null: any. */
    notifyHours: text('notify_hours'),
  },
  // Everyone in the organization is an equal member: there are no roles.
  (t) => [primaryKey({ columns: [t.humanId, t.teamId] })],
);
export const channels = pgTable(
  'channels',
  {
    id: text('id').primaryKey(),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    position: integer('position').notNull().default(0),
    /**
     * Public: anyone of the team sees it, reads it and joins it. Private:
     * only those invited. What a person may do in it is still by joining.
     */
    visibility: text('visibility').notNull().default('private'),
    /**
     * When it was archived: it leaves people's lists and takes nothing new,
     * still read and searched; null while it is in use.
     */
    archivedAt: millis('archived_at'),
    /**
     * For two people's own conversation, their IDs in order, space apart:
     * one such channel per pair. Null for every other channel.
     */
    directKey: text('direct_key'),
  },
  (t) => [
    uniqueIndex('channel_position').on(t.position),
    uniqueIndex('channel_team_direct').on(t.teamId, t.directKey),
    check(
      'channel_direct_private',
      sql`${t.directKey} IS NULL OR ${t.visibility} = 'private'`,
    ),
    check('channel_visibility', sql`${t.visibility} IN ('public', 'private')`),
    unique('channel_id_team').on(t.id, t.teamId),
    uniqueIndex('channel_team_name').on(t.teamId, t.name),
    check('channel_name_length', sql`length(trim(${t.name})) BETWEEN 1 AND 80`),
  ],
);
export const bootstrap = pgTable(
  'bootstrap',
  {
    singleton: integer('singleton').primaryKey(),
    completedAt: text('completed_at').notNull(),
  },
  (t) => [check('one_bootstrap', sql`${t.singleton} = 1`)],
);

export const executionOperations = pgTable(
  'execution_operations',
  {
    id: text('id').primaryKey(),
    scope: text('scope').notNull(),
    actor: text('actor').notNull(),
    operationKey: text('operation_key').notNull(),
    requestId: text('request_id').notNull().unique(),
    fingerprint: text('fingerprint').notNull(),
    tool: text('tool').notNull(),
    payload: text('payload').notNull(),
    phase: text('phase', {
      enum: ['prepared', 'dispatching', 'uncertain', 'known', 'rejected'],
    }).notNull(),
    reference: text('reference'),
    rejection: text('rejection'),
    generation: integer('generation').notNull().default(0),
    claimToken: text('claim_token'),
    leaseUntil: millis('lease_until').notNull().default(0),
  },
  (t) => [
    uniqueIndex('execution_intent_scope').on(t.scope, t.actor, t.operationKey),
    check(
      'execution_phase',
      sql`${t.phase} IN ('prepared','dispatching','uncertain','known','rejected')`,
    ),
  ],
);

export const agents = pgTable(
  'agents',
  {
    id: text('id').primaryKey(),
    /** Registration order. */
    position: integer('position').notNull().generatedAlwaysAsIdentity(),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id),
    name: text('name').notNull(),
    role: text('role').notNull(),
    preferences: text('preferences').notNull(),
    memoryLocation: text('memory_location'),
    lifecycle: text('lifecycle').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    unique('agent_team_identity').on(t.id, t.teamId),
    uniqueIndex('agent_team_name').on(t.teamId, t.name),
    check('agent_name_length', sql`length(trim(${t.name})) BETWEEN 1 AND 80`),
    check('agent_role', sql`${t.role} IN ('developer','reviewer','assistant')`),
    check('agent_lifecycle', sql`${t.lifecycle} IN ('active','disabled')`),
    check('agent_preferences_json', json(t.preferences)),
    check(
      'agent_memory_bound',
      sql`${t.memoryLocation} IS NULL OR length(${t.memoryLocation}) BETWEEN 1 AND 1024`,
    ),
  ],
);
/** An agent's picture: a small raster image, set by the owner or the agent. */
export const agentAvatars = pgTable(
  'agent_avatars',
  {
    agentId: text('agent_id').primaryKey(),
    teamId: text('team_id').notNull(),
    mime: text('mime').notNull(),
    bytes: bytea('bytes').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.agentId, t.teamId],
      foreignColumns: [agents.id, agents.teamId],
    }).onDelete('cascade'),
    check(
      'agent_avatar_mime',
      sql`${t.mime} IN ('image/png','image/jpeg','image/webp')`,
    ),
    check('agent_avatar_size', sql`length(${t.bytes}) BETWEEN 1 AND 131072`),
  ],
);
export const agentGrants = pgTable(
  'agent_grants',
  {
    id: text('id').primaryKey(),
    agentId: text('agent_id').notNull(),
    teamId: text('team_id').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    label: text('label').notNull(),
    scopes: text('scopes').notNull(),
    issuedBy: text('issued_by')
      .notNull()
      .references(() => humans.id),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    revokedAt: text('revoked_at'),
  },
  (t) => [
    foreignKey({
      columns: [t.agentId, t.teamId],
      foreignColumns: [agents.id, agents.teamId],
    }),
    check('grant_hash_length', sql`length(${t.tokenHash}) = 64`),
    check('grant_scopes_json', json(t.scopes)),
  ],
);
export const agentCorrelations = pgTable(
  'agent_correlations',
  {
    id: text('id').primaryKey(),
    /** Append order, authoritative even when timestamps tie. */
    position: integer('position').notNull().generatedAlwaysAsIdentity(),
    agentId: text('agent_id').notNull(),
    teamId: text('team_id').notNull(),
    referenceKey: text('reference_key').notNull(),
    reference: text('reference').notNull(),
    providerSessionId: text('provider_session_id'),
    invocationId: text('invocation_id'),
    author: text('author').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.agentId, t.teamId],
      foreignColumns: [agents.id, agents.teamId],
    }),
    uniqueIndex('correlation_execution_owner').on(t.teamId, t.referenceKey),
    check('correlation_reference_json', json(t.reference)),
    check('correlation_author_json', json(t.author)),
  ],
);
export const agentAudit = pgTable(
  'agent_audit',
  {
    id: text('id').primaryKey(),
    agentId: text('agent_id').notNull(),
    teamId: text('team_id').notNull(),
    kind: text('kind').notNull(),
    author: text('author').notNull(),
    detail: text('detail').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.agentId, t.teamId],
      foreignColumns: [agents.id, agents.teamId],
    }),
    check('audit_json', sql`${json(t.author)} AND ${json(t.detail)}`),
  ],
);
export const agentRuntimeEvents = pgTable(
  'agent_runtime_events',
  {
    id: text('id').primaryKey(),
    /** Append order, authoritative even when timestamps tie. */
    position: integer('position').notNull().generatedAlwaysAsIdentity(),
    correlationId: text('correlation_id')
      .notNull()
      .references(() => agentCorrelations.id),
    state: text('state').notNull(),
    author: text('author').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    check(
      'runtime_state',
      sql`${t.state} IN ('unknown','active','waiting','succeeded','failed','stopped')`,
    ),
  ],
);

export const channelParticipants = pgTable(
  'channel_participants',
  {
    channelId: text('channel_id').notNull(),
    teamId: text('team_id').notNull(),
    memberKey: text('member_key').notNull(),
    humanId: text('human_id'),
    agentId: text('agent_id'),
    state: text('state').notNull(),
    /**
     * A person's read position: the newest message of the channel's
     * timeline they have seen (null before they have seen any). It only
     * moves forward.
     */
    readPosition: integer('read_position'),
    /** A person muted the channel: it neither notifies nor turns unread. */
    /**
     * How loud the channel is for this person: muted (nothing, never
     * unread), the default (what concerns them), or followed (every message).
     */
    level: text('level').notNull().default('default'),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.memberKey] }),
    foreignKey({
      columns: [t.channelId, t.teamId],
      foreignColumns: [channels.id, channels.teamId],
    }),
    foreignKey({
      columns: [t.humanId, t.teamId],
      foreignColumns: [memberships.humanId, memberships.teamId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.agentId, t.teamId],
      foreignColumns: [agents.id, agents.teamId],
    }),
    check(
      'participant_identity',
      sql`(${t.humanId} IS NOT NULL AND ${t.agentId} IS NULL AND ${t.memberKey} = 'human:' || ${t.humanId}) OR (${t.agentId} IS NOT NULL AND ${t.humanId} IS NULL AND ${t.memberKey} = 'agent:' || ${t.agentId})`,
    ),
    check('participant_state', sql`${t.state} IN ('joined','left','removed')`),
    check('participant_level', sql`${t.level} IN ('mute','default','follow')`),
    index('participant_visibility').on(
      t.teamId,
      t.memberKey,
      t.state,
      t.channelId,
    ),
  ],
);
export const topics = pgTable(
  'topics',
  {
    position: integer('position').primaryKey().generatedByDefaultAsIdentity(),
    id: text('id').notNull().unique(),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id),
    title: text('title').notNull(),
    author: text('author').notNull(),
    createdAt: text('created_at').notNull(),
    /**
     * For a thread people opened in T3 in the channel's project, which the
     * hub mirrors: its environment and thread, and T3's position after the
     * last item read. Null for every other topic.
     */
    t3EnvironmentId: text('t3_environment_id'),
    t3ThreadId: text('t3_thread_id'),
    t3AfterPosition: integer('t3_after_position'),
  },
  (t) => [
    unique('topic_channel_identity').on(t.id, t.channelId),
    index('topic_timeline').on(t.channelId, t.position),
    check('topic_title_bound', sql`length(trim(${t.title})) BETWEEN 1 AND 160`),
    uniqueIndex('topic_t3_thread').on(t.t3EnvironmentId, t.t3ThreadId),
    check(
      'topic_t3_thread_whole',
      sql`(${t.t3EnvironmentId} IS NULL) = (${t.t3ThreadId} IS NULL)`,
    ),
  ],
);
export const messages = pgTable(
  'messages',
  {
    position: integer('position').primaryKey().generatedByDefaultAsIdentity(),
    id: text('id').notNull().unique(),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id),
    topicId: text('topic_id'),
    author: text('author').notNull(),
    createdAt: text('created_at').notNull(),
    body: text('body').notNull(),
    sourceMessageId: text('source_message_id'),
    sourceEventId: text('source_event_id'),
    /** When its author last changed the body; null if never. */
    editedAt: text('edited_at'),
    /** When its author withdrew it, and the body was emptied; null if not. */
    withdrawnAt: text('withdrawn_at'),
  },
  (t) => [
    foreignKey({
      columns: [t.topicId, t.channelId],
      foreignColumns: [topics.id, topics.channelId],
    }),
    unique('message_channel_identity').on(t.id, t.channelId),
    index('message_channel_timeline').on(t.channelId, t.position),
    index('message_topic_timeline').on(t.channelId, t.topicId, t.position),
    // Empty only for a message of files alone (the post checks it has some).
    check('message_body_bound', sql`length(${t.body}) BETWEEN 0 AND 8000`),
  ],
);
/**
 * A file a person uploaded to a channel: what it is, and where its bytes are
 * (by SHA-256, so the same bytes are kept once). It belongs to a message once
 * one is posted with it; unbound, it goes after a day.
 */
export const attachments = pgTable(
  'attachments',
  {
    id: text('id').primaryKey(),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id),
    messageId: text('message_id'),
    uploader: text('uploader')
      .notNull()
      .references(() => humans.id),
    /** The uploader's key for this upload, so a retry gives the same one. */
    operationKey: text('operation_key').notNull(),
    name: text('name').notNull(),
    type: text('type').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
    width: integer('width'),
    height: integer('height'),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    unique('attachment_upload').on(t.uploader, t.channelId, t.operationKey),
    foreignKey({
      columns: [t.messageId, t.channelId],
      foreignColumns: [messages.id, messages.channelId],
    }),
    index('attachment_message').on(t.messageId),
    index('attachment_team').on(t.teamId),
    index('attachment_sha256').on(t.sha256),
    index('attachment_unbound')
      .on(t.createdAt)
      .where(sql`${t.messageId} IS NULL`),
    check('attachment_size', sql`${t.size} >= 0`),
  ],
);
/**
 * The audit of a removed attachment: who removed which file of which
 * message, and when; never its name or content. The message shows it.
 */
export const attachmentRemovals = pgTable(
  'attachment_removals',
  {
    attachmentId: text('attachment_id').primaryKey(),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id),
    channelId: text('channel_id').notNull(),
    messageId: text('message_id').notNull(),
    removedBy: text('removed_by')
      .notNull()
      .references(() => humans.id),
    removedAt: millis('removed_at').notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.messageId, t.channelId],
      foreignColumns: [messages.id, messages.channelId],
    }),
    index('attachment_removal_message').on(t.messageId),
  ],
);
/**
 * A removed file's copy still in a channel's folder: the hub asks the
 * provisioner to remove it until it has.
 */
export const attachmentUnplacings = pgTable('attachment_unplacings', {
  attachmentId: text('attachment_id').primaryKey(),
  directory: text('directory').notNull(),
  createdAt: millis('created_at').notNull(),
});
export const messageMentions = pgTable(
  'message_mentions',
  {
    messageId: text('message_id').notNull(),
    channelId: text('channel_id').notNull(),
    memberKey: text('member_key').notNull(),
    target: text('target').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.messageId, t.memberKey] }),
    foreignKey({
      columns: [t.messageId, t.channelId],
      foreignColumns: [messages.id, messages.channelId],
    }),
    foreignKey({
      columns: [t.channelId, t.memberKey],
      foreignColumns: [
        channelParticipants.channelId,
        channelParticipants.memberKey,
      ],
    }),
  ],
);
export const communicationOutbox = pgTable(
  'communication_outbox',
  {
    position: integer('position').primaryKey().generatedByDefaultAsIdentity(),
    id: text('id').notNull().unique(),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id),
    fact: text('fact').notNull(),
  },
  (t) => [
    index('outbox_channel_order').on(t.channelId, t.position),
    check('outbox_fact_json', json(t.fact)),
  ],
);
export const communicationOperations = pgTable(
  'communication_operations',
  {
    scope: text('scope').notNull(),
    operationKey: text('operation_key').notNull(),
    fingerprint: text('fingerprint').notNull(),
    result: text('result').notNull(),
  },
  (t) => [primaryKey({ columns: [t.scope, t.operationKey] })],
);

export const tasks = pgTable(
  'tasks',
  {
    position: integer('position').primaryKey().generatedByDefaultAsIdentity(),
    id: text('id').notNull().unique(),
    teamId: text('team_id').notNull(),
    channelId: text('channel_id').notNull(),
    topicId: text('topic_id'),
    title: text('title').notNull(),
    description: text('description').notNull(),
    criteria: text('criteria').notNull(),
    creator: text('creator').notNull(),
    acceptorHumanId: text('acceptor_human_id').notNull(),
    state: text('state').notNull(),
    status: text('status').notNull(),
    ownerKey: text('owner_key'),
    version: integer('version').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    /** The day it should be done by (YYYY-MM-DD); null if none. */
    due: text('due'),
    priority: text('priority').notNull().default('normal'),
    /** What its owner offered as proof when it last asked for review. */
    proof: text('proof'),
  },
  (t) => [
    foreignKey({
      columns: [t.channelId, t.teamId],
      foreignColumns: [channels.id, channels.teamId],
    }),
    foreignKey({
      columns: [t.topicId, t.channelId],
      foreignColumns: [topics.id, topics.channelId],
    }),
    foreignKey({
      columns: [t.acceptorHumanId, t.teamId],
      foreignColumns: [memberships.humanId, memberships.teamId],
    }),
    unique('task_channel_identity').on(t.id, t.channelId),
    index('task_channel_order').on(t.channelId, t.position),
    check('task_version_positive', sql`${t.version}>0`),
    check('task_priority', sql`${t.priority} IN ('high', 'normal', 'low')`),
    check('task_due', sql`${t.due} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`),
    check(
      'task_valid_state',
      sql`${json(t.state)} AND (${t.state}::jsonb ->> 'status') = ${t.status}`,
    ),
    check(
      'task_owner_state',
      sql`(${t.ownerKey} IS NULL AND (${t.state}::jsonb ->> 'owner') IS NULL AND ${t.status} IN ('proposed','cancelled')) OR (${t.ownerKey} IS NOT NULL AND ${t.status} IN ('in-progress','review-requested','awaiting-human','rework-requested','accepted','cancelled') AND ${t.ownerKey} = (${t.state}::jsonb -> 'owner' ->> 'kind') || ':' || (${t.state}::jsonb -> 'owner' ->> 'id'))`,
    ),
  ],
);
export const taskEvents = pgTable(
  'task_events',
  {
    position: integer('position').primaryKey().generatedByDefaultAsIdentity(),
    id: text('id')
      .notNull()
      .unique()
      .references(() => communicationOutbox.id),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id),
    version: integer('version').notNull(),
    event: text('event').notNull(),
  },
  (t) => [
    uniqueIndex('task_revision_event').on(t.taskId, t.version),
    index('task_history_order').on(t.taskId, t.position),
    check('task_event_json', json(t.event)),
  ],
);
export const taskExecutions = pgTable(
  'task_executions',
  {
    position: integer('position').primaryKey().generatedByDefaultAsIdentity(),
    id: text('id').notNull().unique(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id),
    referenceKey: text('reference_key').notNull(),
    reference: text('reference').notNull(),
    author: text('author').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('task_execution_reference').on(t.taskId, t.referenceKey),
    index('task_execution_order').on(t.taskId, t.position),
  ],
);
/** Pull requests said to belong to a task; immutable, like the task's audit. */
export const taskPullRequests = pgTable(
  'task_pull_requests',
  {
    position: integer('position').primaryKey().generatedByDefaultAsIdentity(),
    id: text('id').notNull().unique(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id),
    /** `owner/name#number`, lower-cased: one pull request however it is cased. */
    pullKey: text('pull_key').notNull(),
    repository: text('repository').notNull(),
    number: integer('number').notNull(),
    author: text('author').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('task_pull_request_once').on(t.taskId, t.pullKey),
    index('task_pull_request_order').on(t.taskId, t.position),
    index('task_pull_request_key').on(t.pullKey),
    check('task_pull_request_author_json', json(t.author)),
  ],
);
/**
 * What GitHub last said about each linked pull request, and when Kinmesh
 * last asked. The hub keeps it current; it is an observation, not a claim.
 */
export const githubPullRequests = pgTable(
  'github_pull_requests',
  {
    pullKey: text('pull_key').primaryKey(),
    observation: text('observation').notNull(),
    /** When Kinmesh last asked GitHub, answered or not. */
    checkedAt: millis('checked_at').notNull(),
  },
  (t) => [check('github_pull_request_json', json(t.observation))],
);

export const inboxCauses = pgTable(
  'inbox_causes',
  {
    eventId: text('event_id')
      .primaryKey()
      .references(() => communicationOutbox.id),
    rootId: text('root_id')
      .notNull()
      .references(() => communicationOutbox.id),
    depth: integer('depth').notNull(),
  },
  (t) => [check('inbox_depth', sql`${t.depth} BETWEEN 0 AND 5`)],
);
export const agentInbox = pgTable(
  'agent_inbox',
  {
    position: integer('position').primaryKey().generatedByDefaultAsIdentity(),
    id: text('id').notNull().unique(),
    eventId: text('event_id')
      .notNull()
      .references(() => communicationOutbox.id),
    teamId: text('team_id').notNull(),
    channelId: text('channel_id').notNull(),
    agentId: text('agent_id').notNull(),
    rootId: text('root_id')
      .notNull()
      .references(() => communicationOutbox.id),
    depth: integer('depth').notNull(),
    taskId: text('task_id'),
    messageId: text('message_id'),
    topicId: text('topic_id'),
    state: text('state').notNull(),
    generation: integer('generation').notNull().default(0),
    claimToken: text('claim_token'),
    leaseUntil: millis('lease_until').notNull().default(0),
    nextAttempt: millis('next_attempt').notNull(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: millis('expires_at').notNull(),
    launch: text('launch'),
    operationId: text('operation_id'),
    reference: text('reference'),
    resultMessageId: text('result_message_id').references(() => messages.id),
    reason: text('reason').notNull().default('enqueued'),
    /** When a person asked to stop it; kept once set. */
    stopRequestedAt: millis('stop_requested_at'),
    /** Its message steered a run another message started. */
    steered: boolean('steered').notNull().default(false),
    /**
     * While its run is under way in T3, what it is on: the step it is
     * taking, or what waits on a person's approval (`waiting`).
     */
    step: text('step'),
    stepWaiting: boolean('step_waiting').notNull().default(false),
  },
  (t) => [
    foreignKey({
      columns: [t.channelId, t.teamId],
      foreignColumns: [channels.id, channels.teamId],
    }),
    foreignKey({
      columns: [t.agentId, t.teamId],
      foreignColumns: [agents.id, agents.teamId],
    }),
    foreignKey({
      columns: [t.taskId, t.channelId],
      foreignColumns: [tasks.id, tasks.channelId],
    }),
    foreignKey({
      columns: [t.messageId, t.channelId],
      foreignColumns: [messages.id, messages.channelId],
    }),
    foreignKey({
      columns: [t.topicId, t.channelId],
      foreignColumns: [topics.id, topics.channelId],
    }),
    uniqueIndex('inbox_event_target').on(t.eventId, t.agentId),
    uniqueIndex('inbox_chain_target').on(t.rootId, t.agentId),
    index('inbox_due').on(t.state, t.nextAttempt, t.leaseUntil),
    index('inbox_agent_order').on(t.agentId, t.position),
    check(
      'inbox_state',
      sql`${t.state} IN ('ready','waiting','uncertain','acked','blocked','expired')`,
    ),
    check(
      'inbox_counters',
      sql`${t.generation} >= 0 AND ${t.attempts} >= 0 AND ${t.leaseUntil} >= 0 AND ${t.depth} BETWEEN 0 AND 4`,
    ),
    check(
      'inbox_claim',
      sql`(${t.claimToken} IS NULL AND ${t.leaseUntil}=0) OR (${t.claimToken} IS NOT NULL AND ${t.leaseUntil}>0)`,
    ),
    check(
      'inbox_ack',
      sql`(${t.state} = 'acked' AND ${t.resultMessageId} IS NOT NULL) OR (${t.state} != 'acked' AND ${t.resultMessageId} IS NULL)`,
    ),
  ],
);
export const inboxHistory = pgTable(
  'inbox_history',
  {
    position: integer('position').primaryKey().generatedByDefaultAsIdentity(),
    deliveryId: text('delivery_id')
      .notNull()
      .references(() => agentInbox.id),
    generation: integer('generation').notNull(),
    state: text('state').notNull(),
    reason: text('reason').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('inbox_history_order').on(t.deliveryId, t.position)],
);
export const inboxResults = pgTable(
  'inbox_results',
  {
    deliveryId: text('delivery_id')
      .primaryKey()
      .references(() => agentInbox.id),
    messageId: text('message_id')
      .notNull()
      .unique()
      .references(() => messages.id),
    correlationId: text('correlation_id')
      .notNull()
      .references(() => agentCorrelations.id),
    taskLinkId: text('task_link_id').references(() => taskExecutions.id),
    result: text('result').notNull(),
  },
  (t) => [check('inbox_result_json', json(t.result))],
);
/**
 * Each channel's folder in the space, where its T3 project is: named once,
 * from the channel, and kept, so renaming a channel never moves its files.
 */
export const channelSpaces = pgTable(
  'channel_spaces',
  {
    channelId: text('channel_id').primaryKey(),
    teamId: text('team_id').notNull(),
    directory: text('directory').notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.channelId, t.teamId],
      foreignColumns: [channels.id, channels.teamId],
    }).onDelete('cascade'),
    uniqueIndex('channel_space_directory').on(t.directory),
    check(
      'channel_space_directory_name',
      sql`${t.directory} ~ '^[a-z0-9][a-z0-9-]{0,79}$'`,
    ),
  ],
);
/**
 * The T3 project a channel is: one claimed from T3, where it was first, or
 * the channel's folder in the space, once a delivery found its project. The
 * hub mirrors the threads people open in it.
 */
export const channelProjects = pgTable(
  'channel_projects',
  {
    channelId: text('channel_id').primaryKey(),
    teamId: text('team_id').notNull(),
    environmentId: text('environment_id').notNull(),
    projectId: text('project_id').notNull(),
    /** Claimed from T3: its folder is the project's own, not the space's. */
    claimed: boolean('claimed').notNull(),
    /**
     * T3's "No project", where each new thread gets a scratch folder of its
     * own: agents' threads start there as scratch threads.
     */
    scratch: boolean('scratch').notNull().default(false),
    /**
     * The latest change to its threads the hub mirrored (T3's `updatedAt`);
     * null until it first looked.
     */
    mirroredUntil: text('mirrored_until'),
  },
  (t) => [
    foreignKey({
      columns: [t.channelId, t.teamId],
      foreignColumns: [channels.id, channels.teamId],
    }).onDelete('cascade'),
    uniqueIndex('channel_project_native').on(t.environmentId, t.projectId),
  ],
);
/** Worker liveness per configured binding: "a worker would claim this agent's wakes now". */
export const inboxBindings = pgTable(
  'inbox_bindings',
  {
    agentId: text('agent_id').primaryKey(),
    teamId: text('team_id').notNull(),
    lastSeenAt: millis('last_seen_at').notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.agentId, t.teamId],
      foreignColumns: [agents.id, agents.teamId],
    }),
  ],
);
/** One T3 connection per team, approved by its owner from the workspace. No secrets. */
export const t3Connections = pgTable('t3_connections', {
  teamId: text('team_id')
    .primaryKey()
    .references(() => teams.id),
  endpoint: text('endpoint').notNull(),
  environmentId: text('environment_id').notNull(),
  connectedAt: millis('connected_at').notNull(),
});
/**
 * The GitHub App a team connected: its name on GitHub and where it is
 * installed. Its private key is a hub-held secret, never in this row.
 */
export const githubConnections = pgTable('github_connections', {
  teamId: text('team_id')
    .primaryKey()
    .references(() => teams.id),
  slug: text('slug').notNull(),
  /** Null until the person chooses repositories for it on GitHub. */
  installationId: bigint('installation_id', { mode: 'number' }),
  account: text('account'),
  createdBy: text('created_by')
    .notNull()
    .references(() => humans.id),
  createdAt: millis('created_at').notNull(),
});
/**
 * Agents the hub's own worker serves. The token lives in a private file named
 * by the agent ID; this row holds no secret.
 */
export const managedBindings = pgTable(
  'managed_bindings',
  {
    agentId: text('agent_id').primaryKey(),
    teamId: text('team_id').notNull(),
    grantId: text('grant_id')
      .notNull()
      .references(() => agentGrants.id),
    providerId: text('provider_id').notNull(),
    /**
     * The agent's Team MCP credential that Kinmesh wrote into its Codex
     * home beside T3; null when it wrote none.
     */
    teamMcpGrantId: text('team_mcp_grant_id').references(() => agentGrants.id),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.agentId, t.teamId],
      foreignColumns: [agents.id, agents.teamId],
    }),
  ],
);
/** Last authenticated Team MCP request per agent: evidence, never authority. */
export const teamMcpPresence = pgTable(
  'team_mcp_presence',
  {
    agentId: text('agent_id').primaryKey(),
    teamId: text('team_id').notNull(),
    lastSeenAt: millis('last_seen_at').notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.agentId, t.teamId],
      foreignColumns: [agents.id, agents.teamId],
    }),
  ],
);

/**
 * What an agent, a correlation and a runtime event are, without the order
 * they were written in, which only sorts them.
 */
export const agentFields = {
  id: agents.id,
  teamId: agents.teamId,
  name: agents.name,
  role: agents.role,
  preferences: agents.preferences,
  memoryLocation: agents.memoryLocation,
  lifecycle: agents.lifecycle,
  createdAt: agents.createdAt,
  updatedAt: agents.updatedAt,
};
export const correlationFields = {
  id: agentCorrelations.id,
  agentId: agentCorrelations.agentId,
  teamId: agentCorrelations.teamId,
  referenceKey: agentCorrelations.referenceKey,
  reference: agentCorrelations.reference,
  providerSessionId: agentCorrelations.providerSessionId,
  invocationId: agentCorrelations.invocationId,
  author: agentCorrelations.author,
  createdAt: agentCorrelations.createdAt,
};
export const runtimeEventFields = {
  id: agentRuntimeEvents.id,
  correlationId: agentRuntimeEvents.correlationId,
  state: agentRuntimeEvents.state,
  author: agentRuntimeEvents.author,
  createdAt: agentRuntimeEvents.createdAt,
};
/**
 * A browser a person turned notifications on in: its Web Push endpoint and
 * keys, held by the session that turned them on, so signing out of it ends
 * them, and they last no longer than that session would.
 */
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    endpoint: text('endpoint').primaryKey(),
    humanId: text('human_id')
      .notNull()
      .references(() => humans.id, { onDelete: 'cascade' }),
    sessionHash: text('session_hash')
      .notNull()
      .references(() => sessions.tokenHash, { onDelete: 'cascade' }),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    index('push_subscription_human').on(t.humanId),
    index('push_subscription_session').on(t.sessionHash),
  ],
);
/**
 * Something that concerns a person, to be pushed to their browsers once it
 * is due, if it still does then. Recorded in the transaction of what caused
 * it, once per cause and person.
 */
export const notifications = pgTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    humanId: text('human_id')
      .notNull()
      .references(() => humans.id, { onDelete: 'cascade' }),
    teamId: text('team_id').notNull(),
    kind: text('kind').notNull(),
    /** What caused it: an outbox fact, or a delivery that got stuck. */
    source: text('source').notNull(),
    channelId: text('channel_id').notNull(),
    topicId: text('topic_id'),
    messageId: text('message_id'),
    taskId: text('task_id'),
    taskVersion: integer('task_version'),
    deliveryId: text('delivery_id'),
    state: text('state').notNull(),
    dueAt: millis('due_at').notNull(),
    /** When it goes to Feishu if it still concerns them; null once taken. */
    forwardAt: millis('forward_at'),
    /** The Feishu card it was sent as, and what it said, while it is open. */
    cardId: text('card_id'),
    card: text('card'),
    cardOpen: boolean('card_open').notNull().default(false),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    unique('notification_once').on(t.humanId, t.source),
    index('notification_due').on(t.state, t.dueAt),
    index('notification_forward').on(t.forwardAt),
    index('notification_card').on(t.cardOpen),
    check(
      'notification_kind',
      sql`${t.kind} IN ('reply','blocked','decide','task','mention','message')`,
    ),
    check(
      'notification_state',
      sql`${t.state} IN ('pending','sent','held','inapp')`,
    ),
  ],
);
/**
 * A person's reaction to a message, one of a small fixed set: added and
 * taken back, never woken on or notified about.
 */
export const messageReactions = pgTable(
  'message_reactions',
  {
    messageId: text('message_id').notNull(),
    channelId: text('channel_id').notNull(),
    humanId: text('human_id')
      .notNull()
      .references(() => humans.id),
    emoji: text('emoji').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.messageId, t.humanId, t.emoji] }),
    foreignKey({
      columns: [t.messageId, t.channelId],
      foreignColumns: [messages.id, messages.channelId],
    }),
    index('message_reaction_channel').on(t.channelId, t.messageId),
    check(
      'message_reaction_emoji',
      sql`${t.emoji} IN ('👍','👀','✅','🎉','❤️','😄')`,
    ),
  ],
);
/**
 * What a message said before its author edited or withdrew it, one row per
 * change, kept as it was written.
 */
export const messageEdits = pgTable(
  'message_edits',
  {
    position: integer('position').primaryKey().generatedByDefaultAsIdentity(),
    messageId: text('message_id').notNull(),
    channelId: text('channel_id').notNull(),
    kind: text('kind').notNull(),
    previousBody: text('previous_body').notNull(),
    editedBy: text('edited_by')
      .notNull()
      .references(() => humans.id),
    editedAt: text('edited_at').notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.messageId, t.channelId],
      foreignColumns: [messages.id, messages.channelId],
    }),
    index('message_edit_message').on(t.messageId, t.position),
    check('message_edit_kind', sql`${t.kind} IN ('edit', 'withdraw')`),
  ],
);
/** A message pinned in its channel: by whom and when, until unpinned. */
export const channelPins = pgTable(
  'channel_pins',
  {
    channelId: text('channel_id').notNull(),
    messageId: text('message_id').notNull(),
    pinnedBy: text('pinned_by')
      .notNull()
      .references(() => humans.id),
    pinnedAt: millis('pinned_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.messageId] }),
    foreignKey({
      columns: [t.messageId, t.channelId],
      foreignColumns: [messages.id, messages.channelId],
    }),
  ],
);
