import { useEffect, useRef, useState } from 'react';
import { FeishuAuthorization } from '../../src/domain/feishu-authorization.js';
import { api, useRequest } from '../shared/api.js';
import { Group, Row } from '../shared/list.js';
import { Notice } from '../shared/forms.js';
import { ago } from '../shared/format.js';
import { Unread } from './unread.js';

/** Why Feishu sent the person back here without the authorization kept. */
const turnedBack: Record<string, string> = {
  mismatch: '授权的飞书账号不是你登录 Kinmesh 用的账号，没有保存。',
  unavailable: '连不上飞书，请再试一次。',
  expired: '授权超时了，请再试一次。',
};

/**
 * Read as the page loads, before the workspace rewrites the address to its
 * own place (which drops it, so a reload starts clean); used once: why
 * Feishu sent the person back, or `authorize` from an agent's link, which
 * starts the authorization as soon as the page knows there is none.
 */
let pending = new URLSearchParams(window.location.search).get('feishu');

/**
 * Whether agents may use Feishu as you, for the work you ask of them:
 * authorized once on Feishu's own page, taken back here.
 */
export function FeishuAuthorizationGroup() {
  const [status, setStatus] = useState<FeishuAuthorization | null>(null);
  const [unread, setUnread] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [arrived] = useState(() => {
    const value = pending;
    pending = null;
    return value;
  });
  const turned = arrived === null ? undefined : turnedBack[arrived];
  const action = useRequest();
  const load = () => {
    setUnread(false);
    setAttempt((n) => n + 1);
  };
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
  // From an agent's link: on to Feishu at once, as 授权 would; already
  // authorized, the row says so. Decided once, on the first read, so taking
  // it back here never starts it again.
  const asked = useRef(arrived === 'authorize');
  useEffect(() => {
    if (!asked.current || status === null) return;
    asked.current = false;
    if (status.state === 'none') window.location.assign('/login/feishu');
  }, [status]);
  const disconnect = () =>
    void action.send('/api/me/feishu', undefined, 'DELETE').then((done) => {
      if (done !== undefined) load();
    });
  return (
    <>
      {unread && <Unread what="飞书授权" retry={load} />}
      <Group title="飞书">
        <Row label="智能体以你的身份使用">
          {status?.state === 'connected' ? (
            <>
              <span className="muted">{ago(status.since)}授权</span>
              <button
                type="button"
                className="link-button"
                disabled={action.disabled}
                onClick={disconnect}
              >
                断开
              </button>
            </>
          ) : status?.state === 'none' ? (
            // A link, not a form: the page's form-action policy keeps forms
            // on-site, and the hub sends the browser on to Feishu.
            <a className="link-button" href="/login/feishu">
              授权
            </a>
          ) : null}
        </Row>
      </Group>
      {(action.error || turned) && <Notice>{action.error || turned}</Notice>}
    </>
  );
}
