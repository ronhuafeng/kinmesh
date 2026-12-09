import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { Database } from './database.js';
import { transactional } from './transactional.js';
import * as s from './schema.js';
import { ChannelId, TeamId } from '../domain/contracts.js';

type ChannelId = z.infer<typeof ChannelId>;

/** A channel and the T3 project its folder is, as the hub mirrors it. */
export interface MirroredChannel {
  channelId: ChannelId;
  teamId: TeamId;
  environmentId: string;
  projectId: string;
  mirroredUntil: string | null;
}

/** A channel with a folder in the space, and its team's T3. */
export type SpaceChannel = Omit<MirroredChannel, 'projectId'> & {
  directory: string;
  endpoint: string;
  archived: boolean;
};

/**
 * Channels' folders in the space, which say what T3 project each is, and
 * how far the hub has mirrored that project's threads.
 */
export function projectRepository(d: Database) {
  const { q } = transactional(d);
  return {
    /** Channels with a folder in the space, with their team's connection. */
    async spaces(): Promise<SpaceChannel[]> {
      const rows = await q()
        .select({
          channelId: s.channelSpaces.channelId,
          teamId: s.channelSpaces.teamId,
          directory: s.channelSpaces.directory,
          mirroredUntil: s.channelSpaces.mirroredUntil,
          archivedAt: s.channels.archivedAt,
          endpoint: s.t3Connections.endpoint,
          environmentId: s.t3Connections.environmentId,
        })
        .from(s.channelSpaces)
        .innerJoin(s.channels, eq(s.channels.id, s.channelSpaces.channelId))
        .innerJoin(
          s.t3Connections,
          eq(s.t3Connections.teamId, s.channelSpaces.teamId),
        );
      return rows.map(({ archivedAt, ...r }) => ({
        ...r,
        channelId: ChannelId.parse(r.channelId),
        teamId: TeamId.parse(r.teamId),
        archived: archivedAt !== null,
      }));
    },
    /** The latest change to a channel's project's threads now mirrored. */
    async advance(channelId: ChannelId, mirroredUntil: string) {
      await q()
        .update(s.channelSpaces)
        .set({ mirroredUntil })
        .where(eq(s.channelSpaces.channelId, channelId));
    },
  };
}
