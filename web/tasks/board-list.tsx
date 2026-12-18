import { type ReactNode, useState } from 'react';
import type { Task } from '../../src/domain/tasks.js';
import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';
import { Empty } from '../shared/empty.js';
import { BoardIcon, PlusIcon, PriorityIcon } from '../shared/icons.js';
import { Group } from '../shared/list.js';
import { memberName } from '../shared/names.js';
import { humanAsk, stages, type StageId } from '../shared/task-status.js';
import { useToday } from '../shared/clock.js';
import { dueLabel, late } from './model.js';

/** How many finished tasks the list shows before the way to all of them. */
const DONE_SHOWN = 3;

/**
 * A board too narrow for five columns (a phone, a tablet held upright, or
 * beside an open task): the stages as groups, each with how many, the tasks
 * as rows that say what is asked of you, who has them and when they are
 * due. Finished work shows its last few; the board's own filter narrows it,
 * 新任务 at the end of its row (on a phone it floats at the foot).
 */
export function BoardList({
  data,
  byStage,
  filter,
  empty,
  openId,
  openTask,
  onNewTask,
  older,
  cancelled,
}: {
  data: WorkspaceSnapshot;
  byStage: Map<StageId, Task[]>;
  /** What narrows the board: the same bar as above its columns. */
  filter: ReactNode;
  /** Said when nothing is left to show. */
  empty: string;
  /** The task whose page is open beside it. */
  openId: string | null;
  openTask: (id: string) => void;
  onNewTask: () => void;
  older: { more: boolean; busy: boolean; load: () => void };
  /** The cancelled, kept out of finished work until asked for. */
  cancelled: { count: number; shown: boolean; toggle: () => void };
}) {
  const [allDone, setAllDone] = useState(false);
  const today = useToday();
  const any = stages.some((s) => (byStage.get(s.id)?.length ?? 0) > 0);
  return (
    <section aria-label="任务看板" className="page board-list">
      <div className="page-body settings-body">
        <div className="board-head">
          {filter}
          <button type="button" className="board-new" onClick={onNewTask}>
            <PlusIcon />
            新任务
          </button>
        </div>
        {!any && <Empty mark={<BoardIcon size={24} />}>{empty}</Empty>}
        {stages.map((s) => {
          const tasks = byStage.get(s.id) ?? [];
          const toggles = s.id === 'done' && cancelled.count > 0;
          if (tasks.length === 0 && !toggles) return null;
          const shown =
            s.id === 'done' && !allDone ? tasks.slice(0, DONE_SHOWN) : tasks;
          return (
            <Group
              key={s.id}
              title={
                tasks.length > 0
                  ? s.label + ' ' + String(tasks.length)
                  : s.label
              }
            >
              <ul className="list-rows" data-status={s.tone}>
                {shown.map((task) => {
                  const ask = humanAsk(task, data);
                  const owner =
                    task.state.status === 'cancelled'
                      ? '已取消'
                      : task.state.owner
                        ? memberName(task.state.owner, data)
                        : '';
                  return (
                    <li key={task.id} className="list-row board-row">
                      <button
                        type="button"
                        className="list-row-main"
                        aria-current={task.id === openId ? 'true' : undefined}
                        onClick={() => {
                          openTask(task.id);
                        }}
                      >
                        <span
                          className="board-dot"
                          data-status={task.state.status}
                          aria-hidden="true"
                        />
                        <span className="list-row-text">
                          <span className="list-row-title">
                            {task.priority === 'high' && (
                              <span className="card-priority" title="高优先级">
                                <PriorityIcon />
                                <span className="visually-hidden">
                                  高优先级：
                                </span>
                              </span>
                            )}
                            {task.title}
                          </span>
                          <span className="list-row-detail">
                            {ask && <span className="board-ask">{ask}</span>}
                            {owner && <span>{owner}</span>}
                            {task.due && (
                              <span
                                data-late={
                                  late(task, today) ? 'true' : undefined
                                }
                              >
                                {dueLabel(task.due)}
                              </span>
                            )}
                            <span>#{task.position}</span>
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
                {s.id === 'done' && !allDone && tasks.length > DONE_SHOWN && (
                  <li className="list-row">
                    <button
                      type="button"
                      className="list-row-main board-more"
                      onClick={() => {
                        setAllDone(true);
                      }}
                    >
                      全部 {tasks.length} 个已完成
                    </button>
                  </li>
                )}
                {toggles && (
                  <li className="list-row">
                    <button
                      type="button"
                      className="list-row-main board-more"
                      aria-pressed={cancelled.shown}
                      onClick={cancelled.toggle}
                    >
                      {cancelled.shown ? '隐藏已取消' : '显示已取消'}
                    </button>
                  </li>
                )}
                {s.id === 'done' && allDone && older.more && (
                  <li className="list-row">
                    <button
                      type="button"
                      className="list-row-main board-more"
                      disabled={older.busy}
                      onClick={older.load}
                    >
                      更早的任务
                    </button>
                  </li>
                )}
              </ul>
            </Group>
          );
        })}
      </div>
    </section>
  );
}
