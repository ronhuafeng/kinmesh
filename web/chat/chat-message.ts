import type { z } from 'zod';
import type { Message } from '../../src/domain/communication.js';

export type ChatMessage = z.infer<typeof Message>;
/** Which files a message carries, to tell two of the same text apart. */
export const filesOf = (m: ChatMessage) =>
  m.attachments.map((a) => a.id).join(' ');
export const mine = (m: ChatMessage | undefined, me: string) =>
  m?.author.kind === 'human' && m.author.humanId === me;
/** Whether two authors are the same one. */
export const sameAuthorOf = (
  a: ChatMessage['author'],
  b: ChatMessage['author'],
) =>
  a.kind === 'human'
    ? b.kind === 'human' && a.humanId === b.humanId
    : a.kind === 'agent'
      ? b.kind === 'agent' && a.agentId === b.agentId
      : b.kind === 't3' && a.actor === b.actor && a.model === b.model;
