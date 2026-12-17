import { type ReactNode, useId } from 'react';
import { NextIcon } from './icons.js';
import { PlaceLink } from './place-link.js';
import { usePhone } from './screen-size.js';

/**
 * A settings group: a small heading over its rows, which hairlines divide.
 * A page of one group has no heading; the map already names it.
 */
export function Group({
  title,
  objects = false,
  children,
}: {
  title?: string;
  /** Rows that are things (browsers, connections), held in a card;
   * otherwise rows of settings, on the page between hairlines. */
  objects?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className="settings-group"
      data-objects={objects || undefined}
      aria-label={title}
    >
      {title && <h2 className="settings-group-title">{title}</h2>}
      {children}
    </section>
  );
}
/** A state beside what it is about: on (green, with a dot) or quiet. */
export function Pill({
  on = false,
  children,
}: {
  on?: boolean;
  children: ReactNode;
}) {
  return (
    <span className="state-pill" data-tone={on ? 'on' : undefined}>
      {children}
    </span>
  );
}
/** One row: its label, then its value or control at the column's end. */
export function Row({
  label,
  children,
}: {
  label: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="you-row">
      <span className="you-row-label">{label}</span>
      <span className="you-row-end">{children}</span>
    </div>
  );
}
/**
 * A row that opens what it names: its label, then its value and a chevron
 * at the column's end; the whole row is the target. A place is a link to
 * its address; anything else (a choice, a step) is a button. A place can
 * be told the person is near it, to have ready what it opens.
 */
export function OpenRow({
  label,
  value,
  href,
  onOpen,
  onNear,
}: {
  label: ReactNode;
  value?: ReactNode;
  href?: string;
  onOpen: () => void;
  /** The person is about to open it: pointing at it, reaching it, pressing. */
  onNear?: () => void;
}) {
  const body = (
    <>
      <span className="you-row-label">{label}</span>
      <span className="open-row-end">
        {value}
        <NextIcon />
      </span>
    </>
  );
  return href ? (
    <PlaceLink
      className="you-row open-row"
      href={href}
      onOpen={onOpen}
      onPointerEnter={onNear}
      onPointerDown={onNear}
      onFocus={onNear}
    >
      {body}
    </PlaceLink>
  ) : (
    <button type="button" className="you-row open-row" onClick={onOpen}>
      {body}
    </button>
  );
}
/**
 * A row whose value is one of a few: it reads as the value and a chevron,
 * and a press anywhere on the row opens the choices (the system's own
 * picker on a phone). Choices may come in groups, and some may be listed
 * without being choosable.
 */
export function SelectRow<T extends string>({
  label,
  options,
  value,
  shown,
  disabled,
  onChoose,
}: {
  label: string;
  options: readonly {
    id: T;
    label: string;
    group?: string;
    disabled?: boolean;
  }[];
  value: T;
  /** What the row reads as, when not the chosen option's label. */
  shown?: ReactNode;
  disabled?: boolean;
  onChoose: (id: T) => void;
}) {
  const groups = [...new Set(options.map((o) => o.group))];
  const option = (o: (typeof options)[number]) => (
    <option key={o.id} value={o.id} disabled={o.disabled}>
      {o.label}
    </option>
  );
  return (
    <div className="you-row select-row">
      <span className="you-row-label">{label}</span>
      <span className="open-row-end">
        {shown ?? options.find((o) => o.id === value)?.label}
        <NextIcon />
      </span>
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const chosen = options.find(
            (o) => o.id === event.currentTarget.value,
          );
          if (chosen) onChoose(chosen.id);
        }}
      >
        {groups.map((g) =>
          g === undefined ? (
            options.filter((o) => o.group === undefined).map(option)
          ) : (
            <optgroup key={g} label={g}>
              {options.filter((o) => o.group === g).map(option)}
            </optgroup>
          ),
        )}
      </select>
    </div>
  );
}
/**
 * One thing in a list (a person, a channel, an agent, a file): its face or
 * mark, its name over what to know, and what can be done at the end. The
 * row opens it when there is somewhere to go.
 */
export function ListRow({
  lead,
  title,
  detail,
  end,
  onOpen,
  quiet,
}: {
  lead: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  end?: ReactNode;
  onOpen?: () => void;
  /** Not current (a channel left): in the muted ink. */
  quiet?: boolean;
}) {
  const body = (
    <>
      {lead}
      <span className="list-row-text">
        <span className="list-row-title">{title}</span>
        {detail && <span className="list-row-detail">{detail}</span>}
      </span>
    </>
  );
  return (
    <li className="list-row" data-quiet={quiet ? 'true' : undefined}>
      {onOpen ? (
        <button type="button" className="list-row-main" onClick={onOpen}>
          {body}
        </button>
      ) : (
        <span className="list-row-main">{body}</span>
      )}
      {end && <span className="list-row-end">{end}</span>}
    </li>
  );
}
/**
 * A row with its choice at the end: the segmented control. `title` says
 * what the row does, when its label alone may not: on hover, and to a
 * screen reader as the choices' description.
 */
export function ChoiceRow<T extends string>({
  label,
  title,
  options,
  value,
  disabled,
  onChoose,
}: {
  label: string;
  title?: string;
  options: readonly { id: T; label: string; title?: string }[];
  value: T;
  disabled: boolean;
  onChoose: (id: T) => void;
}) {
  const id = useId();
  // A phone has no room beside the label: the row opens the system's picker.
  const phone = usePhone();
  if (phone)
    return (
      <SelectRow
        label={label}
        options={options}
        value={value}
        disabled={disabled}
        onChoose={(chosen) => {
          if (chosen !== value) onChoose(chosen);
        }}
      />
    );
  return (
    <div className="you-row">
      <span id={id} {...(title ? { title } : {})}>
        {label}
      </span>
      <div
        className="segmented"
        role="group"
        aria-labelledby={id}
        {...(title ? { 'aria-description': title } : {})}
      >
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            aria-pressed={value === o.id}
            disabled={disabled}
            {...(o.title ? { title: o.title } : {})}
            onClick={() => {
              if (o.id !== value) onChoose(o.id);
            }}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}
