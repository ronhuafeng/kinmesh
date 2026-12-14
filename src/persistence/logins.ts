import type { Database } from './database.js';
import { eq, and, gt, lte } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import * as tables from './schema.js';
import { digest } from './database.js';
import { HumanId, LOGIN_STATE_MS } from '../domain/contracts.js';

/**
 * Returns from Feishu under way: sign-ins, and signed-in people letting
 * agents use Feishu as them. The state travels to Feishu and back; the
 * database keeps its digest, and it is good for one return within ten
 * minutes. An authorization's state also keeps the scopes left for its
 * next round, which never reach the browser.
 */
export function loginRepository(d: Database) {
  const { q } = d;
  return {
    /**
     * A new state; `humanId` names the person an authorization is for, and
     * `rest` the user scopes its next round asks for.
     */
    async begin(
      now: number,
      humanId: HumanId | null = null,
      rest: readonly string[] = [],
    ) {
      const state = randomBytes(32).toString('base64url');
      await q()
        .delete(tables.loginStates)
        .where(lte(tables.loginStates.expiresAt, now));
      await q()
        .insert(tables.loginStates)
        .values({
          stateHash: digest(state),
          expiresAt: now + LOGIN_STATE_MS,
          humanId: humanId === null ? null : HumanId.parse(humanId),
          rest: rest.length === 0 ? null : rest.join(' '),
        });
      return state;
    },
    /**
     * Uses up a state: who it was begun for (null for a sign-in) and the
     * scopes left for the next round, or null when no such state is
     * waiting.
     */
    async finish(
      state: unknown,
      now: number,
    ): Promise<{ humanId: HumanId | null; rest: string[] } | null> {
      if (typeof state !== 'string' || state === '') return null;
      const [row] = await q()
        .delete(tables.loginStates)
        .where(
          and(
            eq(tables.loginStates.stateHash, digest(state)),
            gt(tables.loginStates.expiresAt, now),
          ),
        )
        .returning({
          humanId: tables.loginStates.humanId,
          rest: tables.loginStates.rest,
        });
      if (row === undefined) return null;
      return {
        humanId: row.humanId === null ? null : HumanId.parse(row.humanId),
        rest: row.rest === null ? [] : row.rest.split(' '),
      };
    },
  };
}
