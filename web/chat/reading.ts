import {
  useEffect,
  useRef,
  useState,
  useCallback,
  useLayoutEffect,
} from 'react';
import { type ChatMessage, mine } from './chat-message.js';
import { request, api } from '../shared/api.js';
import { Message, pageOf } from '../../src/domain/communication.js';

/**
 * Marks what arrived while the conversation was open: messages newer than
 * any shown before in this place (a channel, or one of its topics). Older
 * ones loaded by scrolling back did not arrive.
 */
export function useArrivals(
  place: string,
  messages: ChatMessage[],
  me: string,
) {
  const seen = useRef<{ place: string; newest: number } | null>(null);
  const [divider, setDivider] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  // What arrived from others, said politely to a screen reader.
  const [heard, setHeard] = useState<ChatMessage[]>([]);
  useEffect(() => {
    const previous = seen.current;
    const newest = messages.at(-1)?.position ?? 0;
    if (previous?.place !== place) {
      seen.current = { place, newest };
      setDivider(null);
      setFresh(new Set());
      return;
    }
    const arrived = messages.filter((m) => m.position > previous.newest);
    previous.newest = Math.max(previous.newest, newest);
    if (arrived.length === 0) return;
    setFresh(new Set(arrived.map((m) => m.id)));
    const fromOthers = arrived.find((m) => !mine(m, me));
    if (fromOthers) setDivider((old) => old ?? fromOthers.id);
    setHeard(arrived.filter((m) => !mine(m, me)));
  }, [place, messages, me]);
  return { divider, fresh, heard };
}
/**
 * The conversation scrolls in its own box, laid out from its end
 * (`column-reverse`): its offset is measured from the newest message, so
 * what arrives or grows while you are at the end keeps you there, and what
 * appears above the view moves nothing. Within this much of the end, the
 * newest is in view.
 */
const END = 48;
export const atEnd = (box: HTMLElement) =>
  box.clientHeight > 0 && box.scrollTop > -END;
/**
 * Read back, the browser holds what you read from as something below it
 * grows (`overflow-anchor`); where it doesn't yet (Safari), it is held here.
 */
const anchored =
  typeof CSS !== 'undefined' && CSS.supports('overflow-anchor', 'auto');
/**
 * How far below the box's top edge a message ends, as laid out: a message
 * rising in as it arrives must not count as moved. Older messages folding
 * its header into theirs change only what is above its text, so its end is
 * what holds still.
 */
function endOf(row: HTMLElement, box: HTMLElement) {
  const { transform } = getComputedStyle(row);
  const shift = transform === 'none' ? 0 : new DOMMatrix(transform).m42;
  return (
    row.getBoundingClientRect().bottom - shift - box.getBoundingClientRect().top
  );
}
/** Puts a message back where it ended, `end` below the box's top edge. */
function put(box: HTMLElement, row: HTMLElement, end: number) {
  const moved = endOf(row, box) - end;
  // Less than a pixel is where it was.
  if (Math.abs(moved) >= 1) box.scrollTop += moved;
}
/** The first message whose end is in view: what is being read from. */
function readFrom(box: HTMLElement) {
  const rows = box.querySelectorAll<HTMLElement>(
    '.messages > li[id^="message-"]',
  );
  const top = box.getBoundingClientRect().top;
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const row = rows[middle];
    if (row && row.getBoundingClientRect().bottom <= top) low = middle + 1;
    else high = middle;
  }
  return rows[low];
}
/** A message a conversation is asked to open at; each asking is its own. */
export interface Opening {
  id: string;
}
/** Where a message ended, below the box's top edge. */
interface Place {
  id: string;
  end: number;
}
/** How a place's conversation is being read. */
interface Reading {
  place: string;
  /** The message read from; null at the end. */
  at: Place | null;
  /** Where you had stopped reading as it opened: the "new since" line. */
  unread: string | null;
  /**
   * The message still to be reached, however far back: shown and marked
   * (no `end`), or put back where it ended.
   */
  goal: { id: string; end: number | null } | null;
  /** The last opening asked for here, gone to once. */
  asked: Opening | null;
}
/** Notes what is read from, as the view now is. */
function note(h: Reading, view: HTMLElement) {
  // Hidden under a page, nothing is being read.
  if (view.clientHeight === 0) return;
  const row = atEnd(view) ? undefined : readFrom(view);
  h.at = row
    ? { id: row.id.slice('message-'.length), end: endOf(row, view) }
    : null;
}
/**
 * Goes to the message still to be reached, once it is there; true when it
 * went. One that isn't there, with nothing older, is given up.
 */
