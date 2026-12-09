import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { Database } from './database.js';
import { transactional } from './transactional.js';
import * as s from './schema.js';
import { MessageId, TopicId } from '../domain/communication.js';
import type { T3Author } from '../domain/agents.js';
import type { MirroredMessage } from '../domain/t3-mirror.js';
import { now } from './channel-values.js';
import type { Facts } from './facts.js';
import type { MirroredChannel } from './projects.js';

/**
 * The same ID each time for the same thing in T3, so mirroring it again
 * finds what it made: a UUID (version 8) from a hash of what names it.
 */
function mirroredId(...parts: string[]) {
  const hex = createHash('sha256').update(parts.join('\u0000')).digest('hex');
  const variant = ((parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '8' + hex.slice(13, 16),
    variant + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join('-');
}
const someoneInT3: T3Author = { kind: 't3', actor: 'user', model: null };

/**
 * The threads people open in a channel's T3 project, kept as its topics and
 * their messages: written by the hub alone, from what T3 says.
 */
export function mirroredThreadRepository(d: Database, facts: Facts) {
  const { q, atomic } = transactional(d);
  return {
    /**
     * The topic a thread is, made the first time with the thread's title
     * and renamed when T3 renames it; where its next read starts.
     */
    threadTopic(
      channel: MirroredChannel,
      thread: { threadId: string; title: string },
      announce: boolean,
    ) {
      return atomic(async () => {
        const [found] = await q()
          .select({
            id: s.topics.id,
            title: s.topics.title,
            afterPosition: s.topics.t3AfterPosition,
          })
          .from(s.topics)
          .where(
            and(
              eq(s.topics.t3EnvironmentId, channel.environmentId),
              eq(s.topics.t3ThreadId, thread.threadId),
            ),
          )
          .limit(1);
        if (found !== undefined) {
          if (found.title !== thread.title)
            await q()
              .update(s.topics)
              .set({ title: thread.title })
              .where(eq(s.topics.id, found.id));
          return {
            topicId: TopicId.parse(found.id),
            afterPosition: found.afterPosition,
          };
        }
        const id = TopicId.parse(
          mirroredId('topic', channel.environmentId, thread.threadId),
        );
        await q()
          .insert(s.topics)
          .values({
            id,
            channelId: channel.channelId,
            title: thread.title,
            author: JSON.stringify(someoneInT3),
            createdAt: now(),
            t3EnvironmentId: channel.environmentId,
            t3ThreadId: thread.threadId,
          });
        if (announce)
          await facts.factBy(
            someoneInT3,
            channel.teamId,
            channel.channelId,
            `t3:${id}`,
            'topic.created',
            { topicId: id },
          );
        return { topicId: id, afterPosition: null };
      });
    },
    /**
     * A thread's messages, mirrored once each into its topic, and where the
     * next read starts. Announced, each is a message like any other: it tells
     * whoever wants every message, and wakes no agent.
     */
    mirror(
      channel: MirroredChannel,
      topicId: TopicId,
      messages: MirroredMessage[],
      afterPosition: number | null,
      announce: boolean,
    ) {
      return atomic(async () => {
        for (const m of messages) {
          const id = MessageId.parse(
            mirroredId('message', channel.environmentId, m.itemId),
          );
          const [inserted] = await q()
            .insert(s.messages)
            .values({
              id,
              channelId: channel.channelId,
              topicId,
              body: m.body,
              author: JSON.stringify(m.author),
              createdAt: m.createdAt,
              sourceMessageId: null,
              sourceEventId: null,
            })
            .onConflictDoNothing()
            .returning({ id: s.messages.id });
          if (inserted && announce)
            await facts.factBy(
              m.author,
              channel.teamId,
              channel.channelId,
              `t3:${id}`,
              'message.posted',
              { messageId: id, topicId },
            );
        }
        await q()
          .update(s.topics)
          .set({ t3AfterPosition: afterPosition })
          .where(eq(s.topics.id, topicId));
      });
    },
  };
}
