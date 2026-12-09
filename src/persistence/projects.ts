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
 * Which T3 projects each channel is: its folder in the space and the
 * projects made inside it; and how far the hub has mirrored their threads.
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
    /** Channels with a folder in the space, with their team's connection. */
    async spaces() {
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
        );
      return rows.map((r) => ({ ...r, teamId: TeamId.parse(r.teamId) }));
    },
    /** A project in T3 is this channel's: once, whoever asks again. */
    async link(
      channelId: string,
      teamId: TeamId,
      environmentId: string,
      projectId: string,
    ) {
      await q()
        .insert(s.channelProjects)
        .values({ channelId, teamId, environmentId, projectId })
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
    /** The latest change to a channel's project's threads now mirrored. */
    async advance(channel: MirroredChannel, mirroredUntil: string) {
      await q()
        .update(s.channelProjects)
        .set({ mirroredUntil })
        .where(
          and(
            eq(s.channelProjects.channelId, channel.channelId),
            eq(s.channelProjects.projectId, channel.projectId),
          ),
        );
    },
  };
}
