import type { z } from 'zod';
import type { Author, MessageAuthor } from '../../src/domain/agents.js';
import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';

/** A member of the team by kind and ID, however a record writes it. */
export interface Someone {
  kind: 'human' | 'agent';
  id: string;
}
export function someoneOf(who: Someone | z.infer<typeof Author>): Someone {
  if ('id' in who) return who;
  return who.kind === 'human'
    ? { kind: 'human', id: who.humanId }
    : { kind: 'agent', id: who.agentId };
}
/**
 * A member's name: a person's as Feishu gives it (their handle until then),
 * an agent's, or the plain word for its kind.
 */
export function memberName(
  who: Someone | z.infer<typeof MessageAuthor> | null,
  data: WorkspaceSnapshot,
): string {
  if (!who) return '未分配';
  if (who.kind === 't3') return t3Name(who);
  const { kind, id } = someoneOf(who);
  if (kind === 'human')
    return (
      data.people.find((person) => person.id === id)?.name ??
      (id === data.human.id ? data.human.name : '成员')
    );
  return data.agents.find((agent) => agent.id === id)?.name ?? '智能体';
}
/**
 * Someone in T3, whom T3 doesn't name: a person there is T3's user, the
 * agent answering is the model its thread runs.
 */
function t3Name(who: Extract<z.infer<typeof MessageAuthor>, { kind: 't3' }>) {
  return who.actor === 'user' ? 'T3 用户' : (who.model ?? 'T3 智能体');
}
/**
 * The face a message's author shows: a member's own, found by their ID, or
 * for someone in T3 the face of a person or an agent, without a picture.
 */
export function authorFace(who: z.infer<typeof MessageAuthor>): {
  kind: 'human' | 'agent';
  id?: string;
} {
  if (who.kind === 't3')
    return { kind: who.actor === 'user' ? 'human' : 'agent' };
  return who.kind === 'human'
    ? { kind: 'human', id: who.humanId }
    : { kind: 'agent', id: who.agentId };
}
/**
 * A topic's title wherever the workspace has it: among those it names (the
 * open one, its tasks' and messages') or the channel's topic list; null
 * when it has none.
 */
export function topicTitle(data: WorkspaceSnapshot, id: string | null) {
  if (id === null) return null;
  const named = (t: { id: string }) => t.id === id;
  return (
    (data.namedTopics.find(named) ?? data.topics.items.find(named))?.title ??
    null
  );
}
/**
 * The other people: in the open channel when there is one, otherwise the
 * whole team. You are not among them.
 */
export function otherPeople(data: WorkspaceSnapshot) {
  return data.people.filter(
    (person) =>
      person.id !== data.human.id &&
      (data.channel === null || data.joinedHumanIds.includes(person.id)),
  );
}
/** The agents in the open channel. */
export function joinedAgents(data: WorkspaceSnapshot) {
  return data.agents.filter((agent) => data.joinedAgentIds.includes(agent.id));
}
