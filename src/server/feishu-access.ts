import { existsSync } from 'node:fs';
import type { Store } from '../persistence/store.js';
import type { HumanId } from '../domain/contracts.js';
import { FeishuFailure, type Feishu, type FeishuGrant } from './feishu.js';
import {
  feishuTokenFile,
  readFeishuToken,
  removeFeishuToken,
  writeFeishuToken,
  type FeishuToken,
} from '../runtime/managed.js';

/** An access token this close to its end is renewed before it is used. */
const MARGIN_MS = 5 * 60 * 1000;
/** How often a renewal starts over when another hub changed the tokens meanwhile. */
const ATTEMPTS = 3;

/**
 * The Feishu user tokens of people who let agents use Feishu as them. The
 * tokens are hub-held files; the store says who authorized and when.
 */
export interface FeishuAccess {
  /** Keeps what Feishu granted the person, replacing what they had. */
  keep(humanId: HumanId, grant: FeishuGrant, now: number): Promise<void>;
  /**
   * An access token valid for at least five more minutes, renewed if it
   * must be; null when the person has none or Feishu no longer renews it.
   * Throws when Feishu cannot renew it now, which keeps the authorization.
   */
  token(humanId: HumanId, now: number): Promise<string | null>;
  /** Ends the person's authorization; true if there was any of it. */
  forget(humanId: HumanId): Promise<boolean>;
}

const tokenOf = (
  grant: FeishuGrant,
  now: number,
  kept: FeishuToken | null,
): FeishuToken => ({
  accessToken: grant.accessToken,
  accessExpiresAt: now + grant.expiresIn * 1000,
  // Feishu sends a new refresh token with each renewal; when it sends none,
  // the one kept still holds.
  ...(grant.refreshToken === null
    ? {
        refreshToken: kept?.refreshToken ?? null,
        refreshExpiresAt: kept?.refreshExpiresAt ?? null,
      }
    : {
        refreshToken: grant.refreshToken,
        refreshExpiresAt:
          grant.refreshExpiresIn === null
            ? null
            : now + grant.refreshExpiresIn * 1000,
      }),
  scope: grant.scope,
});
/** Whether the file still holds the tokens read before. */
const same = (a: FeishuToken, b: FeishuToken) =>
  a.accessToken === b.accessToken && a.refreshToken === b.refreshToken;
/** A token valid for long enough, or null. */
const fresh = (kept: FeishuToken, now: number) =>
  kept.accessExpiresAt - now >= MARGIN_MS ? kept.accessToken : null;

export function feishuAccess(
  directory: string,
  store: Store,
  feishu: Feishu,
): FeishuAccess {
  /**
   * What changes a person's authorization runs one at a time for them:
   * keeping, forgetting and renewing. A refresh token is used up by a
   * renewal, so a second at once would be refused and end the
   * authorization; a renewal must not bring back what was just forgotten;
   * and half of an authorization being kept is never mistaken for a stray.
   */
  const chains = new Map<HumanId, Promise<void>>();
  function serially<T>(humanId: HumanId, work: () => Promise<T>): Promise<T> {
    const run = (chains.get(humanId) ?? Promise.resolve()).then(work);
    const done = run.then(
      () => undefined,
      () => undefined,
    );
    chains.set(humanId, done);
    void done.then(() => {
      if (chains.get(humanId) === done) chains.delete(humanId);
    });
    return run;
  }
  /** Only inside the person's chain. */
  async function forget(humanId: HumanId) {
    // Gone whatever it holds, even a file that cannot be read.
    const file = existsSync(feishuTokenFile(directory, humanId));
    removeFeishuToken(directory, humanId);
    const row = await store.feishuAuthorizations.forget(humanId);
    return file || row;
  }
  /**
   * Forgets the authorization if the file still holds `kept`. Another hub
   * on the same state may have renewed it meanwhile: then the tokens it
   * left are answered instead, and nothing is forgotten.
   */
  async function forgetUnlessRenewed(humanId: HumanId, kept: FeishuToken) {
    const current = readFeishuToken(directory, humanId);
    if (current !== null && !same(current, kept)) return current;
    await forget(humanId);
    return null;
  }
  /** Only inside the person's chain: the token, renewed if it must be. */
  async function settle(humanId: HumanId, now: number) {
    // Read again: whoever went before may have kept, renewed or forgotten.
    const row = await store.feishuAuthorizations.of(humanId);
    let kept = readFeishuToken(directory, humanId);
    if (row === null || kept === null) {
      // Half of an authorization is none: what is left of it goes. In the
      // chain, it is never one being kept.
      if (row !== null || kept !== null) await forget(humanId);
      return null;
    }
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const valid = fresh(kept, now);
      if (valid !== null) return valid;
      if (
        kept.refreshToken === null ||
        (kept.refreshExpiresAt !== null && kept.refreshExpiresAt <= now)
      ) {
        // No renewal is possible.
        kept = await forgetUnlessRenewed(humanId, kept);
        if (kept === null) return null;
        continue;
      }
      // Throws when Feishu cannot renew it now: the authorization stays.
      const renewed = await feishu.refresh(kept.refreshToken);
      if (renewed === null) {
        kept = await forgetUnlessRenewed(humanId, kept);
        if (kept === null) return null;
        continue;
      }
      const current = readFeishuToken(directory, humanId);
      if (current === null) return null;
      if (!same(current, kept)) {
        // Another hub replaced the tokens meanwhile: theirs stand.
        kept = current;
        continue;
      }
      writeFeishuToken(directory, humanId, tokenOf(renewed, now, kept));
      return renewed.accessToken;
    }
    throw new FeishuFailure('refresh', 0);
  }
  return {
    keep: (humanId, grant, now) =>
      serially(humanId, async () => {
        writeFeishuToken(directory, humanId, tokenOf(grant, now, null));
        await store.feishuAuthorizations.keep(humanId, grant.scope, now);
      }),
    async token(humanId, now) {
      // A valid token is answered without waiting on anyone; anything
      // else is settled in the person's chain.
      const row = await store.feishuAuthorizations.of(humanId);
      const kept = readFeishuToken(directory, humanId);
      if (row === null && kept === null) return null;
      if (row !== null && kept !== null) {
        const valid = fresh(kept, now);
        if (valid !== null) return valid;
      }
      return serially(humanId, () => settle(humanId, now));
    },
    forget: (humanId) => serially(humanId, () => forget(humanId)),
  };
}