function reach(h: Reading, view: HTMLElement, further: string | null) {
  const goal = h.goal;
  if (!goal) return false;
  const row = document.getElementById('message-' + goal.id);
  if (!row) {
    if (further === null) h.goal = null;
    return false;
  }
  h.goal = null;
  if (goal.end !== null) put(view, row, goal.end);
  else {
    // Shown and marked, so the eye finds it.
    row.scrollIntoView({ block: 'center', behavior: 'instant' });
    row.dataset.flash = 'true';
    setTimeout(() => {
      delete row.dataset.flash;
    }, 1600);
  }
  note(h, view);
  return true;
}
/** Scrolls the view to `top`: 0 is the end, the top of what is there below. */
function scrollTo(view: HTMLElement, top: number) {
  view.scrollTop = top;
}
/**
 * How each place was being read during this visit: coming back to it (from
 * another view, a page, or Back) shows the message you were reading.
 */
const readings = new Map<string, Reading>();
/** Signed out: nothing of where anyone was reading is left. */
export const forgetReadings = () => {
  readings.clear();
};
/**
 * How a place opens: where you were reading it, unless you had read to its
 * end and more has come since; else at the first message you haven't read,
 * or the newest. A message asked for leads.
 */
function opening(
  place: string,
  firstUnread: string | null,
  target: Opening | null,
): Reading {
  const kept = readings.get(place);
  const reading: Reading =
    kept &&
    !(kept.at === null && firstUnread !== null && firstUnread !== kept.unread)
      ? { ...kept, goal: kept.goal ?? kept.at }
      : {
          place,
          at: null,
          unread: firstUnread,
          goal: firstUnread === null ? null : { id: firstUnread, end: null },
          asked: kept?.asked ?? null,
        };
  if (target !== null && target !== reading.asked) {
    reading.goal = { id: target.id, end: null };
    reading.asked = target;
  }
  return reading;
}
/**
 * A conversation reads from the end (see `END`): it opens where you stopped
 * reading (see `opening`), already there on its first paint. A message it
 * is opened at is reached however far back it is, from the top of what is
 * there, never by way of the end. `sent()` goes to the end, so what you
 * just sent comes into view however far back you were. Your own scroll is
 * never answered with another.
 */
export function useReadingPosition(
  place: string,
  messages: ChatMessage[],
  {
    firstUnread,
    target,
    older,
    reachOlder,
  }: {
    firstUnread: string | null;
    target: Opening | null;
    /** The cursor to older messages; null at the channel's beginning. */
    older: string | null;
    reachOlder: (cursor: string) => void;
  },
) {
  // Decided as the place opens, so that its first paint is already there.
  const [opened, setOpened] = useState(() =>
    opening(place, firstUnread, target),
  );
  let current = opened;
  if (opened.place !== place) {
    current = opening(place, firstUnread, target);
    setOpened(current);
  }
  const held = useRef<Reading | null>(null);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  // Whether the newest message is in view, for the way back to it: noted
  // as the box scrolls, which every move of it does.
  const [end, setEnd] = useState(true);
  // Listening before the box is first moved: every move is noted.
  useLayoutEffect(() => {
    if (!box) return;
    // Reading moves the position.
    const scrolled = () => {
      setEnd(atEnd(box));
      if (held.current) note(held.current, box);
    };
    box.addEventListener('scroll', scrolled, { passive: true });
    let height = box.clientHeight;
    const sized = new ResizeObserver(() => {
      const h = held.current;
      const was = height;
      height = box.clientHeight;
      if (!h || height === 0) return;
      // Shown again from under a page: where it was being read.
      if (was === 0) {
        const row = h.at && document.getElementById('message-' + h.at.id);
        if (row && h.at) put(box, row, h.at.end);
        else if (!h.at) scrollTo(box, 0);
        return;
      }
      // Something below what is read from grew, where the browser doesn't
      // hold it.
      if (anchored || !h.at) return;
      const row = document.getElementById('message-' + h.at.id);
      if (row) put(box, row, h.at.end);
    });
    sized.observe(box);
    if (box.firstElementChild) sized.observe(box.firstElementChild);
    return () => {
      box.removeEventListener('scroll', scrolled);
      sized.disconnect();
    };
  }, [box]);
  useLayoutEffect(() => {
    if (!box) return;
    const h = held.current;
    if (h?.place !== place) {
      const now = { ...current };
      held.current = now;
      readings.set(place, now);
      // What isn't there yet is reached from the top of what is.
      if (!reach(now, box, older)) {
        scrollTo(box, now.goal ? -box.scrollHeight : 0);
        note(now, box);
      }
    } else {
      if (target !== null && target !== h.asked) {
        h.goal = { id: target.id, end: null };
        h.asked = target;
      }
      reach(h, box, older);
    }
  }, [place, messages, target, current, older, box]);
  // Not there yet: read further back, a page at a time, until it is.
  useEffect(() => {
    const h = held.current;
    if (h?.place === place && h.goal !== null && older !== null)
      reachOlder(older);
  }, [place, messages, target, older, reachOlder]);
  return {
    /** The conversation's scrolling box. */
    scroller: setBox,
    box,
    atEnd: end,
    /** Where you had stopped reading as this place opened. */
    unread: current.unread,
    sent: () => {
      if (box) scrollTo(box, 0);
      if (held.current) held.current.at = null;
      setEnd(true);
    },
  };
}
/**
 * Tells the hub what you have read: while the channel has something unread,
 * once its newest message is in view in a visible tab, you have read up to
 * it, in the topic you are reading or in the whole channel. Each message is
 * told once; one that didn't go is told again at the next look.
 */
