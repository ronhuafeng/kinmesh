import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

/** One thing a sheet offers. */
export interface SheetAction {
  label: string;
  onSelect: () => void;
  /** What cannot be undone, or takes something away: last, in red. */
  danger?: boolean;
  disabled?: boolean;
  /** Says what it did in its own row, then closes the sheet itself. */
  stays?: boolean;
}
/**
 * What can be done with a thing, on a phone: rows rising from the foot of
 * the screen over the dimmed page, the destructive one last in red, and
 * 取消 apart. A confirmation is the same sheet: one sentence of what will
 * happen (`note`) over the one action. Choosing closes it, then acts; the
 * dimmed page, Esc and 取消 close it without acting. A sheet that only says
 * how something is done has no actions, and closes on 好.
 */
export function Sheet({
  open,
  label,
  note,
  head,
  actions,
  onClose,
  close = actions.length > 0 ? '取消' : '好',
}: {
  open: boolean;
  label: string;
  note?: string;
  /** Above the actions, such as a row of reactions. */
  head?: ReactNode;
  actions: readonly SheetAction[];
  onClose: () => void;
  /** The words that close it. */
  close?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  const ordered = [
    ...actions.filter((a) => !a.danger),
    ...actions.filter((a) => a.danger),
  ];
  return (
    <dialog
      ref={dialog}
      className="sheet"
      aria-label={label}
      onClose={onClose}
      onClick={(event) => {
        // The dimmed page around the sheet is the dialog itself.
        if (event.target === dialog.current) onClose();
      }}
    >
      {head && <div className="sheet-group sheet-head">{head}</div>}
      <div className="sheet-group">
        {note && <p className="sheet-note">{note}</p>}
        {ordered.map((a) => (
          <button
            key={a.label}
            type="button"
            className="sheet-action"
            data-danger={a.danger ? 'true' : undefined}
            disabled={a.disabled}
            onClick={() => {
              if (!a.stays) onClose();
              a.onSelect();
            }}
          >
            {a.label}
          </button>
        ))}
      </div>
      <div className="sheet-group">
        <button
          type="button"
          className="sheet-action sheet-cancel"
          onClick={onClose}
        >
          {close}
        </button>
      </div>
    </dialog>
  );
}
