import { useEffect, useRef, useState, type ReactNode } from 'react';
import { type Task, TaskPriority } from '../../src/domain/tasks.js';
import { DueIcon, PriorityIcon } from '../shared/icons.js';
import { usePhone } from '../shared/screen-size.js';
import { Sheet } from '../shared/sheet.js';
import { Select } from '../shared/select.js';
import { dueLabel, priorityLabels } from './model.js';

/**
 * A value beside the people that isn't someone: its glyph where their face
 * would be, so every value starts on one edge.
 */
export function SideValue({
  icon,
  children,
}: {
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <span className="side-value">
      <span className="side-icon" aria-hidden="true">
        {icon}
      </span>
      {children}
    </span>
  );
}
/** A day as the date field holds it, in local time. */
function isoDay(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    String(date.getFullYear()) +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate())
  );
}
/** `days` from today. */
function fromToday(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return isoDay(date);
}
/**
 * A phone's due day: the row says it, and opens a sheet of the days people
 * mean (today, tomorrow, next Monday), any other day, or none.
 */
function DueChoice({ due }: { due: string | null }) {
  const [value, setValue] = useState(due ?? '');
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const chosen = useRef(false);
  // The draft kept from each input hears of a day chosen in the sheet.
  useEffect(() => {
    if (!chosen.current) return;
    chosen.current = false;
    field.current?.dispatchEvent(new Event('input', { bubbles: true }));
  }, [value]);
  const choose = (day: string) => {
    chosen.current = true;
    setValue(day);
  };
  const monday = (8 - new Date().getDay()) % 7 || 7;
  return (
    <SideValue icon={<DueIcon />}>
      <input
        ref={field}
        type="date"
        name="due"
        aria-label="截止日期"
        className="visually-hidden"
        tabIndex={-1}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
        }}
      />
      <button
        type="button"
        className="side-input due-choice"
        aria-label={'截止：' + (value ? dueLabel(value) : '不设')}
        onClick={() => {
          setOpen(true);
        }}
      >
        {value ? dueLabel(value) : '不设'}
      </button>
      <Sheet
        open={open}
        label="截止"
        actions={[
          {
            label: '今天',
            onSelect: () => {
              choose(fromToday(0));
            },
          },
          {
            label: '明天',
            onSelect: () => {
              choose(fromToday(1));
            },
          },
          {
            label: '下周一',
            onSelect: () => {
              choose(fromToday(monday));
            },
          },
          {
            label: '选择日期',
            onSelect: () => {
              const input = field.current;
              if (!input) return;
              try {
                input.showPicker();
              } catch {
                input.focus();
              }
            },
          },
          ...(value
            ? [
                {
                  label: '不设截止',
                  onSelect: () => {
                    choose('');
                  },
                },
              ]
            : []),
        ]}
        onClose={() => {
          setOpen(false);
        }}
      />
    </SideValue>
  );
}
/** The due day: on a phone a row of days people mean, else the date field. */
function Due({ due }: { due: string | null }) {
  const phone = usePhone();
  // Empty, the field says so in words, as a person picker says 选择…,
  // not in the browser's 年/月/日.
  const [empty, setEmpty] = useState(!due);
  return phone ? (
    <DueChoice due={due} />
  ) : (
    <SideValue icon={<DueIcon />}>
      <span className="due-field">
        <input
          type="date"
          name="due"
          aria-label="截止日期"
          className="side-input"
          defaultValue={due ?? ''}
          data-empty={empty ? 'true' : undefined}
          onInput={(e) => {
            setEmpty(e.currentTarget.value === '');
          }}
          // The calendar glyph beside it is the field's own mark, so the
          // field itself opens the browser's calendar.
          onClick={(e) => {
            try {
              e.currentTarget.showPicker();
            } catch {
              // Without a click to answer, the field is still typed in.
            }
          }}
        />
        {empty && (
          <span className="due-empty" aria-hidden="true">
            不设截止
          </span>
        )}
      </span>
    </SideValue>
  );
}
/** When it is due and how much it matters, chosen. */
export function DueAndPriority({
  due,
  priority,
}: Pick<Task, 'due' | 'priority'>) {
  return {
    due: <Due due={due} />,
    priority: (
      <SideValue icon={<PriorityIcon />}>
        <Select
          name="priority"
          aria-label="优先级"
          className="side-input"
          defaultValue={priority}
        >
          {TaskPriority.options.map((p) => (
            <option key={p} value={p}>
              {priorityLabels[p]}
            </option>
          ))}
        </Select>
      </SideValue>
    ),
  };
}
