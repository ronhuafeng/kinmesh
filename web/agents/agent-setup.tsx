import type { Agent } from '../../src/domain/agents.js';
import { type useT3, managedOf, t3Where } from '../shared/t3.js';
import { type ReactNode, useState } from 'react';
import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';
import { ConnectT3 } from './connect-t3.js';
import { workerConnected } from '../shared/format.js';
import { ChooseModel } from './choose-model.js';

/**
 * The agent's setup shows one thing at a time: the next step, or, once it is
 * set up, one line of what it runs on, each with the action that changes it.
 */
export function AgentSetup({
  agent,
  data,
  t3,
  onDone,
}: {
  agent: Agent;
  data: WorkspaceSnapshot;
  t3: ReturnType<typeof useT3>;
  onDone: () => void;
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
  if (agent.lifecycle !== 'active') return null;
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
  // What it runs on, each with the action that changes it.
  const t3Line = where && (
    <span className="agent-runtime-part">
      <span>T3{where.access ? ` · ${where.access}` : ` · ${where.host}`}</span>
      <button
        type="button"
        className="link-button"
        onClick={() => {
          setReconnectFrom({ connectedAt });
        }}
      >
        重新连接
      </button>
    </span>
  );
  if (next)
    return (
      <section className="agent-setup" aria-label="配置">
        {next}
        {t3Ready && !reconnecting && <p className="agent-runtime">{t3Line}</p>}
      </section>
    );
  return (
    <p className="agent-runtime" aria-label="运行在">
      <span className="agent-runtime-part">
        <span>
          {agent.preferences.modelId}
          {handRun && ' · 自己运行'}
        </span>
        {!handRun && (
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setChanging(true);
            }}
          >
            更换
          </button>
        )}
      </span>
      {t3Line}
    </p>
  );
}
