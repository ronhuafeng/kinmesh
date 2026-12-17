import { useEffect, useState } from 'react';
import { GitHubStatus } from '../../src/domain/github-connection.js';
import { api } from './api.js';

/**
 * The team's GitHub as the hub sees it, read once; `unread` when it could
 * not be read.
 */
export function useGitHubStatus(teamId: string) {
  const [status, setStatus] = useState<GitHubStatus | null>(null);
  const [unread, setUnread] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void api(`/api/teams/${teamId}/github`, { signal: controller.signal })
      .then((raw) => {
        setStatus(GitHubStatus.parse(raw));
      })
      .catch(() => {
        if (!controller.signal.aborted) setUnread(true);
      });
    return () => {
      controller.abort();
    };
  }, [teamId]);
  return { status, unread };
}
/** The repositories agents work in, by name, as a person reads them. */
export function repositoriesOf(
  status: Extract<GitHubStatus, { state: 'installed' }>,
) {
  return status.repositories === null
    ? '全部仓库'
    : status.repositories.map((name) => name.split('/')[1]).join('、') +
        (status.more ? ' 等' : '');
}
