import { useEffect, useState } from 'react';
import type { z } from 'zod';
import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';
import { T3Projects, T3Thread } from '../../src/domain/t3-projects.js';
import { threadLink } from '../../src/workspace/links.js';
import { api } from '../shared/api.js';
import { useMinute } from '../shared/clock.js';
import { Avatar } from '../shared/faces.js';
import { ago, clockTime, shortTime } from '../shared/format.js';
import { ProjectsIcon } from '../shared/icons.js';
import { Group, OpenRow } from '../shared/list.js';
import { Markdown } from '../shared/markdown.js';
import { Page } from '../shared/page.js';
import { T3Bar } from './t3-bar.js';

/**
 * What T3 holds, read when the page opens: undefined until it answers,
 * null when it can't be read.
 */
function useT3<T>(path: string, parse: (raw: unknown) => T) {
  const [read, setRead] = useState<T | null | undefined>(undefined);
  useEffect(() => {
    const reading = new AbortController();
    void api(path, { signal: reading.signal })
      .then((raw) => {
        setRead(parse(raw));
      })
      .catch(() => {
        if (!reading.signal.aborted) setRead(null);
      });
    return () => {
      reading.abort();
    };
    // The path says what is read; `parse` is the same each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
  return read;
}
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
 * The team's projects in T3 that are no channel's, each with the threads
 * people opened in it, the most recently changed first. A thread opens as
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
  const projects = useT3(`/api/teams/${data.team.id}/t3/projects`, (raw) =>
    T3Projects.parse(raw),
  );
  return (
    <Page label="项目" onClose={onClose} className="projects" bar={false}>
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
  const read = useT3(
    `/api/teams/${data.team.id}/t3/projects/${encodeURIComponent(project)}/threads/${encodeURIComponent(thread)}`,
    (raw) => T3Thread.parse(raw),
  );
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
                const continued = sameAuthor(read.messages[i - 1], m);
                return (
                  <li
                    key={m.id}
                    data-kind="t3"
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
                            {shortTime(m.createdAt)}
                          </time>
                        </header>
                      )}
                      <Markdown text={m.body} />
                    </div>
                  </li>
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
