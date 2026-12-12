import type { Agent } from '../../src/domain/agents.js';
import { type useT3, managedOf, t3Where } from '../shared/t3.js';
import { type ReactNode, useState } from 'react';
import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';
import { ConnectT3 } from './connect-t3.js';
import { workerConnected } from '../shared/format.js';
import { ChooseModel } from './choose-model.js';
import { choiceWords } from './model-options.js';
import { Group, OpenRow, Row } from '../shared/list.js';

/**
 * The agent's facts as one group of rows, led by `children`: once it is set
 * up, what it runs on, each row opening what changes it; until then, the
 * next step under the group, one at a time.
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
  /** The rows that lead the group: who the agent is. */
  children: ReactNode;
}) {
  const [changing, setChanging] = useState(false);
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
  if (agent.lifecycle !== 'active') return <Group>{children}</Group>;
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
  else if ((!managed && !handRun) || changing)
    next = (
      <ChooseModel
        agent={agent}
        data={data}
        onDone={() => {
          setChanging(false);
          onDone();
        }}
        {...(managed
          ? {
              onCancel: () => {
                setChanging(false);
              },
            }
          : {})}
      />
    );
  const where = connection && t3Where(connection);
  // What it runs on, each row opening what changes it.
  const t3Row = where && t3Ready && !reconnecting && (
    <OpenRow
      label="T3"
      value={where.access ?? where.host}
      onOpen={() => {
        setReconnectFrom({ connectedAt });
      }}
    />
  );
  const modelRow =
    next === null &&
    (handRun ? (
      <Row label="模型">{agent.preferences.modelId} · 自己运行</Row>
    ) : (
      <OpenRow
        label="模型"
        value={[
          agent.preferences.modelId,
          ...choiceWords(
            agent.preferences.options,
            agent.preferences.interactionMode,
          ),
        ].join(' · ')}
        onOpen={() => {
          setChanging(true);
        }}
      />
    ));
  return (
    <>
      <Group>
        {children}
        {modelRow}
        {t3Row}
      </Group>
      {next && (
        <section className="agent-setup" aria-label="配置">
          {next}
        </section>
      )}
    </>
  );
}
