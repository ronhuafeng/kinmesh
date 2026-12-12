import { useEffect } from 'react';
import type { Place } from './use-place.js';

const KEY = 'kinmesh:recent';
const KEEP = 8;

/** The places opened last, newest first, as search's command ids. */
export function readRecent(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(value)
      ? value
          .filter((id): id is string => typeof id === 'string')
          .slice(0, KEEP)
      : [];
  } catch {
    return [];
  }
}
function keep(id: string) {
  try {
    const ids = [id, ...readRecent().filter((old) => old !== id)];
    localStorage.setItem(KEY, JSON.stringify(ids.slice(0, KEEP)));
  } catch {
    // Without storage, search opens with nothing recent.
  }
}
/**
 * Keeps the places opened last on this device, for search to offer before
 * anything is typed: a channel, an agent's page, a task.
 */
export function useRecent(place: Place) {
  const { channel } = place.selection;
  const task = place.focus?.kind === 'task' ? place.focus.id : '';
  const agent = place.view === 'agent' ? place.agentId : '';
  useEffect(() => {
    if (channel) keep('channel-' + channel);
  }, [channel]);
  useEffect(() => {
    if (agent) keep('agent-' + agent);
  }, [agent]);
  useEffect(() => {
    if (task) keep('task-' + task);
  }, [task]);
}
