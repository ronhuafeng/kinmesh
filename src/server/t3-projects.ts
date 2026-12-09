import type { FastifyInstance } from 'fastify';
import { posix } from 'node:path';
import { z } from 'zod';
import { TeamId } from '../domain/contracts.js';
import { Mutation } from '../domain/communication.js';
import { DomainError } from '../domain/errors.js';
import {
  openProjectReader,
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
/**
 * T3's "No project": the folder its scratch threads are made in,
 * `<T3 data>/scratch`, which T3's MCP marks no other way.
 */
const isScratch = (p: Project) => posix.basename(p.workspaceRoot) === 'scratch';
const TeamPath = z.strictObject({ teamId: TeamId });
const ProjectPath = TeamPath.extend({ projectId: z.string().min(1).max(256) });
/** A project's name as a channel's: its title, else its folder's name. */
const channelName = (p: Project) =>
  [p.title?.trim(), posix.basename(p.workspaceRoot)]
    .find((name) => name !== undefined && name !== '')
    ?.replace(/\s+/g, ' ')
    .slice(0, 80)
    .trim() ?? 'T3';

/**
 * The projects in the team's T3 that aren't channels yet, and claiming one
 * as a channel of its own: private, with the person who claimed it.
 */
export function registerT3Projects(
  app: FastifyInstance,
  store: Store,
  open: OpenReader,
) {
  /** The team's projects in T3, read for a person of the team. */
  const read = async (
    request: Parameters<typeof principal>[0],
    teamId: TeamId,
  ) => {
    const connection = await store.t3Connections.connection(
      principal(request),
      teamId,
    );
    if (connection === null) throw new DomainError('conflict');
    const reader = await open(
      connection.endpoint,
      connection.environmentId,
      AbortSignal.timeout(8000),
    );
    try {
      return {
        projects: await reader.projects(),
        taken: await store.projects.taken(teamId),
      };
    } finally {
      await reader.close();
    }
  };
  /** A channel's folder in the space, linked to its project or not yet. */
  const inSpace = (p: Project, taken: { directories: Set<string> }) =>
    taken.directories.has(posix.basename(p.workspaceRoot));
  app.get('/api/teams/:teamId/t3/projects', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { teamId } = TeamPath.parse(request.params);
    let found;
    try {
      found = await read(request, teamId);
    } catch (error) {
      if (error instanceof DomainError) throw error;
      request.log.warn({ error }, 't3_projects_unavailable');
      return reply.code(503).send({ error: 'T3 projects unavailable' });
    }
    const { projects, taken } = found;
    return {
      items: projects
        .filter((p) => !taken.projectIds.has(p.id) && !inSpace(p, taken))
        .map((p) => ({ id: p.id, name: channelName(p) })),
    };
  });
  app.post(
    '/api/teams/:teamId/t3/projects/:projectId/claim',
    async (request, reply) => {
      const { teamId, projectId } = ProjectPath.parse(request.params);
      const { operationKey } = Mutation.parse(request.body);
      let found;
      try {
        found = await read(request, teamId);
      } catch (error) {
        if (error instanceof DomainError) throw error;
        request.log.warn({ error }, 't3_projects_unavailable');
        return reply.code(503).send({ error: 'T3 projects unavailable' });
      }
      const project = found.projects.find((p) => p.id === projectId);
      // Gone from T3, or a channel's folder in the space. One claimed
      // already is refused when the claim is recorded, unless this is the
      // same claim asked again.
      if (project === undefined || inSpace(project, found.taken))
        throw new DomainError('conflict');
      return reply
        .code(201)
        .send(
          await store.channels.createChannel(
            principal(request),
            teamId,
            { operationKey, name: channelName(project), visibility: 'private' },
            { id: projectId, scratch: isScratch(project) },
          ),
        );
    },
  );
}
