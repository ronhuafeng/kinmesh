import type { ReactNode } from 'react';
import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';
import { deliveryText } from '../shared/deliveries.js';
import { Recovery } from '../shared/deliveries.js';
import { InboxIcon } from '../shared/icons.js';
import { memberName } from '../shared/names.js';
import { MODE_NAMES } from '../shared/t3.js';
import { ReconnectT3 } from '../shared/reconnect-t3.js';
import { humanAsk } from '../shared/task-status.js';
import { Avatar } from '../shared/faces.js';
import { Page } from '../shared/page.js';
import { ago, workerConnected } from '../shared/format.js';
import { useMinute } from '../shared/clock.js';
import { Empty } from '../shared/empty.js';
import { usePhone } from '../shared/screen-size.js';

/** One row: who it is about, what it is, where and when; the row opens it. */
interface Item {
  key: string;
  tone: 'decide' | 'problem' | 'setup';
  agentId: string | null;
  who: string;
  what: string;
  where: string | null;
  at: string | null;
  /** Where it is resolved; absent when it is resolved right here. */
  open?: () => void;
  fix?: ReactNode;
}
/** The day T3's sign-in ends, the way a person would say it. */
function day(iso: string) {
  return new Date(iso).toLocaleDateString('zh-CN', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}
/**
 * Everything waiting on this person across the team, as one list, newest
 * first. An item leaves as soon as its cause is resolved; nothing to dismiss
 * or mark as read.
 */
export function InboxPage({
  data,
  onClose,
  openTask,
  openChannel,
  openAgent,
  onDone,
}: {
  data: WorkspaceSnapshot;
  onClose: () => void;
  onDone: () => void;
  openTask: (channelId: string, taskId: string) => void;
  openChannel: (channelId: string) => void;
  openAgent: (agentId: string) => void;
}) {
  // How long ago each thing happened moves on as the minutes pass.
  const now = useMinute();
  // A phone's row says who, where and when on one line under what it is.
  const phone = usePhone();
  const caption = (item: Item) =>
    phone
      ? [item.who, item.where, item.at ? ago(item.at, now) : null]
          .filter(Boolean)
          .join(' · ')
      : item.where;
  const { decide, unstuck, connect, t3 } = data.attention;
  const name = (id: string) => memberName({ kind: 'agent', id }, data);
  const items: Item[] = [
    ...decide.map(({ task, channelName }): Item => {
      const agent =
        task.state.owner?.kind === 'agent'
          ? task.state.owner.id
          : task.state.reviewer?.kind === 'agent'
            ? task.state.reviewer.id
            : null;
      return {
        key: 'task-' + task.id,
        tone: 'decide',
        agentId: agent,
        who: agent ? name(agent) : data.human.name,
        what: task.title,
        where: (humanAsk(task, data) ?? '等你决定') + ' · #' + channelName,
        at: task.updatedAt,
        open: () => {
          openTask(task.channelId, task.id);
        },
      };
    }),
    ...unstuck.map((d): Item => ({
      key: 'delivery-' + d.id,
      tone: 'problem',
      agentId: d.agentId,
      who: name(d.agentId),
      what: deliveryText(
        d,
        name(d.agentId),
        workerConnected(data.wake, d.agentId),
      ).text,
      where: '#' + d.channelName,
      at: d.updatedAt,
      open: () => {
        if (d.taskId) openTask(d.channelId, d.taskId);
        else openChannel(d.channelId);
      },
      fix: (
        <Recovery
          delivery={d}
          data={data}
          channelId={d.channelId}
          openAgent={openAgent}
          onDone={onDone}
        />
      ),
    })),
    ...connect.map((c): Item => ({
      key: 'connect-' + c.agentId,
      tone: 'setup',
      agentId: c.agentId,
      who: name(c.agentId),
      what: `${String(c.queued)} 条请求在等待，但还无法唤醒 ${name(c.agentId)}`,
      where: null,
      at: null,
      open: () => {
        openAgent(c.agentId);
      },
    })),
  ].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  // T3 is every agent's: its sign-in comes first.
  if (t3)
    items.unshift({
      key: 't3',
      tone: t3.expired && t3.fallback === null ? 'problem' : 'setup',
      agentId: null,
      who: 'T3',
      what: !t3.expired
        ? `T3 的登录将于${day(t3.expiresAt)}到期`
        : t3.fallback === null
          ? 'T3 的登录已到期，智能体在等待'
          : `T3 的登录已到期，智能体改为以${MODE_NAMES[t3.fallback]}模式运行`,
      where: new URL(t3.endpoint).host,
      at: null,
      fix: <ReconnectT3 teamId={data.team.id} renewal={t3} onDone={onDone} />,
    });
  return (
    <Page label="收件箱" onClose={onClose} className="inbox" tabLeadsBack>
      {items.length === 0 ? (
        <Empty mark={<InboxIcon size={24} />}>都处理完了。</Empty>
      ) : (
        <ul className="inbox-list" aria-label="收件箱">
          {items.map((item) => (
            <li key={item.key} className="inbox-row" data-tone={item.tone}>
              <span className="inbox-face">
                {item.agentId ? (
                  <Avatar kind="agent" name={item.who} id={item.agentId} />
                ) : (
                  <Avatar
                    kind={item.key === 't3' ? 'agent' : 'human'}
                    name={item.who}
                    {...(item.key === 't3' ? {} : { id: data.human.id })}
                  />
                )}
              </span>
              {item.open ? (
                <button
                  type="button"
                  className="inbox-main"
                  onClick={item.open}
                >
                  <span className="inbox-what">{item.what}</span>
                  {caption(item) && (
                    <span className="inbox-where">{caption(item)}</span>
                  )}
                </button>
              ) : (
                <div className="inbox-main">
                  <span className="inbox-what">{item.what}</span>
                  {caption(item) && (
                    <span className="inbox-where">{caption(item)}</span>
                  )}
                </div>
              )}
              {item.at && !phone && (
                <time dateTime={item.at} className="inbox-time">
                  {ago(item.at, now)}
                </time>
              )}
              {item.fix && <div className="inbox-fix">{item.fix}</div>}
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
