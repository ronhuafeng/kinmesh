import type { z } from 'zod';
import { ExecutionFailure } from '../../domain/execution.js';
import {
  Descriptor,
  Projects,
  ThreadMessages,
  Threads,
  ValidatedTools,
  reply,
} from './contracts.js';
import type { Credential } from './oauth.js';
import { SdkWire } from './sdk.js';

/** The tools reading a team's projects and their threads calls. */
export const PROJECT_TOOLS = [
  't3_environment_read',
  't3_project_list',
  't3_thread_list',
  't3_thread_read',
] as const;
/** A page bound, so a list that grows while it is read ends. */
const PAGES = 20;

export type Project = z.infer<typeof Projects>['projects'][number];
export type ThreadSummary = z.infer<typeof Threads>['threads'][number];
export type MessagePage = z.infer<typeof ThreadMessages>;
/**
 * Reads a T3's projects and the threads in them, over a read-only
 * connection: nothing it calls changes T3.
 */
export interface ProjectReader {
  /** The projects in use: neither archived nor deleted. */
  projects(signal?: AbortSignal): Promise<Project[]>;
  /** A page of a project's threads, the most recently changed first. */
  threads(
    projectId: string,
    cursor: number | null,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof Threads>>;
  /** A page of a thread's messages after a position, in order. */
  messages(
    threadId: string,
    afterPosition: number | null,
    signal?: AbortSignal,
  ): Promise<MessagePage>;
  close(): Promise<void>;
}
/** Most of an item's text a mirrored message takes: a message's limit. */
export const MAX_TEXT = 8000;

/** Connects to the credential's T3 and checks it is the environment named. */
export async function openProjectReader(
  credential: Credential,
  signal?: AbortSignal,
): Promise<ProjectReader> {
  const wire = new SdkWire(credential, {
    readOnly: true,
    ...(signal ? { signal } : {}),
  });
  try {
    const tools = new ValidatedTools(wire, await wire.list(), PROJECT_TOOLS);
    const descriptor = reply(
      Descriptor,
      await tools.call('t3_environment_read', {}, signal),
    );
    if (descriptor.environmentId !== credential.environmentId)
      throw new ExecutionFailure('incompatible');
    return {
      async projects(signal) {
        const found: Project[] = [];
        let cursor: number | undefined;
        for (let page = 0; page < PAGES; page++) {
          const result = reply(
            Projects,
            await tools.call(
              't3_project_list',
              { limit: 100, ...(cursor === undefined ? {} : { cursor }) },
              signal,
            ),
          );
          found.push(
            ...result.projects.filter((p) => !p.deletedAt && !p.archivedAt),
          );
          if (result.nextCursor == null || result.nextCursor === cursor) break;
          cursor = result.nextCursor;
        }
        return found;
      },
      async threads(projectId, cursor, signal) {
        return reply(
          Threads,
          await tools.call(
            't3_thread_list',
            {
              projectId,
              limit: 20,
              ...(cursor === null ? {} : { cursor }),
            },
            signal,
          ),
        );
      },
      async messages(threadId, afterPosition, signal) {
        return reply(
          ThreadMessages,
          await tools.call(
            't3_thread_read',
            {
              threadId,
              view: 'messages',
              limit: 50,
              runLimit: 1,
              maxCharsPerItem: MAX_TEXT,
              ...(afterPosition === null ? {} : { afterPosition }),
            },
            signal,
          ),
        );
      },
      close: () => wire.close(),
    };
  } catch (error) {
    await wire.close();
    throw error;
  }
}
