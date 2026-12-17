import { useEffect, useState } from 'react';
import { FeishuAuthorization } from '../../src/domain/feishu-authorization.js';
import { api } from './api.js';

/**
 * Whether agents may use Feishu as you, read again by `load`; `unread`
 * when the last read failed.
 */
export function useFeishuAuthorization() {
  const [status, setStatus] = useState<FeishuAuthorization | null>(null);
  const [unread, setUnread] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void api('/api/me/feishu', { signal: controller.signal })
      .then((raw) => {
        setStatus(FeishuAuthorization.parse(raw));
      })
      .catch(() => {
        if (!controller.signal.aborted) setUnread(true);
      });
    return () => {
      controller.abort();
    };
  }, [attempt]);
  const load = () => {
    setUnread(false);
    setAttempt((n) => n + 1);
  };
  return { status, unread, load };
}
