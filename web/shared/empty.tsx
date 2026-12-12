import type { ReactNode } from 'react';

/**
 * Nothing there: a quiet round mark, one line, and the one thing to do
 * about it, if there is one.
 */
export function Empty({
  mark,
  children,
  action,
}: {
  mark: ReactNode;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-state-mark" aria-hidden="true">
        {mark}
      </span>
      <p>{children}</p>
      {action}
    </div>
  );
}
