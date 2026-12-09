import { useEffect, useState } from 'react';
import { z } from 'zod';
import { api } from '../shared/api.js';
import { ActionForm } from '../shared/forms.js';

const Unclaimed = z.object({
  items: z.array(z.object({ id: z.string(), name: z.string() })),
});

/**
 * Beside a new channel's name, the projects in the team's T3 that no
 * channel is yet: adding one makes it a channel, private, with you in it.
 */
export function T3Projects({
  teamId,
  onDone,
}: {
  teamId: string;
  onDone: (channelId: string) => void;
}) {
  const [projects, setProjects] = useState<z.infer<typeof Unclaimed>['items']>(
    [],
  );
  useEffect(() => {
    const reading = new AbortController();
    // T3 away or not connected: there is simply nothing to add from it.
    void api(`/api/teams/${teamId}/t3/projects`, { signal: reading.signal })
      .then((raw) => {
        setProjects(Unclaimed.parse(raw).items);
      })
      .catch(() => undefined);
    return () => {
      reading.abort();
    };
  }, [teamId]);
  if (projects.length === 0) return null;
  return (
    <ul
      className="left-channels"
      aria-label="T3 中的项目"
      data-beside-field
      // A click here keeps the new channel's field open: adding a project
      // is its other answer.
      onMouseDown={(event) => {
        event.preventDefault();
      }}
    >
      {projects.map((p) => (
        <li key={p.id}>
          <span>
            <span aria-hidden="true">#</span> {p.name}
          </span>
          <ActionForm
            title={'添加 ' + p.name}
            path={`/api/teams/${teamId}/t3/projects/${encodeURIComponent(p.id)}/claim`}
            build={() => ({})}
            submit="添加"
            onResult={(raw) => {
              onDone(z.object({ id: z.string() }).parse(raw).id);
            }}
            onDone={() => undefined}
          />
        </li>
      ))}
    </ul>
  );
}
