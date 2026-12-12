import { useCallback, useEffect, useState } from 'react';
import { ProfileInput, type Agent } from '../../src/domain/agents.js';
import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';
import { useLive } from '../shared/live.js';
import { api, value } from '../shared/api.js';
import { ActionForm, Field, Notice, asTyped } from '../shared/forms.js';
import { CopyButton } from '../shared/copy-button.js';
import {
  useSetupRequest,
  type ListedGrant,
  Grants,
  usable,
  managedOf,
} from '../shared/t3.js';
import { workerConnected } from '../shared/format.js';
import { RuntimeRows, useOffered } from './runtime-rows.js';
import { Group } from '../shared/list.js';
import {
  Issued,
  WORKER_SCOPES,
  LIFETIME_DAYS,
  Row,
  TokenOnce,
} from './setup-parts.js';
import { Page } from '../shared/page.js';

/**
 * While Kinmesh runs the worker there is one thing to do here: take it
 * over. It takes a second press, which says what happens meanwhile.
 */
function RunByKinmesh({
  agent,
  data,
  onDone,
}: {
  agent: Agent;
  data: WorkspaceSnapshot;
  onDone: () => void;
}) {
  const { send, busy, error, permitted } = useSetupRequest();
  const [asking, setAsking] = useState(false);
  return (
    <div className="own-worker">
      <p>由 Kinmesh 运行。</p>
      <p>
        <button
          type="button"
          className="link-button"
          disabled={!permitted || busy}
          onBlur={() => {
            setAsking(false);
          }}
          onClick={() => {
            if (!asking) {
              setAsking(true);
              return;
            }
            setAsking(false);
            void send(
              `/api/teams/${data.team.id}/agents/${agent.id}/disconnect`,
            ).then((done) => {
              if (done !== undefined) onDone();
            });
          }}
        >
          {asking
            ? `确认改为自己运行：你的工作进程连上前，${agent.name} 收到的请求会等着`
            : '改为自己运行'}
        </button>
      </p>
      {error && <Notice>{error}</Notice>}
    </div>
  );
}
/**
 * Running a worker by hand: the operator owns its configuration file and
 * credential. Three steps until the worker reports in; then one line, its
 * credential, and the way back to Kinmesh running it.
 */
