import { z } from 'zod';
import { T3Author } from './agents.js';

/** How often the hub looks at its channels' projects in T3. */
export const MIRROR_EVERY_MS = 30_000;
/**
 * When a project is first found to be a channel's, the threads of it the hub
 * brings in: those changed in the last 14 days, the latest 20. Older ones stay in T3.
 */
export const BACKFILL_MS = 14 * 24 * 60 * 60 * 1000;
export const BACKFILL_THREADS = 20;

/** A thread in T3 as the mirror sees it. */
export interface NativeThread {
  threadId: string;
  title: string;
  createdBy: 'user' | 'agent' | 'system';
  model: string;
  updatedAt: string;
}
/** A thread item as the mirror reads it. */
export interface NativeItem {
  itemId: string;
  type: string;
  status: string;
  text: string | null;
  textTruncated: boolean;
  createdBy?: 'user' | 'agent' | 'system' | null | undefined;
  updatedAt?: string | null | undefined;
}
/** A message as it is mirrored. */
export interface MirroredMessage {
  itemId: string;
  author: T3Author;
  body: string;
  createdAt: string;
}

/**
 * Whether the hub mirrors a thread: one a person opened in T3. Threads an
 * agent opened (Kinmesh's own conversations, delegated work) are not.
 */
export const mirrors = (thread: NativeThread) => thread.createdBy === 'user';

/** A topic's title from a thread's: trimmed and within a title's limit. */
export function topicTitle(title: string) {
  const trimmed = title.replace(/\s+/g, ' ').trim();
  if (trimmed === '') return 'T3';
  return trimmed.length > 160 ? trimmed.slice(0, 159) + '…' : trimmed;
}

/**
 * What a thread's item becomes: a message once it is complete; `wait` while
 * it is still being written, so reading stops before it; `skip` for what
 * isn't a person's or an agent's message (a plan) or says nothing.
 */
export function itemMessage(
  item: NativeItem,
  thread: Pick<NativeThread, 'model'>,
  now: string,
): MirroredMessage | 'wait' | 'skip' {
  const said =
    item.type === 'user_message' || item.type === 'assistant_message';
  if (!said) return 'skip';
  if (item.status !== 'completed') return 'wait';
  const text = (item.text ?? '').replace(/\u0000/g, '').trim();
  if (text === '') return 'skip';
  const body = item.textTruncated
    ? text.slice(0, 7999).trimEnd() + '…'
    : text.slice(0, 8000);
  const author: T3Author =
    item.type === 'assistant_message'
      ? {
          kind: 't3',
          actor: 'agent',
          model: thread.model.slice(0, 200) || null,
        }
      : item.createdBy === 'user' || item.createdBy == null
        ? { kind: 't3', actor: 'user', model: null }
        : { kind: 't3', actor: 'agent', model: null };
  const at = item.updatedAt ?? '';
  return {
    itemId: item.itemId,
    author,
    body,
    createdAt: Number.isNaN(Date.parse(at)) ? now : new Date(at).toISOString(),
  };
}

/**
 * Whether a project's folder is a channel's folder in the space or inside
 * it: the folder's name is one of the path's parts.
 */
export const within = (workspaceRoot: string, directory: string) =>
  workspaceRoot.split('/').includes(directory);

/**
 * The team's projects in T3 that are no channel's, each with the threads
 * people opened in it, the most recently changed first.
 */
export const T3Projects = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      threads: z.array(
        z.strictObject({
          id: z.string(),
          title: z.string(),
          updatedAt: z.iso.datetime(),
        }),
      ),
    }),
  ),
});
/** A thread a person opened in T3, as it reads here: what was said. */
export const T3Thread = z.strictObject({
  title: z.string(),
  project: z.string(),
  environmentId: z.string(),
  threadId: z.string(),
  messages: z.array(
    z.strictObject({
      id: z.string(),
      author: T3Author,
      body: z.string(),
      createdAt: z.string(),
    }),
  ),
});
