import { and, eq, isNull } from 'drizzle-orm';
import type { z } from 'zod';
import type { Database } from './database.js';
import { transactional } from './transactional.js';
import * as s from './schema.js';
import { ChannelId, TeamId } from '../domain/contracts.js';

type ChannelId = z.infer<typeof ChannelId>;

/** A channel that is a T3 project, as the hub mirrors it. */
export interface MirroredChannel {
  channelId: ChannelId;
  teamId: TeamId;
  environmentId: string;
  projectId: string;
  mirroredUntil: string | null;
}

/**
 * Which T3 project each channel is: claimed from T3, or found for its
 * folder in the space; and how far the hub has mirrored its threads.
 */
export function projectRepository(d: Database) {
  const { q } = transactional(d);
  return {
    /**
     * Channels in use that are T3 projects of their team's T3, with the
     * team's connection: what the hub mirrors.
     */
    async mirrored() {
      const rows = await q()
        .select({
          channelId: s.channelProjects.channelId,
          teamId: s.channelProjects.teamId,
          environmentId: s.channelProjects.environmentId,
          projectId: s.channelProjects.projectId,
          mirroredUntil: s.channelProjects.mirroredUntil,
          endpoint: s.t3Connections.endpoint,
        })
        .from(s.channelProjects)
        .innerJoin(s.channels, eq(s.channels.id, s.channelProjects.channelId))
        .innerJoin(
          s.t3Connections,
          and(
            eq(s.t3Connections.teamId, s.channelProjects.teamId),
            eq(s.t3Connections.environmentId, s.channelProjects.environmentId),
          ),
        )
        .where(isNull(s.channels.archivedAt));
      return rows.map((r) => ({
        ...r,
        channelId: ChannelId.parse(r.channelId),
        teamId: TeamId.parse(r.teamId),
      }));
    },
    /**
     * Channels with a folder in the space whose T3 project isn't known yet,
     * with their team's connection.
     */
    async unlinked() {
      const rows = await q()
        .select({
          channelId: s.channelSpaces.channelId,
          teamId: s.channelSpaces.teamId,
          directory: s.channelSpaces.directory,
          endpoint: s.t3Connections.endpoint,
          environmentId: s.t3Connections.environmentId,
        })
        .from(s.channelSpaces)
        .innerJoin(
          s.t3Connections,
          eq(s.t3Connections.teamId, s.channelSpaces.teamId),
        )
        .leftJoin(
          s.channelProjects,
          eq(s.channelProjects.channelId, s.channelSpaces.channelId),
        )
        .where(isNull(s.channelProjects.channelId));
      return rows.map((r) => ({ ...r, teamId: TeamId.parse(r.teamId) }));
    },
    /** A channel's folder in the space is this T3 project. */
    async link(
      channelId: string,
      teamId: TeamId,
      environmentId: string,
      projectId: string,
    ) {
      await q()
        .insert(s.channelProjects)
        .values({ channelId, teamId, environmentId, projectId, claimed: false })
        .onConflictDoNothing();
    },
    /**
     * The team's projects that are channels already: by ID, and the space's
     * folders by name, which may not be linked yet.
     */
    async taken(teamId: TeamId) {
      const projects = await q()
        .select({ projectId: s.channelProjects.projectId })
        .from(s.channelProjects)
        .where(eq(s.channelProjects.teamId, teamId));
      const spaces = await q()
        .select({ directory: s.channelSpaces.directory })
        .from(s.channelSpaces)
        .where(eq(s.channelSpaces.teamId, teamId));
      return {
        projectIds: new Set(projects.map((p) => p.projectId)),
        directories: new Set(spaces.map((p) => p.directory)),
      };
    },
    /** The project a channel was claimed from, where its threads start. */
    async claimed(channelId: string) {
      const [row] = await q()
        .select({
          environmentId: s.channelProjects.environmentId,
          projectId: s.channelProjects.projectId,
          scratch: s.channelProjects.scratch,
        })
        .from(s.channelProjects)
        .where(
          and(
            eq(s.channelProjects.channelId, channelId),
            eq(s.channelProjects.claimed, true),
          ),
        )
        .limit(1);
      return row ?? null;
    },
    /** The latest change to the channel's threads now mirrored. */
    async advance(channelId: string, mirroredUntil: string) {
      await q()
        .update(s.channelProjects)
        .set({ mirroredUntil })
        .where(eq(s.channelProjects.channelId, channelId));
    },
  };
}
