import { eq } from 'drizzle-orm';
import { z } from 'zod';
import * as s from './schema.js';
import type { Database } from './database.js';
import { HumanId } from '../domain/contracts.js';

/** The granted scope list; hundreds of user scopes take ~25 bytes each. */
export const FEISHU_SCOPE_LIMIT = 65_536;
const Scope = z.string().max(FEISHU_SCOPE_LIMIT);

/**
 * People who let agents use Feishu as them: what Feishu granted and since
 * when. The tokens themselves are hub-held files; no row holds a secret.
 * The hub itself asks, for a person already known, so no principal.
 */
export function feishuAuthorizationRepository(d: Database) {
  const { q } = d;
  return {
    /** The person's authorization, connected now with what Feishu granted. */
    async keep(humanId: HumanId, scope: string, now: number) {
      const row = { scope: Scope.parse(scope), connectedAt: now };
      await q()
        .insert(s.feishuAuthorizations)
        .values({ humanId: HumanId.parse(humanId), ...row })
        .onConflictDoUpdate({
          target: s.feishuAuthorizations.humanId,
          set: row,
        });
    },
    /** What the person granted and since when, or null when they did not. */
    async of(
      humanId: HumanId,
    ): Promise<{ connectedAt: number; scope: string } | null> {
      const [row] = await q()
        .select({
          connectedAt: s.feishuAuthorizations.connectedAt,
          scope: s.feishuAuthorizations.scope,
        })
        .from(s.feishuAuthorizations)
        .where(eq(s.feishuAuthorizations.humanId, HumanId.parse(humanId)))
        .limit(1);
      return row ?? null;
    },
    /** Ends the person's authorization; true if there was one. */
    async forget(humanId: HumanId) {
      const done = await q()
        .delete(s.feishuAuthorizations)
        .where(eq(s.feishuAuthorizations.humanId, HumanId.parse(humanId)));
      return done.count === 1;
    },
  };
}
