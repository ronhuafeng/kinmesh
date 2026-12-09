import type { FastifyInstance } from 'fastify';
import {
  BACKFILL_MS,
  BACKFILL_THREADS,
  MIRROR_EVERY_MS,
  itemMessage,
  mirrors,
  topicTitle,
  within,
  type MirroredMessage,
  type NativeThread,
} from '../domain/t3-mirror.js';
import type { ProjectReader } from '../adapters/t3/projects.js';
import type { MirroredChannel } from '../persistence/projects.js';
import type { Store } from '../persistence/store.js';
import { describeFailure } from '../diagnostics.js';
import type { OpenReader } from './t3-projects.js';

/** Page bounds, so a list or thread that grows while it is read ends. */
const THREAD_PAGES = 10;
const MESSAGE_PAGES = 20;

/**
 * The threads of a channel's project that changed since it was last
 * mirrored, oldest first, and the latest change among all its threads.
 * The first time, only those of the last days, the latest few.
 */
export async function changedThreads(
  reader: ProjectReader,
  channel: MirroredChannel,
  now: number,
  signal?: AbortSignal,
) {
  const first = channel.mirroredUntil === null;
  const since =
    channel.mirroredUntil === null
      ? now - BACKFILL_MS
      : Date.parse(channel.mirroredUntil);
  const changed: NativeThread[] = [];
  let latest = channel.mirroredUntil;
  let cursor: number | null = null;
  // T3 lists the most recently changed first: the first one not changed
  // since ends the look.
  pages: for (let page = 0; page < THREAD_PAGES; page++) {
    const result = await reader.threads(channel.projectId, cursor, signal);
    for (const thread of result.threads) {
      const at = Date.parse(thread.updatedAt);
      if (first ? at < since : at <= since) break pages;
      if (latest === null || at > Date.parse(latest)) latest = thread.updatedAt;
      if (!mirrors(thread)) continue;
      changed.push(thread);
      if (first && changed.length >= BACKFILL_THREADS) break pages;
    }
    if (result.nextCursor === null || result.nextCursor === cursor) break;
    cursor = result.nextCursor;
  }
  return { threads: changed.reverse(), latest, first };
}

/**
 * A thread's messages after where its topic was read to, mirrored into it.
 * Reading stops before a message still being written, so it is read whole
 * the next time.
 */
export async function mirrorThread(
  store: Store,
  reader: ProjectReader,
  channel: MirroredChannel,
  thread: NativeThread,
  announce: boolean,
  signal?: AbortSignal,
) {
  const { topicId, afterPosition } = await store.mirroredThreads.threadTopic(
    channel,
    { threadId: thread.threadId, title: topicTitle(thread.title) },
    announce,
  );
  let after = afterPosition;
  for (let page = 0; page < MESSAGE_PAGES; page++) {
    const read = await reader.messages(thread.threadId, after, signal);
    const messages: MirroredMessage[] = [];
    let waiting = false;
    let next = after;
    for (const item of read.items) {
      const said = itemMessage(item, thread, new Date().toISOString());
      if (said === 'wait') {
        waiting = true;
        break;
      }
      if (said !== 'skip') messages.push(said);
      next = item.position;
    }
    if (next !== after || messages.length > 0)
      await store.mirroredThreads.mirror(
        channel,
        topicId,
        messages,
        next,
        announce,
      );
    if (waiting || !read.hasMore || next === after) return;
    after = next;
  }
}

/** One look at a channel's project: its changed threads, mirrored. */
export async function mirrorChannel(
  store: Store,
  reader: ProjectReader,
  channel: MirroredChannel,
  now: number,
  signal?: AbortSignal,
) {
  const { threads, latest, first } = await changedThreads(
    reader,
    channel,
    now,
    signal,
  );
  // What was there before the project was found to be the channel's comes
  // in quietly;
  // what people write in T3 after, like any message.
  for (const thread of threads)
    await mirrorThread(store, reader, channel, thread, !first, signal);
  if (latest !== null && latest !== channel.mirroredUntil)
    await store.projects.advance(channel, latest);
}

/**
 * A team's channels with a folder in the space, each made the channel of
 * its folder's project and of any project made inside that folder.
 */
export async function linkProjects(
  store: Store,
  reader: ProjectReader,
  channels: Awaited<ReturnType<Store['projects']['spaces']>>,
  signal?: AbortSignal,
) {
  for (const project of await reader.projects(signal)) {
    const channel = channels.find((c) =>
      within(project.workspaceRoot, c.directory),
    );
    if (channel)
      await store.projects.link(
        channel.channelId,
        channel.teamId,
        channel.environmentId,
        project.id,
      );
  }
}

/**
 * Keeps the channels that are T3 projects in step with T3 while the hub
 * runs: each look links the space's channels to their projects, then
 * mirrors the threads people opened in every channel's project. One team's
 * T3 being away keeps the others going.
 */
export function startT3Mirror(
  app: FastifyInstance,
  store: Store,
  open: OpenReader,
) {
  const stop = new AbortController();
  let looking = false;
  /** One reader per team's T3 for a look, closed after it. */
  const withReader = async (
    endpoint: string,
    environmentId: string,
    use: (reader: ProjectReader) => Promise<void>,
  ) => {
    const reader = await open(endpoint, environmentId, stop.signal);
    try {
      await use(reader);
    } finally {
      await reader.close();
    }
  };
  const look = async () => {
    if (looking || stop.signal.aborted) return;
    looking = true;
    try {
      const spaces = Map.groupBy(
        await store.projects.spaces(),
        (c) => c.teamId,
      );
      for (const channels of spaces.values()) {
        const [one] = channels;
        if (one === undefined) continue;
        const { endpoint, environmentId } = one;
        try {
          await withReader(endpoint, environmentId, (reader) =>
            linkProjects(store, reader, channels, stop.signal),
          );
        } catch (error) {
          app.log.warn(describeFailure(error), 't3_mirror_link_failed');
        }
      }
      const mirrored = Map.groupBy(
        await store.projects.mirrored(),
        (c) => c.teamId,
      );
      for (const channels of mirrored.values()) {
        const [one] = channels;
        if (one === undefined) continue;
        const { endpoint, environmentId } = one;
        try {
          await withReader(endpoint, environmentId, async (reader) => {
            for (const channel of channels)
              await mirrorChannel(
                store,
                reader,
                channel,
                Date.now(),
                stop.signal,
              );
          });
        } catch (error) {
          app.log.warn(describeFailure(error), 't3_mirror_failed');
        }
      }
    } catch (error) {
      app.log.error(describeFailure(error), 't3_mirror_failed');
    } finally {
      looking = false;
    }
  };
  void look();
  const timer = setInterval(() => void look(), MIRROR_EVERY_MS);
  timer.unref();
  app.addHook('onClose', () => {
    stop.abort();
    clearInterval(timer);
    return Promise.resolve();
  });
}
