import type { Agent } from '../../src/domain/agents.js';
import type {
  ExecutionSnapshot,
  WorkspaceSnapshot,
} from '../../src/workspace/contracts.js';
import { useFeishuAuthorization } from '../shared/feishu.js';
import { repositoriesOf, useGitHubStatus } from '../shared/github.js';
import { Group, OpenRow, Row } from '../shared/list.js';
import { useCodexHome } from './codex-home.js';
import { Fragment } from 'react';
import { useAction } from '../shared/api.js';
import { Notice } from '../shared/forms.js';
import { PlaceLink } from '../shared/place-link.js';
import { type WorkLinks, channelLabel } from './agent-work.js';

/**
 * What the agent can reach beyond answering, each known only where it is
 * so: Kinmesh's own tools once it has used them, the team's GitHub, and
 * Feishu as the person who asks, where Kinmesh writes the agent's home.
 */
export function useReach(agent: Agent, data: WorkspaceSnapshot) {
  const codexHome = useCodexHome(data.team.id, agent.id);
  const github = useGitHubStatus(data.team.id);
  const feishuHere = data.feishuForAgents && codexHome !== null;
  const you = useFeishuAuthorization();
  return {
    kinmesh: data.teamMcp.some((p) => p.agentId === agent.id),
    github: github.status,
    /** Feishu as the asker: null where the agent has no way to it. */
    feishu: feishuHere ? (you.status?.state ?? null) : null,
  };
}
export type Reach = ReturnType<typeof useReach>;

/**
 * Where the agent can be asked: here when it is in this channel, else the
 * first channel it is in; null when it is in none.
 */
export function askWhere(
  agent: Agent,
  data: WorkspaceSnapshot,
  activity: ExecutionSnapshot | null,
) {
  if (agent.lifecycle !== 'active') return null;
  const here =
    data.channel && data.joinedAgentIds.includes(agent.id)
      ? data.channel
      : null;
  if (here)
    return {
      id: here.id,
      label: channelLabel({ ...here, directWith: null }, data),
    };
  const first = activity?.channels[0];
  return first ? { id: first.id, label: channelLabel(first, data) } : null;
}

/**
 * What the agent reaches, as a person would say it: the channels it is in,
 * each opening it (and joining the one a person came from, when it can't
 * be asked there yet); Kinmesh's own tools once it has used them, else only
 * its replies; the team's GitHub; Feishu as the person who asks.
 */
export function AgentReach({
  agent,
  data,
  activity,
  channelPath,
  reach,
  links,
  onDone,
}: {
  agent: Agent;
  data: WorkspaceSnapshot;
  activity: ExecutionSnapshot | null;
  channelPath: string | null;
  reach: Reach;
  links: WorkLinks;
  onDone: () => void;
}) {
  const join = useAction();
  const here = data.channel;
  const joinable =
    here !== null &&
    channelPath !== null &&
    agent.lifecycle === 'active' &&
    !data.channelArchived &&
    !data.joinedAgentIds.includes(agent.id);
  const channels = activity?.channels ?? [];
  const github = reach.github;
  const githubShown = github !== null && github.state !== 'unreachable';
  return (
    <Group title="它能接触到">
      {(channels.length > 0 || joinable) && (
        <Row label="频道">
          <span className="reach-channels">
            {channels.map((c, index) => (
              <Fragment key={c.id}>
                {index > 0 && '、'}
                <PlaceLink
                  href={links.channel(c.id)}
                  onOpen={() => {
                    links.openChannel(c.id);
                  }}
                >
                  {channelLabel(c, data)}
                </PlaceLink>
              </Fragment>
            ))}
          </span>
          {joinable && (
            <button
              type="button"
              className="link-button"
              disabled={join.disabled || join.busy}
              onClick={() => {
                void join
                  .send(channelPath + '/participants/invite', {
                    member: { kind: 'agent', id: agent.id },
                  })
                  .then((ok) => {
                    if (ok) onDone();
                  });
              }}
            >
              加入 {channelLabel({ ...here, directWith: null }, data)}
            </button>
          )}
        </Row>
      )}
      {data.teamMcpUrl !== null && (
        <Row label="Kinmesh">
          {reach.kinmesh ? '频道、任务和文件' : '只回复消息'}
        </Row>
      )}
      {githubShown && (
        <Row label="GitHub">
          {github.state === 'installed' ? (
            <span>{repositoriesOf(github)}</span>
          ) : (
            <span className="muted">团队还没连接</span>
          )}
        </Row>
      )}
      {reach.feishu !== null && (
        <Row label="飞书">
          <span>以提问的人的身份</span>
          {reach.feishu === 'connected' ? (
            <span className="muted">你已授权</span>
          ) : (
            // A link, as in the account settings: the hub sends the
            // browser on to Feishu and back here.
            <a className="link-button" href="/login/feishu">
              授权
            </a>
          )}
        </Row>
      )}
      {join.error && <Notice>{join.error}</Notice>}
    </Group>
  );
}

/**
 * For an agent nobody has asked anything yet: a few things to ask, each
 * only what it can do now, opening a channel it is in with the request
 * typed, addressed to it, for the person to send or change.
 */
export function ExampleAsks({
  agent,
  data,
  activity,
  reach,
  links,
}: {
  agent: Agent;
  data: WorkspaceSnapshot;
  activity: ExecutionSnapshot | null;
  reach: Reach;
  links: WorkLinks;
}) {
  if (activity === null || activity.work.length > 0) return null;
  const where = askWhere(agent, data, activity);
  if (where === null) return null;
  const asks = [
    '你能帮我做些什么？',
    ...(reach.kinmesh
      ? ['列一下这个频道里还没完成的任务', '用三句话总结这个频道最近在讨论什么']
      : []),
    ...(reach.feishu === 'connected' ? ['查一下我今天的飞书日程'] : []),
  ].slice(-3);
  return (
    <Group title={`在 ${where.label} 里问它`}>
      {asks.map((ask) => (
        <OpenRow
          key={ask}
          label={ask}
          onOpen={() => {
            links.ask(where.id, `@${agent.name} ${ask}`);
          }}
        />
      ))}
    </Group>
  );
}
