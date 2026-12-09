import { and, eq } from 'drizzle-orm';
import type { Database } from './database.js';
import { transactional } from './transactional.js';
import * as s from './schema.js';
import type { TeamId } from '../domain/contracts.js';
import type { Principal } from '../domain/agents.js';
import { memberKey } from '../domain/communication.js';
import { principalMember as member } from '../domain/tasks.js';

/**
 * The team's channels' folders in the space, which say what T3 project each
 * channel is.
 */
export function projectRepository(d: Database) {
  const { q } = transactional(d);
  return {
    /**
     * Each folder by name, with its channel's name for someone in that
     * channel while it is in use; null otherwise, so a channel one isn't in
     * is not told.
     */
    async folders(p: Principal, teamId: TeamId) {
      const rows = await q()
        .select({
          directory: s.channelSpaces.directory,
          name: s.channels.name,
          archivedAt: s.channels.archivedAt,
          state: s.channelParticipants.state,
        })
        .from(s.channelSpaces)
        .innerJoin(s.channels, eq(s.channels.id, s.channelSpaces.channelId))
        .leftJoin(
          s.channelParticipants,
          and(
            eq(s.channelParticipants.channelId, s.channelSpaces.channelId),
            eq(s.channelParticipants.memberKey, memberKey(member(p))),
          ),
        )
        .where(eq(s.channelSpaces.teamId, teamId));
      return rows.map((r) => ({
        directory: r.directory,
        channel: r.archivedAt === null && r.state === 'joined' ? r.name : null,
      }));
    },
  };
}
