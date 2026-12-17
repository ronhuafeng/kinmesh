import { useState } from 'react';
import { Task } from '../../src/domain/tasks.js';
import { pageOf, memberKey } from '../../src/domain/communication.js';
import { api } from '../shared/api.js';
import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';
import { PriorityIcon, PlusIcon } from '../shared/icons.js';
import {
  humanAsk,
  cardMarker,
  type StageId,
  stages,
  stageOf,
} from '../shared/task-status.js';
import { late, dueLabel, yours, byUrgency, byFinish } from './model.js';
import { MemberAvatar } from './members.js';
import { useToday } from '../shared/clock.js';
import { memberName, topicTitle } from '../shared/names.js';
import { ALL_TASKS, type BoardFilter } from '../shared/board-filter.js';
import { PlaceLink } from '../shared/place-link.js';
import { useMedia } from '../shared/screen-size.js';
import { Select } from '../shared/select.js';
import { BoardList } from './board-list.js';

/**
 * The channel's finished tasks older than those the board starts with
 * (`data.tasks`), read a page at a time from the cursor each page gives.
 */
export function useOlderTasks(path: string, first: string | null) {
  const [state, setState] = useState<{
    path: string;
    items: Task[];
    cursor: string | null | undefined;
  }>({ path, items: [], cursor: undefined });
  const current =
    state.path === path
      ? state
      : { path, items: [] as Task[], cursor: undefined };
  const cursor = current.cursor === undefined ? first : current.cursor;
  const [busy, setBusy] = useState(false);
  const load = () => {
    if (cursor === null || busy) return;
    setBusy(true);
    void api(
      path + '?finished=true&limit=100&cursor=' + encodeURIComponent(cursor),
    )
      .then((raw) => {
        const page = pageOf(Task).parse(raw);
        setState((old) => {
          const kept = old.path === path ? old.items : [];
          const ids = new Set(kept.map((t) => t.id));
          return {
            path,
            items: [...kept, ...page.items.filter((t) => !ids.has(t.id))],
            cursor: page.nextCursor,
          };
        });
      })
      .catch(() => undefined)
      .finally(() => {
        setBusy(false);
      });
  };
  return { items: current.items, more: cursor !== null, load, busy };
}
export function TaskCard({
  task,
  data,
  href,
  onOpen,
}: {
  task: Task;
  data: WorkspaceSnapshot;
  /** Its page's address. */
  href: string;
  onOpen: () => void;
}) {
  const ask = humanAsk(task, data);
  const today = useToday();
  return (
    <article
      className="task-card"
      ref={(el) => {
        // Lets a status change travel between columns as one element.
        el?.style.setProperty('view-transition-name', 'task-' + task.id);
      }}
      data-status={task.state.status}
      data-ask={ask ? 'true' : undefined}
      aria-label={task.title}
    >
      {/* A card says what the task is, what it asks of you, and who has
          it. A marker appears only when the column alone can't say it. */}
      {cardMarker(task.state.status) && (
        <span className="card-marker" data-status={task.state.status}>
          {cardMarker(task.state.status)}
        </span>
      )}
      <h4>
        <PlaceLink className="card-link" href={href} onOpen={onOpen}>
          {task.priority === 'high' && (
            <span className="card-priority" title="高优先级">
              <PriorityIcon />
              <span className="visually-hidden">高优先级：</span>
            </span>
          )}
          {task.title}
        </PlaceLink>
      </h4>
      {(ask ?? task.due ?? task.state.owner ?? task.state.reviewer) && (
        <footer>
          {ask && <p className="ask-label">{ask}</p>}
          {task.due && (
            <time
              className="card-due"
              dateTime={task.due}
              data-late={late(task, today) ? 'true' : undefined}
            >
              {dueLabel(task.due)}
            </time>
          )}
          <span className="card-people">
            <MemberAvatar member={task.state.owner} data={data} />
            <MemberAvatar member={task.state.reviewer} data={data} />
          </span>
        </footer>
      )}
    </article>
  );
}
export function Board({
  data,
  openTask,
  taskHref,
  onNewTask,
  openId = null,
  beside = false,
  filter = ALL_TASKS,
  onFilter = () => undefined,
}: {
  data: WorkspaceSnapshot;
  openTask: (id: string) => void;
  /** A task page's address. */
  taskHref: (id: string) => string;
  onNewTask: () => void;
  /** The task whose page is open beside the board, lit in the list. */
  openId?: string | null;
  /** A task's page (open or new) shares the screen with the board. */
  beside?: boolean;
  filter?: BoardFilter;
  onFilter?: (filter: BoardFilter) => void;
}) {
  const older = useOlderTasks(
    `/api/teams/${data.team.id}/channels/${data.channel?.id ?? ''}/tasks`,
    data.tasks.nextCursor,
  );
  const held = new Set(data.tasks.items.map((t) => t.id));
  const every = [
    ...data.tasks.items,
    ...older.items.filter((t) => !held.has(t.id)),
  ];
  // Who and which topic the board can be narrowed to: only those it holds.
  const owners = new Map<string, string>();
  for (const t of every)
    if (t.state.owner)
      owners.set(memberKey(t.state.owner), memberName(t.state.owner, data));
  const topics = [
    ...new Set(every.flatMap((t) => (t.topicId ? [t.topicId] : []))),
  ].map((id) => ({
    id,
    title: topicTitle(data, id) ?? '话题',
  }));
  // An owner or topic the board doesn't hold (kept from before) narrows
  // nothing here.
  const who =
    filter.who === 'mine' || owners.has(filter.who) ? filter.who : 'all';
  const topic = topics.some((t) => t.id === filter.topic) ? filter.topic : '';
  const items = every.filter(
    (t) =>
      (who === 'all' ||
        (who === 'mine'
          ? yours(t, data.human.id)
          : t.state.owner !== null && memberKey(t.state.owner) === who)) &&
      (topic === '' || t.topicId === topic),
  );
  // Too narrow for five columns (a phone, a tablet held upright, or a wide
  // tablet beside an open task), the board is its stages as groups.
  const upright = useMedia('(max-width: 1023px)');
  const tablet = useMedia('(max-width: 1279px)');
  const narrow = upright || (tablet && beside);
  const [showCancelled, setShowCancelled] = useState(false);
  const cancelled = items.filter((t) => t.state.status === 'cancelled');
  const byStage = new Map<StageId, Task[]>(stages.map((s) => [s.id, []]));
  for (const task of items)
    // The cancelled are finished work only when asked for, at every width.
    if (showCancelled || task.state.status !== 'cancelled')
      byStage.get(stageOf(task.state.status))?.push(task);
  // Open work by urgency; what is done, the most recently finished first.
  for (const [stage, list] of byStage)
    list.sort(stage === 'done' ? byFinish : byUrgency);
  // What narrows the board, the same at every width: everyone's or yours,
  // then an owner and a topic, each only when the board holds more than one.
  const narrowing = (
    <div className="board-filter" role="group" aria-label="筛选任务">
      <div className="segmented" role="group" aria-label="谁的任务">
        {(
          [
            ['all', '全部'],
            ['mine', '我的'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={who === value}
            onClick={() => {
              onFilter({ ...filter, who: value });
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {owners.size > 1 && (
        <Select
          aria-label="负责人"
          value={owners.has(who) ? who : ''}
          onChange={(event) => {
            onFilter({
              ...filter,
              who: event.currentTarget.value || 'all',
            });
          }}
        >
          <option value="">所有负责人</option>
          {[...owners].map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </Select>
      )}
      {topics.length > 0 && (
        <Select
          aria-label="话题"
          value={topic}
          onChange={(event) => {
            onFilter({ ...filter, topic: event.currentTarget.value });
          }}
        >
          <option value="">所有话题</option>
          {topics.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </Select>
      )}
    </div>
  );
  if (narrow)
    return (
      <BoardList
        data={data}
        byStage={byStage}
        filter={narrowing}
        empty={
          who === 'mine'
            ? '没有你的任务。'
            : who !== 'all' || topic !== ''
              ? '没有符合的任务。'
              : '还没有任务。'
        }
        openId={openId}
        openTask={openTask}
        onNewTask={onNewTask}
        older={older}
        cancelled={{
          count: cancelled.length,
          shown: showCancelled,
          toggle: () => {
            setShowCancelled((v) => !v);
          },
        }}
      />
    );
  return (
    <section aria-label="任务看板">
      {narrowing}
      <div className="board">
        {stages.map((s) => {
          const tasks = byStage.get(s.id) ?? [];
          return (
            <section
              key={s.id}
              className="board-column"
              data-status={s.tone}
              aria-label={s.label}
            >
              <h3 className="column-heading">
                <span className="dot" aria-hidden="true" />
                {s.label}
                {/* How many it holds, as a phone's list says. */}
                {tasks.length > 0 && (
                  <span className="column-count">{tasks.length}</span>
                )}
              </h3>
              {tasks.map((task) => (
                <TaskCard
                  key={task.id}
                  task={task}
                  data={data}
                  href={taskHref(task.id)}
                  onOpen={() => {
                    openTask(task.id);
                  }}
                />
              ))}
              {s.id === 'proposed' && (
                <button
                  type="button"
                  className="add-card"
                  aria-label="新任务"
                  onClick={onNewTask}
                >
                  <PlusIcon />
                </button>
              )}
              {s.id === 'done' && cancelled.length > 0 && (
                <button
                  type="button"
                  className="quiet column-toggle"
                  aria-pressed={showCancelled}
                  onClick={() => {
                    setShowCancelled((v) => !v);
                  }}
                >
                  {showCancelled ? '隐藏已取消' : '显示已取消'}
                </button>
              )}
              {/* Finished work goes back as far as the channel does. */}
              {s.id === 'done' && older.more && (
                <button
                  type="button"
                  className="quiet column-toggle"
                  disabled={older.busy}
                  onClick={older.load}
                >
                  更早的任务
                </button>
              )}
            </section>
          );
        })}
      </div>
    </section>
  );
}
