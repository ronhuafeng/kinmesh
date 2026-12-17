import type {
  ExecutionSnapshot,
  WorkspaceSnapshot,
} from '../../src/workspace/contracts.js';
import type { Agent } from '../../src/domain/agents.js';
import { Notice } from '../shared/forms.js';
import { workerConnected } from '../shared/format.js';
import { unanswered } from '../shared/deliveries.js';
import { Page } from '../shared/page.js';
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
import { AgentReach, ExampleAsks, askWhere, useReach } from './agent-reach.js';
import {
  type WorkLinks,
  WorkList,
  askedLine,
  outcomeOf,
  useAgentActivity,
} from './agent-work.js';

/**
 * Who the agent is and what it is doing now: its face and name (each
 * changed where it is shown), one line of its state, and asking it, in a
 * channel it is in, the page's one button.
 */
export function AgentHead({
  agent,
  data,
  activity,
  profile,
  links,
  onDone,
}: {
  agent: Agent;
  data: WorkspaceSnapshot;
  activity: ExecutionSnapshot | null;
  profile: ReturnType<typeof useProfile>;
  links: WorkLinks;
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
  const where = askWhere(agent, data, activity);
  return (
    <header className="agent-head">
      <AvatarPicker agent={agent} data={data} onDone={onDone} />
      <div className="agent-head-text">
        <NameField agent={agent} profile={profile} />
        <p className="agent-head-state" data-tone={state.tone}>
          {state.text}
          {asked &&
            ` · “${asked.length > 60 ? asked.slice(0, 57) + '…' : asked}”`}
        </p>
        {profile.error && <Notice>{profile.error}</Notice>}
      </div>
      {where && (
        <button
          type="button"
          className="secondary agent-ask"
          onClick={() => {
            links.ask(where.id, `@${agent.name} `);
          }}
        >
          在 {where.label} 问它
        </button>
      )}
    </header>
  );
}
/**
 * An agent's own page, in the order people come for it: who it is, what it
 * is doing and asking it; what it was asked; what it reaches; how it runs;
 * last, what operators need, disabling it the last row.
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
  const reach = useReach(agent, data);
  const worker = managed
    ? '由 Kinmesh 运行'
    : workerConnected(data.wake, agent.id)
      ? '由你运行'
      : '未运行';
  return (
    <Page
      label={agent.name}
      // Its name leads the page, so the bar only leads back.
      bar=""
      onClose={onBack}
      className="agent-page"
    >
      <AgentHead
        agent={agent}
        data={data}
        activity={snapshot}
        profile={profile}
        links={links}
        onDone={onDone}
      />
      <ExampleAsks
        agent={agent}
        data={data}
        activity={snapshot}
        reach={reach}
        links={links}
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
      <AgentReach
        agent={agent}
        data={data}
        activity={snapshot}
        channelPath={channelPath}
        reach={reach}
        links={links}
        onDone={onDone}
      />
      <AgentSetup agent={agent} data={data} t3={t3} onDone={onDone}>
        <RoleRow agent={agent} profile={profile} />
      </AgentSetup>
      <Group title="管理">
        <OpenRow label="工作进程" value={worker} onOpen={onOwnWorker} />
        <TeamMcp agent={agent} data={data} managed={managed !== null} />
        {agent.memoryLocation && (
          <Row label="记忆">
            <span className="agent-memory">{agent.memoryLocation}</span>
          </Row>
        )}
        <Lifecycle agent={agent} teamId={data.team.id} onDone={onDone} />
      </Group>
    </Page>
  );
}