export function OwnWorker({
  agent,
  data,
  onDone,
}: {
  agent: Agent;
  data: WorkspaceSnapshot;
  onDone: () => void;
}) {
  const { send, busy, error, permitted } = useSetupRequest();
  const base = `/api/teams/${data.team.id}/agents/${agent.id}`;
  const [grants, setGrants] = useState<ListedGrant[] | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loadError, setLoadError] = useState('');
  const [editing, setEditing] = useState(false);
  const [returning, setReturning] = useState(false);
  const offered = useOffered(data.team.id);
  // Revoking stops the worker that uses it: a second press says so.
  const [revoking, setRevoking] = useState<string | null>(null);
  const { begin, settle, drop, reads } = useLive();
  const load = useCallback(() => {
    begin('grants');
    void api(base + '/grants')
      .then((raw) => {
        const next = Grants.parse(raw);
        setGrants(next.grants);
        setLoadError('');
        settle('grants', next.revision);
      })
      .catch(() => {
        setLoadError('现在无法加载凭据。');
        drop('grants');
      });
  }, [base, begin, settle, drop]);
  useEffect(load, [load, reads.grants]);
  // Another agent's credentials are another resource.
  useEffect(
    () => () => {
      drop('grants');
    },
    [base, drop],
  );
  const mutate = (path: string, body?: unknown) => {
    void send(path, body).then((raw) => {
      if (raw === undefined) return;
      if (raw !== null) setToken(Issued.parse(raw).token);
      load();
      onDone();
    });
  };
  const issueInput = {
    label: 'Inbox worker',
    scopes: WORKER_SCOPES,
    lifetimeSeconds: LIFETIME_DAYS * 86400,
  };
  const prefs = agent.preferences;
  const configured =
    prefs.environmentId !== null &&
    prefs.providerId !== null &&
    prefs.modelId !== null;
  // Only worker credentials that still work: Team MCP's live with Team MCP.
  const credentials = (grants ?? []).filter((g) => usable(g, WORKER_SCOPES));
  const connected = workerConnected(data.wake, agent.id);
  const binding = JSON.stringify(
    {
      agentId: agent.id,
      tokenFile: '/private/kinmesh/' + agent.name.toLowerCase() + '.json',
      t3Endpoint: 'https://<your-t3-host>/mcp',
      t3AuthFile: '/private/kinmesh/t3-oauth.json',
      isolatedProviderId: prefs.providerId ?? '<isolated-provider-id>',
      externalTeamMcpConfigured: true,
    },
    null,
    2,
  );
  const credentialList = credentials.length > 0 && (
    <ul className="grant-list" aria-label="凭据">
      {credentials.map((g) => (
        <li key={g.id}>
          <span>
            工作进程凭据 · {new Date(g.expiresAt).toLocaleDateString('zh-CN')}{' '}
            到期
          </span>
          <span className="grant-actions">
            <button
              type="button"
              className="link-button"
              disabled={!permitted || busy}
              onClick={() => {
                mutate(`${base}/grants/${g.id}/rotate`, issueInput);
              }}
            >
              轮换
            </button>
            <button
              type="button"
              className="link-button subtle-danger"
              disabled={!permitted || busy}
              onBlur={() => {
                setRevoking(null);
              }}
              onClick={() => {
                if (revoking !== g.id) {
                  setRevoking(g.id);
                  return;
                }
                setRevoking(null);
                mutate(`${base}/grants/${g.id}/revoke`);
              }}
            >
              {revoking === g.id ? '确认吊销：用它的工作进程会停下' : '吊销'}
            </button>
          </span>
        </li>
      ))}
    </ul>
  );
  const shownOnce = token && (
    <TokenOnce
      token={token}
      agent={agent}
      where={
        <>
          把它保存为工作进程的 <code>tokenFile</code>（权限 0600）。
        </>
      }
      onDismiss={() => {
        setToken(null);
      }}
    />
  );
  const notice = (error || loadError) && <Notice>{error || loadError}</Notice>;
  // Back to Kinmesh: choosing the model connects it, and the credentials
  // above are revoked as Kinmesh's worker takes over.
  const back = returning ? (
    <>
      <Group>
        <RuntimeRows
          fresh
          agent={agent}
          teamId={data.team.id}
          providers={offered.providers}
          search={offered.search}
          onSearch={offered.setSearch}
          onDone={() => {
            setReturning(false);
            onDone();
          }}
        />
      </Group>
      <p>
        <button
          type="button"
          className="link-button"
          onClick={() => {
            setReturning(false);
          }}
        >
          保持不变
        </button>
      </p>
    </>
  ) : (
    <p>
      <button
        type="button"
        className="link-button"
        disabled={agent.lifecycle !== 'active'}
        onClick={() => {
          setReturning(true);
        }}
      >
        改回由 Kinmesh 运行
      </button>
    </p>
  );
  if (connected && !token)
    return (
      <div className="own-worker">
        <p className="own-worker-state">由你运行，已连接。</p>
        {credentialList}
        {notice}
        {back}
      </div>
    );
  return (
    <div className="own-worker">
      <ol className="setup-steps">
        <Row
          step={credentials.length > 0 ? 'done' : 'todo'}
          title="工作进程凭据"
        >
          {shownOnce}
          {credentials.length === 0 && !token && (
            <button
              type="button"
              disabled={!permitted || busy || agent.lifecycle !== 'active'}
              onClick={() => {
                mutate(base + '/grants', issueInput);
              }}
            >
              签发工作进程凭据
            </button>
          )}
          {credentialList}
          {notice}
        </Row>
        <Row step="manual" title="T3 访问（在工作进程所在的机器上）">
          <p className="muted">
            在那台机器的浏览器中批准工作进程的 T3 OAuth 访问：
            <code>npm run t3:auth</code>。
          </p>
        </Row>
        <Row
          step={configured && !editing ? 'manual' : 'todo'}
          title="收件箱工作进程绑定"
        >
          {configured && !editing ? (
            <>
              <p className="muted">
                它在 T3 环境 <code>{prefs.environmentId}</code> 中用{' '}
                {prefs.modelId} 运行{' '}
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    setEditing(true);
                  }}
                >
                  编辑
                </button>
              </p>
              <p className="muted">
                把这段加到工作进程私有的 <code>inbox.json</code>{' '}
                绑定中，替换占位内容，然后启动工作进程。
              </p>
              <pre className="binding-snippet">
                <code>{binding}</code>
              </pre>
              <CopyButton text={binding} label="复制绑定" />
            </>
          ) : (
            <ActionForm
              title="运行偏好"
              method="PUT"
              keyed={false}
              path={base}
              submit="保存偏好"
              onDone={() => {
                setEditing(false);
                onDone();
              }}
              build={(f) => {
                const read = (key: string) => value(f, key).trim() || null;
                return ProfileInput.parse({
                  name: agent.name,
                  role: agent.role,
                  memoryLocation: agent.memoryLocation,
                  preferences: {
                    environmentId: read('environmentId'),
                    providerId: read('providerId'),
                    modelId: read('modelId'),
                  },
                });
              }}
            >
              <Field label="T3 环境 ID">
                <input
                  name="environmentId"
                  {...asTyped}
                  required
                  defaultValue={prefs.environmentId ?? ''}
                />
              </Field>
              <div className="field-row">
                <Field label="隔离的提供方 ID">
                  <input
                    name="providerId"
                    {...asTyped}
                    required
                    defaultValue={prefs.providerId ?? ''}
                  />
                </Field>
                <Field label="模型 ID">
                  <input
                    name="modelId"
                    {...asTyped}
                    required
                    defaultValue={prefs.modelId ?? ''}
                  />
                </Field>
              </div>
            </ActionForm>
          )}
        </Row>
      </ol>
      {back}
    </div>
  );
}
/** Who runs the agent's worker, and running it by hand, on a page of its own. */
export function OwnWorkerPage({
  agent,
  data,
  onClose,
  onDone,
}: {
  agent: Agent;
  data: WorkspaceSnapshot;
  onClose: () => void;
  onDone: () => void;
}) {
  const managed = managedOf(data, agent.id) !== null;
  return (
    <Page label="工作进程" onClose={onClose}>
      <div className="page-body">
        <h2>{agent.name} 的工作进程</h2>
        {managed ? (
          <RunByKinmesh agent={agent} data={data} onDone={onDone} />
        ) : (
          <OwnWorker agent={agent} data={data} onDone={onDone} />
        )}
      </div>
    </Page>
  );
}
