import { Avatar } from '../shared/faces.js';
import { MemberMenu } from './menus.js';
import { Presence } from '../shared/faces.js';
import { type ReactElement } from 'react';
import { otherPeople } from '../shared/names.js';
import { workerConnected } from '../shared/format.js';
import { levelOf } from '../shared/levels.js';
import { OpenTopics } from './open-topics.js';
import { useNavigation, useScreen, useActions } from './contexts.js';

/**
 * The others in the open channel and whoever else you have a conversation
 * with, people then agents; a row opens them. A person's row is your
 * own conversation with them, the one place it is listed: unread in
 * semibold, muted in the muted ink, its topics under it while it is open.
 */
export function PeopleList() {
  const { agentId, view, setView, openAgent } = useNavigation();
  const { data, channel, channelPath, directWith, channelAgents } = useScreen();
  const { openDirect, removeMember, notify } = useActions();
  /** Your own conversation with each person you have one with. */
  const conversationWith = new Map<string, string>(
    data.direct.map((d) => [d.humanId, d.channelId]),
  );
  /**
   * A member's row: its menu sets how loud your conversation with them is
   * and, in a channel that isn't that conversation, takes them out of it.
   */
  const memberRow = (
    member: { kind: 'human' | 'agent'; id: string },
    name: string,
    row: ReactElement,
  ) => {
    const conversation =
      member.kind === 'human' ? conversationWith.get(member.id) : undefined;
    return (
      <MemberMenu
        name={name}
        {...(conversation
          ? {
              conversation: {
                data,
                channelId: conversation,
                onFailed: notify,
              },
            }
          : {})}
        {...(channel &&
        channelPath &&
        !directWith.has(channel.id) &&
        (member.kind === 'agent' ||
          data.joinedHumanIds.some((id) => id === member.id))
          ? {
              removeFrom: {
                channelName: channel.name,
                onRemove: () => {
                  removeMember(member, name);
                },
              },
            }
          : {})}
      >
        {row}
      </MemberMenu>
    );
  };
  // The open channel's people, then anyone else you have a conversation
  // with: their row is the one place it is listed, whatever is open.
  const here = otherPeople(data);
  const people = [
    ...here,
    ...data.people.filter(
      (p) =>
        p.id !== data.human.id &&
        conversationWith.has(p.id) &&
        !here.some((h) => h.id === p.id),
    ),
  ];
  const unread = (channelId: string | undefined) =>
    data.latest.find((l) => l.channelId === channelId)?.unread === true;
  const muted = (channelId: string | undefined) =>
    channelId !== undefined && levelOf(data, channelId) === 'mute';
  return (
    <section className="people" aria-label={channel ? '本频道成员' : '成员'}>
      {/* A line, not a heading: what follows plainly belongs to
                      the channel above. */}
      <hr className="nav-separator" />
      <ul>
        {/* You know you are here: the list is the others. A
                        person has no page of their own: their row opens your
                        own conversation with them. */}
        {people.map((person) => (
          <li key={person.id}>
            {memberRow(
              { kind: 'human', id: person.id },
              person.name,
              // A person's face opens your own conversation.
              <button
                className="person"
                aria-pressed={
                  channel !== null && directWith.get(channel.id) === person.id
                }
                data-unread={
                  unread(conversationWith.get(person.id)) ? 'true' : undefined
                }
                data-muted={
                  muted(conversationWith.get(person.id)) ? 'true' : undefined
                }
                onClick={() => {
                  openDirect(person.id);
                }}
              >
                <Avatar
                  kind="human"
                  name={person.name}
                  id={person.id}
                  size="sm"
                />
                <span className="person-name">{person.name}</span>
                {unread(conversationWith.get(person.id)) && (
                  <span className="visually-hidden">未读</span>
                )}
                {muted(conversationWith.get(person.id)) && (
                  <span className="visually-hidden">已静音</span>
                )}
                <Presence online={person.online} dot />
              </button>,
            )}
            {channel !== null && directWith.get(channel.id) === person.id && (
              <OpenTopics />
            )}
          </li>
        ))}
        {channelAgents.map((agent) => (
          <li key={agent.id}>
            {memberRow(
              { kind: 'agent', id: agent.id },
              agent.name,
              <button
                className="person"
                aria-pressed={view === 'agent' && agentId === agent.id}
                onClick={() => {
                  openAgent(agent.id);
                }}
              >
                <Avatar
                  kind="agent"
                  name={agent.name}
                  id={agent.id}
                  size="sm"
                />
                <span className="person-name">{agent.name}</span>
                <Presence online={workerConnected(data.wake, agent.id)} dot />
              </button>,
            )}
          </li>
        ))}
      </ul>
      {channel && channelAgents.length === 0 && (
        <button
          className="link-button"
          onClick={() => {
            setView('team');
          }}
        >
          添加智能体
        </button>
      )}
    </section>
  );
}
