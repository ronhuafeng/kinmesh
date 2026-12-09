import { useEffect, useRef, useState } from 'react';
import {
  type AgentWork,
  type ExecutionSnapshot,
  decodeExecutionEvent,
  type WorkspaceSnapshot,
} from '../../src/workspace/contracts.js';
import type { Agent } from '../../src/domain/agents.js';
import { api, HttpError } from '../shared/api.js';
import { useLive } from '../shared/live.js';
import { shortTime } from '../shared/format.js';
import { memberName } from '../shared/names.js';
import { plainLine } from '../shared/task-draft.js';
import { PlaceLink } from '../shared/place-link.js';
import {
  ApproveInT3,
  Recovery,
  Stop,
  deliveryText,
  stoppable,
} from '../shared/deliveries.js';

/** Where the work list's rows lead, and how a plain click opens them. */
export interface WorkLinks {
  channel: (channelId: string) => string;
  message: (channelId: string, id: string) => string;
  task: (channelId: string, id: string) => string;
  openChannel: (channelId: string) => void;
  openMessage: (channelId: string, id: string) => void;
  openTask: (channelId: string, id: string) => void;
}

/**
 * The agent as its page shows it (`GET /api/agui`), read again when the hub
 * names a new revision. Lost access forgets it.
 */
export function useAgentActivity(agentId: string, teamId: string) {
  const { begin, settle, drop, reads } = useLive();
  const [snapshot, setSnapshot] = useState<ExecutionSnapshot | null>(null);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    begin('runs');
    void api(`/api/agui/${teamId}/${agentId}`, { signal: controller.signal })
      .then((raw) => {
        if (controller.signal.aborted) return;
        const next = decodeExecutionEvent(raw);
        setSnapshot(next);
        settle('runs', next.revision);
        setError('');
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        drop('runs');
        if (
          cause instanceof HttpError &&
          (cause.status === 401 || cause.status === 403)
        ) {
          // Never keep what was readable once access is gone.
          setSnapshot(null);
          setError('你已无权查看这些活动。请重新登录。');
        } else setError('现在无法加载活动，下次刷新时会再试。');
      });
    return () => {
      controller.abort();
    };
  }, [agentId, teamId, reads.runs, begin, settle, drop]);
  // Another agent's activity is another resource.
  useEffect(
    () => () => {
      drop('runs');
    },
    [agentId, drop],
  );
  return { snapshot, error };
}

/** A channel as the agent's page names it: `# name`, or the other person. */
export function channelLabel(
  channel: { channelName?: string; name?: string; directWith: string | null },
  data: WorkspaceSnapshot,
) {
  return channel.directWith
    ? memberName({ kind: 'human', id: channel.directWith }, data)
    : `# ${channel.name ?? channel.channelName ?? ''}`;
}

/**
 * What was asked, as one plain line: the mentions that addressed it go
 * without saying on its page.
 */
export function askedLine(asked: string | null) {
  return asked ? plainLine(asked).replace(/^(?:@\S+\s+)+/u, '') : '';
}
/** What a request came to, in the agent's own words, and its tone. */
export function outcomeOf(w: AgentWork, agent: Agent, connected: boolean) {
  if (w.state === 'acked')
    return w.outcome === 'failed'
      ? { text: '没有做完', tone: 'waiting' as const }
      : w.outcome === 'stopped'
        ? { text: '已停止', tone: 'stopped' as const }
        : { text: '完成', tone: 'done' as const };
  const { text, tone } = deliveryText(w, agent.name, connected);
  // On the agent's own page its name goes without saying.
  return {
    text: text.startsWith(agent.name)
      ? text.slice(agent.name.length).trimStart()
      : text,
    tone,
  };
}

/**
 * What the agent was asked, newest first, two lines each: the request's
 * first line and when; then what came of it, its PR and where. The row
 * leads to the answer, or to what asked.
 */
export function WorkList({
  agent,
  data,
  work,
  connected,
  links,
  onDone,
}: {
  agent: Agent;
  data: WorkspaceSnapshot;
  work: AgentWork[];
  connected: boolean;
  links: WorkLinks;
  onDone: () => void;
}) {
  if (work.length === 0) return null;
  return (
    <ul className="agent-work" aria-label="请求">
      {work.map((w) => {
        const { text, tone } = outcomeOf(w, agent, connected);
        const asked = askedLine(w.asked);
        const when = w.updatedAt ?? w.queuedAt;
        // The answer when there is one, else the task, else what asked.
        const to = w.resultMessageId
          ? { kind: 'message' as const, id: w.resultMessageId }
          : w.taskId
            ? { kind: 'task' as const, id: w.taskId }
            : w.messageId
              ? { kind: 'message' as const, id: w.messageId }
              : null;
        const said = asked || '一个请求';
        return (
          <li key={w.id} className="work-row" data-tone={tone}>
            {to ? (
              <PlaceLink
                className="work-asked"
                href={
                  to.kind === 'task'
                    ? links.task(w.channelId, to.id)
                    : links.message(w.channelId, to.id)
                }
                onOpen={() => {
                  if (to.kind === 'task') links.openTask(w.channelId, to.id);
                  else links.openMessage(w.channelId, to.id);
                }}
              >
                {said}
              </PlaceLink>
            ) : (
              <span className="work-asked">{said}</span>
            )}
            <span className="work-time">
              {when && <time dateTime={when}>{shortTime(when)}</time>}
            </span>
            <span className="work-outcome">
              <span className="work-state">{text}</span>
              {w.pullRequest && (
                <>
                  {' · '}
                  <a
                    href={`https://github.com/${w.pullRequest.repository}/pull/${String(w.pullRequest.number)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    PR #{w.pullRequest.number}
                  </a>
                </>
              )}
              {' · '}
              {channelLabel(w, data)}
            </span>
            {stoppable(w) && (
              <span className="work-actions">
                <ApproveInT3
                  delivery={w}
                  teamId={data.team.id}
                  t3Origin={data.nativeT3Origin}
                />
                <Stop delivery={w} teamId={data.team.id} onDone={onDone} />
              </span>
            )}
            {w.state === 'blocked' && (
              <div className="work-fix">
                <Recovery
                  delivery={w}
                  data={data}
                  channelId={w.channelId}
                  onDone={onDone}
                />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
