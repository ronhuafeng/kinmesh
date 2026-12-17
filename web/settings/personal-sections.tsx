import { Group, Row, Pill, ChoiceRow } from '../shared/list.js';
import {
  Profile,
  Sessions,
  Browsers,
  browserName,
  SHORTCUTS,
} from './sections.js';
import { Notice } from '../shared/forms.js';
import { useEffect, useState, useContext } from 'react';
import type { z } from 'zod';
import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';
import { api, useRequest, MutationPermission } from '../shared/api.js';
import { Avatar } from '../shared/faces.js';
import { ago } from '../shared/format.js';
import { applyTheme, useTheme } from '../shared/theme.js';
import { Unread } from './unread.js';
import { FeishuAuthorizationGroup } from './feishu-authorization.js';

export function ProfileSection({ data }: { data: WorkspaceSnapshot }) {
  const [profile, setProfile] = useState<z.infer<typeof Profile> | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const load = () => {
    setFailed(false);
    setAttempt((n) => n + 1);
  };
  useEffect(() => {
    void api('/api/me/profile').then(
      (raw) => {
        setProfile(Profile.parse(raw));
      },
      () => {
        setFailed(true);
      },
    );
  }, [attempt]);
  return (
    <>
      <div className="settings-identity">
        <Avatar
          kind="human"
          name={data.human.name}
          id={data.human.id}
          size="xl"
        />
        <strong>{data.human.name}</strong>
        <Pill on>来自飞书</Pill>
      </div>
      <Group title="账号">
        <Row label="用户名">{profile?.username ?? data.human.username}</Row>
        <Row label="邮箱">{profile?.email ?? '—'}</Row>
        <Row label="团队">{profile?.team ?? data.team.name}</Row>
      </Group>
      {failed && <Unread what="账号信息" retry={load} />}
    </>
  );
}
/**
 * Where you are signed in and what you let agents do as you. Each browser
 * is named by what it is, so one you don't recognise can be signed out;
 * this one too, which on a phone is the only way out.
 */
export function AccountSection({
  onSignOut,
  onSignOutEverywhere,
}: {
  onSignOut: () => void;
  /** Ends every session of yours, on every device, this one included. */
  onSignOutEverywhere: () => void;
}) {
  const action = useRequest();
  // Out of reach, signing out waits like every other action.
  const permitted = useContext(MutationPermission);
  const [sessions, setSessions] = useState<z.infer<typeof Sessions>>([]);
  const [browsers, setBrowsers] = useState<z.infer<typeof Browsers>>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const load = () => {
    setFailed(false);
    setAttempt((n) => n + 1);
  };
  useEffect(() => {
    const failing = () => {
      setFailed(true);
    };
    void api('/api/me/sessions').then((raw) => {
      setSessions(Sessions.parse(raw));
    }, failing);
    void api('/api/push/browsers').then((raw) => {
      setBrowsers(Browsers.parse(raw));
    }, failing);
  }, [attempt]);
  const end = (path: string, id: string) =>
    void action.send(path, { id }).then((done) => {
      if (done !== undefined) load();
    });
  return (
    <>
      {failed && <Unread what="登录的设备" retry={load} />}
      <Group title="登录的设备" objects>
        {sessions.map((s) => (
          <Row
            key={s.id}
            label={
              <>
                {s.device ?? (s.current ? '此浏览器' : '其他浏览器')}
                {s.current && <Pill on>正在使用</Pill>}
              </>
            }
          >
            <span className="muted">
              {s.current
                ? `${ago(s.createdAt)}登录`
                : `${ago(s.lastSeenAt)}用过`}
            </span>
            <button
              type="button"
              className="secondary"
              disabled={s.current ? !permitted : action.disabled}
              onClick={
                s.current
                  ? onSignOut
                  : () => {
                      end('/api/me/session/end', s.id);
                    }
              }
            >
              退出
            </button>
          </Row>
        ))}
        {sessions.length > 1 && (
          <div className="you-row">
            <button
              type="button"
              className="link-button"
              disabled={!permitted}
              onClick={onSignOutEverywhere}
            >
              退出所有设备
            </button>
          </div>
        )}
      </Group>
      {browsers.length > 0 && (
        <Group title="接收通知的浏览器" objects>
          {browsers.map((b) => (
            <Row key={b.id} label={`${browserName(b.service)} 接收通知`}>
              <button
                type="button"
                className="secondary"
                disabled={action.disabled}
                onClick={() => {
                  end('/api/push/forget', b.id);
                }}
              >
                移除
              </button>
            </Row>
          ))}
        </Group>
      )}
      {action.error && <Notice>{action.error}</Notice>}
      <FeishuAuthorizationGroup />
    </>
  );
}
export function Appearance() {
  const theme = useTheme();
  return (
    <Group>
      <ChoiceRow
        label="配色"
        options={[
          { id: 'system', label: '跟随系统' },
          { id: 'light', label: '浅色' },
          { id: 'dark', label: '深色' },
        ]}
        value={theme}
        disabled={false}
        onChoose={(next) => {
          applyTheme(next);
        }}
      />
    </Group>
  );
}
export function Shortcuts() {
  const mod = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl';
  return (
    <Group>
      {SHORTCUTS(mod).map(([label, keys]) => (
        <Row key={label} label={label}>
          <kbd>{keys}</kbd>
        </Row>
      ))}
    </Group>
  );
}
