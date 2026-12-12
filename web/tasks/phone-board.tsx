import { useState } from 'react';
import type { Task } from '../../src/domain/tasks.js';
import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';
import { Empty } from '../shared/empty.js';
import { BoardIcon, PlusIcon, PriorityIcon } from '../shared/icons.js';
import { Group } from '../shared/list.js';
import { memberName } from '../shared/names.js';
import { humanAsk, stages, type StageId } from '../shared/task-status.js';
import { useToday } from '../shared/clock.js';
import { dueLabel, late } from './model.js';

/** How many finished tasks a phone shows before the way to all of them. */
const DONE_SHOWN = 3;

/**
 * A phone's board: the stages as groups, each with how many, the tasks as
 * rows that say what is asked of you, who has them and when they are due.
 * Finished work shows its last few; 全部 or 我的 narrows it; 新任务 floats
 * at the foot.
 */
export function PhoneBoard({
  data,
  byStage,
  mine,
  onMine,
  openTask,
  onNewTask,
  older,
}: {
  data: WorkspaceSnapshot;
  byStage: Map<StageId, Task[]>;
  mine: boolean;
  onMine: (mine: boolean) => void;
  openTask: (id: string) => void;
  onNewTask: () => void;
  older: { more: boolean; busy: boolean; load: () => void };
}) {
  const [allDone, setAllDone] = useState(false);
  const today = useToday();
  const any = stages.some((s) => (byStage.get(s.id)?.length ?? 0) > 0);
  return (
    <section aria-label="任务看板" className="page grouped phone-board">
      <div className="page-body settings-body">
        <div className="segmented" role="group" aria-label="谁的任务">
          {(
            [
              [false, '全部'],
              [true, '我的'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={label}
              type="button"
              aria-pressed={mine === value}
              onClick={() => {
                onMine(value);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {!any && (
          <Empty mark={<BoardIcon size={24} />}>
            {mine ? '没有你的任务。' : '还没有任务。'}
          </Empty>
        )}
        {stages.map((s) => {
          const tasks = byStage.get(s.id) ?? [];
          if (tasks.length === 0) return null;
          const shown =
            s.id === 'done' && !allDone ? tasks.slice(0, DONE_SHOWN) : tasks;
          return (
            <Group key={s.id} title={s.label + ' ' + String(tasks.length)}>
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
                        onClick={() => {
                          openTask(task.id);
                        }}
                      >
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
                          {(ask !== null ||
                            owner !== '' ||
                            task.due !== null) && (
                            <span className="list-row-detail">
                              {ask && <span className="board-ask">{ask}</span>}
                              {[owner, task.due ? dueLabel(task.due) : '']
                                .filter(Boolean)
                                .map((part, at) => (
                                  <span
                                    key={part}
                                    data-late={
                                      at === (owner ? 1 : 0) &&
                                      task.due &&
                                      late(task, today)
                                        ? 'true'
                                        : undefined
                                    }
                                  >
                                    {part}
                                  </span>
                                ))}
                            </span>
                          )}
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
      <button type="button" className="board-new" onClick={onNewTask}>
        <PlusIcon />
        新任务
      </button>
    </section>
  );
}
