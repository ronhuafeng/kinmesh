import { Fragment, useEffect, useRef } from 'react';
import type { z } from 'zod';
import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';
import type { T3Thread } from '../../src/domain/t3-projects.js';
import { threadLink } from '../../src/workspace/links.js';
import { useMinute } from '../shared/clock.js';
import { Avatar } from '../shared/faces.js';
import { DayDivider } from '../shared/day-divider.js';
import { ago, clockTime, dayOf, shortTime } from '../shared/format.js';
import { ProjectsIcon } from '../shared/icons.js';
import { Group, OpenRow } from '../shared/list.js';
import { Markdown } from '../shared/markdown.js';
import { Page } from '../shared/page.js';
import { T3Bar } from './t3-bar.js';
import { readThreadAhead, useProjects, useThread } from './t3-read.js';

/** Nothing to read: said once, in the middle of the page. */
function Nothing({ children }: { children: string }) {
  return (
    <div className="empty-state">
      <span className="empty-state-mark" aria-hidden="true">
        <ProjectsIcon size={24} />
      </span>
      <p>{children}</p>
    </div>
  );
}

/**
 * The team's projects in T3, each with the threads people opened in it,
 * the most recently changed first. A thread opens as
 * its own page.
 */
export function ProjectsPage({
  data,
  onClose,
  href,
  onOpen,
}: {
  data: WorkspaceSnapshot;
  onClose: () => void;
  href: (project: string, thread: string) => string;
  onOpen: (project: string, thread: string) => void;
}) {
  const now = useMinute();
  const projects = useProjects(data.team.id);
  return (
    <Page
      label="项目"
      onClose={onClose}
      className="projects grouped"
      tabLeadsBack
    >
      {projects === null ? (
        <Nothing>现在读不到 T3。</Nothing>
      ) : projects?.items.length === 0 ? (
        <Nothing>T3 里还没有人在频道之外的项目中开过对话。</Nothing>
      ) : (
        projects?.items.map((p) => (
          <Group key={p.id} title={p.name}>
            {p.threads.map((t) => (
              <OpenRow
                key={t.id}
                label={t.title}
                value={
                  <time dateTime={t.updatedAt} title={shortTime(t.updatedAt)}>
                    {ago(t.updatedAt, now)}
                  </time>
                }
                href={href(p.id, t.id)}
                onNear={() => {
                  readThreadAhead(data.team.id, p.id, t.id);
                }}
                onOpen={() => {
                  onOpen(p.id, t.id);
                }}
              />
            ))}
          </Group>
        ))
      )}
    </Page>
  );
}

type Said = z.infer<typeof T3Thread>['messages'][number];
const sameAuthor = (a: Said | undefined, b: Said) =>
  a?.author.actor === b.author.actor && a.author.model === b.author.model;
/**
 * Someone in T3, whom T3 doesn't name: a person there is T3's user, the
 * agent answering is the model its thread runs.
 */
const nameOf = ({ actor, model }: Said['author']) =>
  actor === 'user' ? 'T3 用户' : (model ?? 'T3 智能体');

/**
 * A thread a person opened in T3, read as a conversation: what was said, by
 * whom, and the way on, which is in T3.
 */
export function ThreadPage({
  data,
  project,
  thread,
  onClose,
}: {
  data: WorkspaceSnapshot;
  project: string;
  thread: string;
  onClose: () => void;
}) {
  const read = useThread(data.team.id, project, thread);
  // It opens on the latest exchange: the last thing a person asked at the
  // top, its answer and the way on under it, what came before above. Once
  // for a thread; what T3 says later moves nothing under the reader.
  const latest = useRef<HTMLLIElement>(null);
  const opened = useRef<string | null>(null);
  const shown = read != null;
  useEffect(() => {
    if (!shown || opened.current === thread) return;
    opened.current = thread;
    // With its day, when it is the day's first.
    const asked = latest.current;
    const day = asked?.previousElementSibling;
    (day?.classList.contains('day-divider') ? day : asked)?.scrollIntoView({
      block: 'start',
    });
  }, [shown, thread]);
  // Where the latest exchange starts: the first of what a person last said.
  let asked = read?.messages.findLastIndex((m) => m.author.actor === 'user');
  while (asked && read?.messages[asked - 1]?.author.actor === 'user') asked--;
  return (
    <Page
      label={read?.title ?? '项目'}
      onClose={onClose}
      className="projects thread"
    >
      {read === null ? (
        <Nothing>现在读不到这段对话。</Nothing>
      ) : (
        read && (
          <>
            <h1>{read.title}</h1>
            <ol className="messages" aria-label={read.title}>
              {read.messages.map((m, i) => {
                const name = nameOf(m.author);
                const before = read.messages[i - 1];
                const newDay =
                  before === undefined ||
                  dayOf(before.createdAt) !== dayOf(m.createdAt);
                const continued = !newDay && sameAuthor(before, m);
                return (
                  <Fragment key={m.id}>
                    {newDay && <DayDivider at={m.createdAt} />}
                    <li
                      ref={i === asked && i > 0 ? latest : undefined}
                      data-kind="t3"
                      data-actor={m.author.actor}
                      data-continued={continued ? 'true' : undefined}
                    >
                      {continued ? (
                        <time className="gutter-time" dateTime={m.createdAt}>
                          <span className="visually-hidden">{name} </span>
                          {clockTime(m.createdAt)}
                        </time>
                      ) : (
                        <Avatar
                          kind={m.author.actor === 'user' ? 'human' : 'agent'}
                          name={name}
                        />
                      )}
                      <div className="message-body">
                        {!continued && (
                          <header>
                            <strong>{name}</strong>
                            <time
                              dateTime={m.createdAt}
                              title={shortTime(m.createdAt)}
                            >
                              {clockTime(m.createdAt)}
                            </time>
                          </header>
                        )}
                        <div className="message-text">
                          <Markdown text={m.body} />
                        </div>
                      </div>
                    </li>
                  </Fragment>
                );
              })}
            </ol>
            <T3Bar
              href={
                data.nativeT3Origin &&
                threadLink(data.nativeT3Origin, {
                  backend: 't3',
                  environmentId: read.environmentId,
                  threadId: read.threadId,
                })
              }
            />
          </>
        )
      )}
    </Page>
  );
}
