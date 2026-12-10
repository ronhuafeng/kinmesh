import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { api } from '../shared/api.js';
import { T3Projects, T3Thread } from '../../src/domain/t3-projects.js';

/**
 * What T3 last answered, by path, for as long as the page lives: a place
 * opened again shows it at once while T3 is asked anew. `null` is a read
 * that failed; nothing is kept past a failure.
 */
const held = new Map<string, { answer: unknown; at: number } | null>();
/** An answer this new is what T3 says now: it isn't asked again. */
const FRESH_MS = 5000;
const asking = new Map<string, Promise<void>>();
const watching = new Set<() => void>();
const watch = (changed: () => void) => {
  watching.add(changed);
  return () => {
    watching.delete(changed);
  };
};

/** Asks T3 for a path, once at a time, and holds what it answers. */
function ask(path: string) {
  if (asking.has(path)) return;
  const last = held.get(path);
  if (last && Date.now() - last.at < FRESH_MS) return;
  asking.set(
    path,
    api(path)
      .then(
        (answer: unknown) => {
          held.set(path, { answer, at: Date.now() });
        },
        () => {
          held.set(path, null);
        },
      )
      .finally(() => {
        asking.delete(path);
        for (const changed of watching) changed();
      }),
  );
}

/**
 * What T3 holds at a path: what was last read there, at once, and what it
 * answers now once it does. Undefined until the first answer, null when it
 * can't be read.
 */
export function useT3<T>(path: string, parse: (raw: unknown) => T) {
  useEffect(() => {
    ask(path);
  }, [path]);
  const read = useSyncExternalStore(watch, () => held.get(path));
  return useMemo(() => {
    if (!read) return read;
    try {
      return parse(read.answer);
    } catch {
      return null;
    }
    // What was read says what is shown; `parse` is the same each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read]);
}

const projectsPath = (teamId: string) => `/api/teams/${teamId}/t3/projects`;

/** The team's projects in T3, each with the threads people opened in it. */
export const useProjects = (teamId: string) =>
  useT3(projectsPath(teamId), (raw) => T3Projects.parse(raw));

/** Reads the team's projects ahead, so 项目 opens with them. */
export function readProjectsAhead(teamId: string) {
  ask(projectsPath(teamId));
}

const threadPath = (teamId: string, project: string, thread: string) =>
  `${projectsPath(teamId)}/${encodeURIComponent(project)}/threads/${encodeURIComponent(thread)}`;

/** What was said in a thread a person opened in one of those projects. */
export const useThread = (teamId: string, project: string, thread: string) =>
  useT3(threadPath(teamId, project, thread), (raw) => T3Thread.parse(raw));

/**
 * Reads a thread ahead, as its row is pointed at or reached, so it opens
 * read; one read before is not read again for this.
 */
export function readThreadAhead(
  teamId: string,
  project: string,
  thread: string,
) {
  const path = threadPath(teamId, project, thread);
  if (!held.get(path)) ask(path);
}