export function useMarkRead(
  channelPath: string,
  topicId: string,
  newest: string | undefined,
  unread: boolean,
  permitted: boolean,
  box: HTMLElement | null,
  /** Whether the newest is in view, as last noted: a reason to look again. */
  shown: boolean,
) {
  const told = useRef('');
  useEffect(() => {
    if (!unread || !permitted || newest === undefined || !box || !shown) return;
    const key = channelPath + ' ' + topicId + ' ' + newest;
    const look = () => {
      if (told.current === key) return;
      if (document.visibilityState !== 'visible' || !atEnd(box)) return;
      told.current = key;
      request(channelPath + '/read', {
        messageId: newest,
        topicId: topicId === '' ? null : topicId,
      }).catch(() => {
        if (told.current === key) told.current = '';
      });
    };
    look();
    document.addEventListener('visibilitychange', look);
    return () => {
      document.removeEventListener('visibilitychange', look);
    };
  }, [channelPath, topicId, newest, unread, permitted, box, shown]);
}
/**
 * The messages older than the workspace's window, read a page at a time
 * from `path` with the cursor each page gives: `cursor` is undefined until
 * the first page is read, null at the channel's beginning. Messages that
 * fall out of the window as new ones arrive are kept here, so what was
 * read back has no gap.
 */
export function useArchive(
  path: string,
  place: string,
  windowed: ChatMessage[],
) {
  const [state, setState] = useState<{
    place: string;
    items: ChatMessage[];
    cursor: string | null | undefined;
  }>({ place, items: [], cursor: undefined });
  const current =
    state.place === place
      ? state
      : { place, items: [] as ChatMessage[], cursor: undefined };
  const at = useRef(place);
  const asking = useRef<string | null>(null);
  useLayoutEffect(() => {
    at.current = place;
  }, [place]);
  const load = useCallback(
    (cursor: string) => {
      if (asking.current === cursor) return;
      asking.current = cursor;
      const from = place;
      void api(path + '?limit=100&cursor=' + encodeURIComponent(cursor))
        .then((raw) => {
          if (at.current !== from) return;
          const page = pageOf(Message).parse(raw);
          setState((old) => {
            const kept = old.place === from ? old.items : [];
            const ids = new Set(kept.map((m) => m.id));
            return {
              place: from,
              items: [...page.items.filter((m) => !ids.has(m.id)), ...kept],
              cursor: page.nextCursor,
            };
          });
        })
        .catch(() => undefined)
        .finally(() => {
          if (asking.current === cursor) asking.current = null;
        });
    },
    [path, place],
  );
  // What leaves the window's old end stays read.
  const before = useRef<ChatMessage[]>(windowed);
  useEffect(() => {
    const previous = before.current;
    before.current = windowed;
    const oldest = windowed[0]?.position;
    if (oldest === undefined) return;
    setState((old) => {
      if (old.place !== place || old.cursor === undefined) return old;
      const ids = new Set(old.items.map((m) => m.id));
      const dropped = previous.filter(
        (m) => m.position < oldest && !ids.has(m.id),
      );
      if (dropped.length === 0) return old;
      return {
        ...old,
        items: [...old.items, ...dropped].sort(
          (a, b) => a.position - b.position,
        ),
      };
    });
  }, [windowed, place]);
  return { items: current.items, cursor: current.cursor, load };
}
/**
 * Asks for older messages once the top of the conversation comes near:
 * scrolling up reads further back, until there is nothing older.
 */
export function useEarlier(
  older: string | null,
  onEarlier: (cursor: string) => void,
  box: HTMLElement | null,
) {
  const top = useRef<HTMLDivElement>(null);
  const ask = useRef(onEarlier);
  useEffect(() => {
    ask.current = onEarlier;
  }, [onEarlier]);
  useEffect(() => {
    const edge = top.current;
    if (!edge || !box || older === null) return;
    const watch = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) ask.current(older);
      },
      { root: box, rootMargin: '600px 0px 0px 0px' },
    );
    watch.observe(edge);
    return () => {
      watch.disconnect();
    };
  }, [older, box]);
  return top;
}
