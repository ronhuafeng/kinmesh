import type { Agent } from '../../src/domain/agents.js';
import { type useT3, managedOf, t3Where } from '../shared/t3.js';
import { type ReactNode, useState } from 'react';
import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';
import { ConnectT3 } from './connect-t3.js';
import { workerConnected } from '../shared/format.js';
import { ChooseModel } from './choose-model.js';
import { RuntimeRows, useOffered } from './runtime-rows.js';
import { useCodexHome } from './codex-home.js';
import { CopyButton } from '../shared/copy-button.js';
import { Group, OpenRow, Row } from '../shared/list.js';

/**
 * How the agent runs, one group of rows ending with `children`: once it is
 * set up, its model and how it works, then what it may do without asking,
 * each row changing it; until then, the next step under the group, one at
 * a time.
 */
export function AgentSetup({
  agent,
  data,
  t3,
  onDone,
  children,
}: {
  agent: Agent;
  data: WorkspaceSnapshot;
  t3: ReturnType<typeof useT3>;
  onDone: () => void;
  /** The rows that end the group: who the agent is. */
  children: ReactNode;
}) {
  const offered = useOffered(data.team.id);
  const codexHome = useCodexHome(data.team.id, agent.id);
  // Reconnecting lasts until T3's connection is made again.
  const [reconnectFrom, setReconnectFrom] = useState<{
    connectedAt: string | undefined;
  } | null>(null);
  const managed = managedOf(data, agent.id);
  const connection = t3.status?.connection ?? null;
  const t3Ready =
    connection !== null && connection.access !== 'read' && !connection.expired;
  const connectedAt = connection?.connectedAt;
  const reconnecting =
    reconnectFrom !== null && reconnectFrom.connectedAt === connectedAt;
  // Disabled, it runs on nothing: its state line says so.
  if (agent.lifecycle !== 'active')
    return <Group title="运行">{children}</Group>;
  // A worker a person runs by hand answers: its model is changed there.
  const handRun = managed === null && workerConnected(data.wake, agent.id);
  let next: ReactNode = null;
  if (t3.status === null)
    next = (
      <p className="muted">
        {t3.failed ? '暂时读不到 T3 的状态，稍后会自动再试。' : '正在查看 T3…'}
      </p>
    );
  else if (t3.status.provisioned && connection === null)
    next = <p className="muted">正在连接 T3…</p>;
  else if (!t3Ready || reconnecting)
    next = (
      <ConnectT3
        teamId={data.team.id}
        t3={t3.status}
        reload={t3.load}
        agentName={agent.name}
      />
    );
  // A T3 that lists no models: what it runs on is typed.
  else if (
    !handRun &&
    Array.isArray(offered.providers) &&
    offered.providers.length === 0
  )
    next = <ChooseModel agent={agent} teamId={data.team.id} onDone={onDone} />;
  const where = connection && t3Where(connection);
  // What it runs on, each row opening what changes it.
  const t3Row = where && t3Ready && !reconnecting && (
    <OpenRow
      label="权限"
      value={where.access ?? where.host}
      onOpen={() => {
        setReconnectFrom({ connectedAt });
      }}
    />
  );
  // The model and its options, each a row chosen in place.
  const runtimeRows =
    next === null &&
    (handRun ? (
      <Row label="模型">{agent.preferences.modelId} · 自己运行</Row>
    ) : (
      <RuntimeRows
        agent={agent}
        teamId={data.team.id}
        providers={offered.providers}
        search={offered.search}
        onSearch={offered.setSearch}
        onDone={onDone}
      />
    ));
  return (
    <>
      <Group title="运行">
        {runtimeRows}
        {t3Row}
        {children}
      </Group>
      {codexHome && !managed && next === null && !handRun && (
        // T3 makes providers only in its settings: one for this agent,
        // whose home Kinmesh writes on connecting.
        <p className="muted codex-home">
          用 Codex：在 T3 的 Settings → Providers 添加 Codex，CODEX_HOME 填{' '}
          <code>{codexHome}</code>{' '}
          <CopyButton text={codexHome} label="复制" className="link-button" />
        </p>
      )}
      {next && (
        <section className="agent-setup" aria-label="配置">
          {next}
        </section>
      )}
    </>
  );
}
