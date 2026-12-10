import type { FastifyInstance, FastifyRequest } from 'fastify';
import { posix } from 'node:path';
import { z } from 'zod';
import { TeamId } from '../domain/contracts.js';
import { DomainError } from '../domain/errors.js';
import {
  T3Projects,
  T3Thread,
  itemMessage,
  openedByPerson,
  threadTitle,
  folderOf,
} from '../domain/t3-projects.js';
import {
  openProjectReader,
  type MessagePage,
  type Project,
  type ProjectReader,
} from '../adapters/t3/projects.js';
import type { Credential } from '../adapters/t3/oauth.js';
import type { Store } from '../persistence/store.js';
import { principal } from './principals.js';

/** Opens a reader on the T3 at this endpoint, with the credential runs use. */
export type OpenReader = (
  endpoint: string,
  environmentId: string,
  signal: AbortSignal,
) => Promise<ProjectReader>;

/** Readers on a team's T3, with the credential its agents' runs use now. */
export function projectReaders(
  runCredential: (endpoint: string) => Credential | null,
): OpenReader {
  return async (endpoint, environmentId, signal) => {
    const credential = runCredential(endpoint);
    if (credential?.environmentId !== environmentId)
      throw new Error('Unavailable');
    return openProjectReader(credential, signal);
  };
}
const TeamPath = z.strictObject({ teamId: TeamId });
const ThreadPath = TeamPath.extend({
  projectId: z.string().min(1).max(256),
  threadId: z.string().min(1).max(256),
});
/** Page bounds, so a list or thread that grows while it is read ends. */
const THREAD_PAGES = 10;
const MESSAGE_PAGES = 20;
/** A project in T3 with the name it goes by here. */
export interface Shown {
  project: Project;
  name: string;
}
/** A project's own name: its title, else its folder's name. */
const ownName = (p: Project) =>
  [p.title?.trim(), posix.basename(p.workspaceRoot)]
    .find((name) => name !== undefined && name !== '')
    ?.replace(/\s+/g, ' ')
    .trim() ?? 'T3';

/**
 * The projects a person may read, each by its name: a channel's folder's
 * project goes by the channel's name, and is left out for someone who isn't
 * in that channel.
 */
export const shown = (
  projects: Project[],
  folders: { directory: string; channel: string | null }[],
): Shown[] =>
  projects.flatMap((project) => {
    const folder = folders.find((f) =>
      folderOf(project.workspaceRoot, f.directory),
    );
    if (folder === undefined) return [{ project, name: ownName(project) }];
    return folder.channel === null ? [] : [{ project, name: folder.channel }];
  });

/** Each project with the threads people opened in it, the latest first. */
export async function listProjects(reader: ProjectReader, projects: Shown[]) {
  // Every project is asked at once: the wait is the slowest one's, not
  // their sum.
  const items = await Promise.all(
    projects.map(async ({ project, name }) => ({
      id: project.id,
      name,
      threads: (await reader.threads(project.id, null)).threads
        .filter(openedByPerson)
        .map((t) => ({
          id: t.threadId,
          title: threadTitle(t.title),
          updatedAt: t.updatedAt,
        })),
    })),
  );
  // A project nobody opened a thread in has nothing to read.
  return T3Projects.parse({
    items: items.filter((p) => p.threads.length > 0),
  });
}

/**
 * What was said in a thread a person opened in one of these projects.
 * Nothing else is read: an agent's thread may be a private channel's
 * conversation.
 */
export async function readThread(
  reader: ProjectReader,
  projects: Shown[],
  environmentId: string,
  projectId: string,
  threadId: string,
) {
  const project = projects.find((p) => p.project.id === projectId);
  if (project === undefined) throw new DomainError('not-found');
  // Its first messages are asked for while it is looked up, and dropped
  // unread if it isn't one to show.
  const first = Promise.resolve().then(() => reader.messages(threadId, null));
  first.catch(() => undefined);
  let thread;
  let cursor: number | null = null;
  for (let page = 0; page < THREAD_PAGES && !thread; page++) {
    const listed = await reader.threads(projectId, cursor);
    thread = listed.threads.find(
      (t) => t.threadId === threadId && openedByPerson(t),
    );
    if (listed.nextCursor === null || listed.nextCursor === cursor) break;
    cursor = listed.nextCursor;
  }
  if (thread === undefined) throw new DomainError('not-found');
  const messages = [];
  let after: number | null = null;
  pages: for (let page = 0; page < MESSAGE_PAGES; page++) {
    const read: MessagePage =
      page === 0 ? await first : await reader.messages(threadId, after);
    let next: number | null = after;
    for (const item of read.items) {
      const said = itemMessage(item, thread, new Date().toISOString());
      // Still being written: it reads whole the next time.
      if (said === 'wait') break pages;
      if (said !== 'skip')
        messages.push({
          id: said.itemId,
          author: said.author,
          body: said.body,
          createdAt: said.createdAt,
        });
      next = item.position;
    }
    if (!read.hasMore || next === after) break;
    after = next;
  }
  return T3Thread.parse({
    title: threadTitle(thread.title),
    project: project.name,
    environmentId,
    threadId,
    messages,
  });
}

/**
 * The team's projects in T3, for every person of the team to read (a
 * channel's, for those in the channel): the threads people opened in them,
 * and what was said in one. Read from T3 as asked; nothing of it is kept
 * here.
 */
export function registerT3Projects(
  app: FastifyInstance,
  store: Store,
  open: OpenReader,
) {
  /** Reads the team's T3 for a person of the team; null when it is away. */
  const reading = async <T>(
    request: FastifyRequest,
    teamId: TeamId,
    read: (
      reader: ProjectReader,
      projects: Shown[],
      environmentId: string,
    ) => Promise<T>,
  ) => {
    const person = principal(request);
    const connection = await store.t3Connections.connection(person, teamId);
    if (connection === null) throw new DomainError('conflict');
    const folders = await store.projects.folders(person, teamId);
    let reader;
    try {
      reader = await open(
        connection.endpoint,
        connection.environmentId,
        AbortSignal.timeout(8000),
      );
    } catch (error) {
      request.log.warn({ error }, 't3_projects_unavailable');
      return null;
    }
    try {
      return await read(
        reader,
        shown(await reader.projects(), folders),
        connection.environmentId,
      );
    } catch (error) {
      if (error instanceof DomainError) throw error;
      request.log.warn({ error }, 't3_projects_unavailable');
      return null;
    } finally {
      await reader.close();
    }
  };
  app.get('/api/teams/:teamId/t3/projects', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { teamId } = TeamPath.parse(request.params);
    const found = await reading(request, teamId, listProjects);
    return found ?? reply.code(503).send({ error: 'T3 projects unavailable' });
  });
  app.get(
    '/api/teams/:teamId/t3/projects/:projectId/threads/:threadId',
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const { teamId, projectId, threadId } = ThreadPath.parse(request.params);
      const found = await reading(
        request,
        teamId,
        (reader, projects, environmentId) =>
          readThread(reader, projects, environmentId, projectId, threadId),
      );
      return (
        found ?? reply.code(503).send({ error: 'T3 projects unavailable' })
      );
    },
  );
}
