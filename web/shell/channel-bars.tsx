import { ActionForm } from '../shared/forms.js';

/** Where a channel you only look in would take a message: joining it. */
export function JoinBar({
  teamId,
  channel,
  onDone,
}: {
  teamId: string;
  channel: { id: string; name: string };
  onDone: () => void;
}) {
  return (
    <div className="join-bar">
      <ActionForm
        title={'加入 ' + channel.name}
        path={`/api/teams/${teamId}/channels/${channel.id}/subscribe`}
        build={() => ({})}
        submit={'加入 #' + channel.name}
        onDone={onDone}
      />
    </div>
  );
}
/**
 * In place of the composer in an archived channel: it is read, not written
 * to, until someone brings it back.
 */
export function ArchivedBar({
  teamId,
  channel,
  onDone,
}: {
  teamId: string;
  channel: { id: string; name: string };
  onDone: () => void;
}) {
  return (
    <div className="join-bar archived-bar">
      <p className="muted">#{channel.name} 已归档。</p>
      <ActionForm
        title={'恢复 ' + channel.name}
        path={`/api/teams/${teamId}/channels/${channel.id}/archive`}
        build={() => ({ archived: false })}
        submit="恢复频道"
        onDone={onDone}
      />
    </div>
  );
}
/**
 * In place of the composer in a topic that is a thread people opened in T3:
 * it is read here and goes on in T3.
 */
export function T3Bar({ href }: { href: string | null }) {
  return (
    <div className="join-bar t3-bar">
      {href && (
        <a
          className="button"
          href={href}
          target="_blank"
          rel="noopener noreferrer"
        >
          在 T3 中继续 ↗
        </a>
      )}
    </div>
  );
}
