import type { FastifyInstance } from 'fastify';
import {
  openProjectReader,
  type ProjectReader,
} from '../adapters/t3/projects.js';
import type { Credential } from '../adapters/t3/oauth.js';
import { ExecutionFailure } from '../domain/execution.js';

/** Opens a reader on the T3 at this endpoint, with the credential runs use. */
export type OpenReader = (
  endpoint: string,
  environmentId: string,
  signal: AbortSignal,
) => Promise<ProjectReader>;

/**
 * Whether a failure is T3's answer over a working connection (no such
 * thread, a denied tool), not the connection failing.
 */
const answered = (error: unknown) =>
  error instanceof ExecutionFailure &&
  !['unavailable', 'authentication', 'cancelled'].includes(error.kind);

/** How long a connection nobody reads over stays open. */
const IDLE_MS = 60_000;

/**
 * Readers on a team's T3, with the credential its agents' runs use now.
 * One read-only connection per T3 is kept between reads, since connecting
 * costs several round trips to T3 and a read one: it is closed once idle,
 * when the credential changes, when it fails under a read, and with the hub.
 * A reader handed out is that connection for one request; closing it lets
 * the connection go idle.
 */
export function projectReaders(
  app: FastifyInstance,
  runCredential: (endpoint: string) => Credential | null,
): OpenReader {
  interface Kept {
    token: string;
    reader: Promise<ProjectReader>;
    idle: NodeJS.Timeout | undefined;
  }
  const kept = new Map<string, Kept>();
  const drop = (endpoint: string, one: Kept) => {
    if (kept.get(endpoint) === one) kept.delete(endpoint);
    clearTimeout(one.idle);
    void one.reader.then((reader) => reader.close()).catch(() => undefined);
  };
  app.addHook('onClose', () => {
    for (const [endpoint, one] of kept) drop(endpoint, one);
    return Promise.resolve();
  });
  return async (endpoint, environmentId, signal) => {
    const credential = runCredential(endpoint);
    if (credential?.environmentId !== environmentId)
      throw new Error('Unavailable');
    const token = credential.tokens.access_token;
    let one = kept.get(endpoint);
    if (one && one.token !== token) {
      drop(endpoint, one);
      one = undefined;
    }
    if (one === undefined) {
      one = { token, reader: openProjectReader(credential), idle: undefined };
      kept.set(endpoint, one);
    }
    const mine = one;
    clearTimeout(mine.idle);
    /** A read over the kept connection; a failed one closes it. */
    const over = async <T>(read: (reader: ProjectReader) => Promise<T>) => {
      try {
        return await read(await mine.reader);
      } catch (error) {
        if (!answered(error)) drop(endpoint, mine);
        throw error;
      }
    };
    await over(() => Promise.resolve());
    return {
      projects: (s) => over((r) => r.projects(s ?? signal)),
      threads: (projectId, cursor, s) =>
        over((r) => r.threads(projectId, cursor, s ?? signal)),
      messages: (threadId, after, s) =>
        over((r) => r.messages(threadId, after, s ?? signal)),
      close: () => {
        if (kept.get(endpoint) === mine) {
          clearTimeout(mine.idle);
          mine.idle = setTimeout(() => {
            drop(endpoint, mine);
          }, IDLE_MS);
          mine.idle.unref();
        }
        return Promise.resolve();
      },
    };
  };
}
