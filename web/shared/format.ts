export function shortTime(iso: string) {
  const date = new Date(iso);
  const today = new Date().toDateString() === date.toDateString();
  return date.toLocaleString(
    'zh-CN',
    today
      ? { hour: '2-digit', minute: '2-digit' }
      : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' },
  );
}
/** The day something happened ("11月18日"), or its time if today. */
export function shortDay(iso: string, now = new Date()) {
  const date = new Date(iso);
  if (date.toDateString() === now.toDateString())
    return date.toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
    });
  return date.toLocaleDateString('zh-CN', {
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
    month: 'short',
    day: 'numeric',
  });
}
/** The time of day alone ("09:41"), where the day is said around it. */
export function clockTime(iso: string) {
  return new Date(iso).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
  });
}
/** The local calendar day an instant falls on, to compare two. */
export function dayOf(iso: string) {
  return new Date(iso).toDateString();
}
/**
 * A conversation's day: "今天", "昨天", the date this year ("11月13日 周四"),
 * otherwise with its year.
 */
export function dayLabel(iso: string, now = new Date()) {
  const date = new Date(iso);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return '今天';
  if (date.toDateString() === yesterday.toDateString()) return '昨天';
  return date.toLocaleDateString('zh-CN', {
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  });
}
/** In a list: the time today, otherwise the day ("11月14日"). */
export function listTime(iso: string) {
  const date = new Date(iso);
  const today = new Date().toDateString() === date.toDateString();
  return date.toLocaleString(
    'zh-CN',
    today
      ? { hour: '2-digit', minute: '2-digit' }
      : { month: 'short', day: 'numeric' },
  );
}
/** Whether an Inbox worker would wake this agent now. */
export function workerConnected(
  wake: readonly { agentId: string; connected: boolean }[],
  agentId: string,
) {
  return wake.find((w) => w.agentId === agentId)?.connected ?? false;
}
/**
 * Chinese runs on without spaces: a sentence built from names and words
 * keeps a space only beside Latin text ("Ada 正在处理", "小助手正在处理").
 */
export function cjk(text: string) {
  return text.replace(
    /(?<=[\p{Script=Han}，。：；）”])[ ]+(?=[\p{Script=Han}（“])/gu,
    '',
  );
}
/**
 * "刚刚" or "5 分钟前", for sentences: whole units that have passed, so 90
 * minutes is still "1 小时前".
 */
export function ago(iso: string, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${String(minutes)} 分钟前`;
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? `${String(hours)} 小时前`
    : `${String(Math.floor(hours / 24))} 天前`;
}
/** Eight in the morning after now, by this browser's clock. */
export function tomorrowMorning(now: Date) {
  const at = new Date(now);
  at.setDate(at.getDate() + (now.getHours() < 8 ? 0 : 1));
  at.setHours(8, 0, 0, 0);
  return at;
}
/** A day ahead, the way a person would say it: 周五 12月19日. */
export function endDay(iso: string) {
  return new Date(iso).toLocaleDateString('zh-CN', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}
