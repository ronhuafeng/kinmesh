import { z } from 'zod';

/**
 * Someone in a thread in T3. T3 doesn't say which person wrote there, so
 * every person is the one `user`; the agent answering is named by the model
 * its thread runs.
 */
export const T3Author = z.strictObject({
  kind: z.literal('t3'),
  actor: z.enum(['user', 'agent']),
  /** The thread's model, for the agent; null for a person. */
  model: z.string().min(1).max(200).nullable(),
});
export type T3Author = z.infer<typeof T3Author>;

/** A thread in T3 as it is read here. */
export interface NativeThread {
  threadId: string;
  title: string;
  createdBy: 'user' | 'agent' | 'system';
  model: string;
  updatedAt: string;
}
/** A thread's item as it is read here. */
export interface NativeItem {
  itemId: string;
  type: string;
  status: string;
  text: string | null;
  textTruncated: boolean;
  createdBy?: 'user' | 'agent' | 'system' | null | undefined;
  updatedAt?: string | null | undefined;
}
/** What was said in a thread, as it reads here. */
export interface Said {
  itemId: string;
  author: T3Author;
  body: string;
  createdAt: string;
}

/**
 * Whether a thread is shown: one a person opened in T3. Threads an agent
 * opened (Kinmesh's own conversations, delegated work) are not.
 */
export const openedByPerson = (thread: NativeThread) =>
  thread.createdBy === 'user';

/** A thread's title as shown: trimmed and within a title's limit. */
export function threadTitle(title: string) {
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
): Said | 'wait' | 'skip' {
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
 * Whether a project is a channel's: its folder is the channel's folder in
 * the space, which is named like no other.
 */
export const folderOf = (workspaceRoot: string, directory: string) =>
  workspaceRoot.split('/').at(-1) === directory;

/**
 * The team's projects in T3, each with the threads people opened in it,
 * the most recently changed first.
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
