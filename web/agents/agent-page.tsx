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
import { PlaceLink } from '../shared/place-link.js';
import { managedOf, useT3 } from '../shared/t3.js';
import {
  AvatarPicker,
  Lifecycle,
  NameField,
  RoleSelect,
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
 * changed where it is shown), one line of state ending in its role, and the
 * channels it is in.
 */
export function AgentHead({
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
  const profile = useProfile(agent, data.team.id, onDone);
  const join = useAction();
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
  const here = data.channel;
  // Where a person came from, when the agent can't be asked there yet.
  const joinable =
    here !== null &&
    channelPath !== null &&
    agent.lifecycle === 'active' &&
    !data.channelArchived &&
    !data.joinedAgentIds.includes(agent.id);
  const channels = activity?.channels ?? [];
  return (
    <header className="agent-head">
      <AvatarPicker agent={agent} data={data} onDone={onDone} />
      <div className="agent-head-text">
        <NameField agent={agent} profile={profile} />
        <p className="agent-head-state" data-tone={state.tone}>
          {state.text}
          {asked && (
            <span className="muted">
              {' · “'}
              {asked.length > 60 ? asked.slice(0, 57) + '…' : asked}
              {'”'}
            </span>
          )}
          <span className="muted">{' · '}</span>
          <RoleSelect agent={agent} profile={profile} />
        </p>
        {(channels.length > 0 || joinable) && (
          <p className="agent-channels">
            {channels.length > 0 && '在 '}
            {channels.map((c, i) => (
              <span key={c.id}>
                {i > 0 && ' · '}
                <PlaceLink
                  href={links.channel(c.id)}
                  onOpen={() => {
                    links.openChannel(c.id);
                  }}
                >
                  {channelLabel(c, data)}
                </PlaceLink>
              </span>
            ))}
            {joinable && (
              <>
                {channels.length > 0 && ' · '}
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
              </>
            )}
          </p>
        )}
        {profile.error && <Notice>{profile.error}</Notice>}
        {join.error && <Notice>{join.error}</Notice>}
      </div>
    </header>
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
  return (
    <Page label={agent.name} onClose={onBack} className="agent-page">
      <AgentHead
        agent={agent}
        data={data}
        activity={snapshot}
        channelPath={channelPath}
        links={links}
        onDone={onDone}
      />
      <AgentSetup agent={agent} data={data} t3={t3} onDone={onDone} />
      {error && <Notice>{error}</Notice>}
      {snapshot && (
        <WorkList
          agent={agent}
          data={data}
          work={snapshot.work}
          connected={workerConnected(data.wake, agent.id)}
          links={links}
          onDone={onDone}
        />
      )}
      <footer className="agent-foot">
        <TeamMcp agent={agent} data={data} managed={managed !== null} />
        {agent.memoryLocation && (
          <p className="agent-foot-line">记忆 · {agent.memoryLocation}</p>
        )}
        <p className="agent-foot-line">
          <button type="button" className="link-button" onClick={onOwnWorker}>
            自己运行工作进程 →
          </button>
        </p>
        <div className="agent-foot-line">
          <Lifecycle agent={agent} teamId={data.team.id} onDone={onDone} />
        </div>
      </footer>
    </Page>
  );
}
