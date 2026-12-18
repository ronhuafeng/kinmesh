import { useToday } from './clock.js';
import { dayLabel } from './format.js';

/**
 * A new day's divider, said against the shared clock's day: a conversation
 * left open overnight says 昨天 for yesterday without anything arriving.
 */
export function DayDivider({ at }: { at: string }) {
  const today = useToday();
  return (
    <li className="day-divider" role="separator">
      <time dateTime={at}>{dayLabel(at, today)}</time>
    </li>
  );
}
