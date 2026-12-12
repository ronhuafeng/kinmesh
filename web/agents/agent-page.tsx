import type {
  ExecutionSnapshot,
  WorkspaceSnapshot,
} from '../../src/workspace/contracts.js';
import type { Agent } from '../../src/domain/agents.js';
import { useAction } from '../shared/api.js';
import { Notice } from '../shared/forms.js';
import { workerConnected } from '../shared/format.js';
import { unanswered } from '../shared/deliveries.js';
import { Page } from '../shared/page.js';
import { usePhone } from '../shared/screen-size.js';
import { Group, OpenRow, Row } from '../shared/list.js';
import { managedOf, useT3 } from '../shared/t3.js';
import {
  AvatarPicker,
  Lifecycle,
  NameField,
  RoleRow,
  useProfile,
} from './agent-identity.js';
import { AgentSetup } from './agent-setup.js';
import { TeamMcp } from './team-mcp.js';
import {
  type WorkLinks,
  WorkList,
  askedLine,
  channelLabel,
  outcomeOf,
  useAgentActivity,
} from './agent-work.js';

/**
 * Who the agent is and what it is doing now: its face and name (each
 * changed where it is shown), then one line of its state.
 */
export function AgentHead({
  agent,
  data,
  activity,
  profile,
  onDone,
}: {
  agent: Agent;
  data: WorkspaceSnapshot;
  activity: ExecutionSnapshot | null;
  profile: ReturnType<typeof useProfile>;
  onDone: () => void;
}) {
  const connected = workerConnected(data.wake, agent.id);
  const current = activity?.work.find(unanswered);
  const state =
    agent.lifecycle !== 'active'
      ? { text: '已停用', tone: 'queued' as const }
      : current
        ? outcomeOf(current, agent, connected)
        : connected
          ? { text: '空闲 · 可以回复', tone: 'done' as const }
          : managedOf(data, agent.id)
            ? { text: '正在启动工作进程…', tone: 'queued' as const }
            : { text: '未运行', tone: 'problem' as const };
  const asked = askedLine(current?.asked ?? null);
  // A phone names the agent in its bar, and renames it in a row.
  const phone = usePhone();
  return (
    <header className="agent-head">
      <AvatarPicker agent={agent} data={data} onDone={onDone} />
      <div className="agent-head-text">
        {!phone && <NameField agent={agent} profile={profile} />}
        <p className="agent-head-state" data-tone={state.tone}>
          {state.text}
          {asked &&
            ` · “${asked.length > 60 ? asked.slice(0, 57) + '…' : asked}”`}
        </p>
        {profile.error && <Notice>{profile.error}</Notice>}
      </div>
    </header>
  );
}
/**
 * The channels the agent is in, each opening it, and joining the one a
 * person came from when it can't be asked there yet.
 */
function AgentChannels({
  agent,
  data,
  activity,
  channelPath,
  links,
  onDone,
}: {
  agent: Agent;
  data: WorkspaceSnapshot;
  activity: ExecutionSnapshot | null;
  channelPath: string | null;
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
  if (channels.length === 0 && !joinable) return null;
  return (
    <Group title="频道">
      {channels.map((c) => (
        <OpenRow
          key={c.id}
          label={channelLabel(c, data)}
          href={links.channel(c.id)}
          onOpen={() => {
            links.openChannel(c.id);
          }}
        />
      ))}
      {joinable && (
        <div className="you-row">
          <button
            type="button"
            className="link-button row-action"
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
        </div>
      )}
      {join.error && <Notice>{join.error}</Notice>}
    </Group>
  );
}
/**
 * An agent's own page. What it is and is doing comes first, then what it
 * runs on, then what it was asked; what operators need, last.
 */
export function AgentPage({
  agent,
  data,
  channelPath,
  links,
  onBack,
  onOwnWorker,
  onDone,
}: {
  agent: Agent;
  data: WorkspaceSnapshot;
  channelPath: string | null;
  links: WorkLinks;
  onBack: () => void;
  onOwnWorker: () => void;
  onDone: () => void;
}) {
  const t3 = useT3(data.team.id);
  const { snapshot, error } = useAgentActivity(agent.id, data.team.id);
  const managed = managedOf(data, agent.id);
  const profile = useProfile(agent, data.team.id, onDone);
  const phone = usePhone();
  const worker = managed
    ? '由 Kinmesh 运行'
    : workerConnected(data.wake, agent.id)
      ? '由你运行'
      : '未运行';
  return (
    <Page
      label={agent.name}
      // Beside the sidebar its name leads the page and the bar only leads
      // back; a phone names it in the bar, as every screen.
      bar={phone ? undefined : ''}
      onClose={onBack}
      className="agent-page grouped"
    >
      <AgentHead
        agent={agent}
        data={data}
        activity={snapshot}
        profile={profile}
        onDone={onDone}
      />
      <AgentSetup agent={agent} data={data} t3={t3} onDone={onDone}>
        {phone && (
          <Row label="名称">
            <NameField agent={agent} profile={profile} />
          </Row>
        )}
        <RoleRow agent={agent} profile={profile} />
      </AgentSetup>
      <AgentChannels
        agent={agent}
        data={data}
        activity={snapshot}
        channelPath={channelPath}
        links={links}
        onDone={onDone}
      />
      {error && <Notice>{error}</Notice>}
      {snapshot && snapshot.work.length > 0 && (
        <Group title="最近的请求">
          <WorkList
            agent={agent}
            data={data}
            work={snapshot.work}
            connected={workerConnected(data.wake, agent.id)}
            links={links}
            onDone={onDone}
          />
        </Group>
      )}
      <Group>
        <TeamMcp agent={agent} data={data} managed={managed !== null} />
        {agent.memoryLocation && (
          <Row label="记忆">
            <span className="agent-memory">{agent.memoryLocation}</span>
          </Row>
        )}
        <OpenRow label="工作进程" value={worker} onOpen={onOwnWorker} />
      </Group>
      <div className="agent-lifecycle">
        <Lifecycle agent={agent} teamId={data.team.id} onDone={onDone} />
      </div>
    </Page>
  );
}
