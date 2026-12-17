import { z } from 'zod';
import { SettingsIcons } from '../shared/icons.js';

/**
 * The settings map: its sections in two groups, yours and the team's. It
 * lists only what works.
 */
type Icon = (typeof SettingsIcons)[keyof typeof SettingsIcons];
interface Section {
  id: string;
  group: 'personal' | 'team';
  label: string;
  icon: Icon;
}
export const SECTIONS: readonly Section[] = [
  {
    id: 'notifications',
    group: 'personal',
    label: '通知',
    icon: SettingsIcons.bell,
  },
  {
    id: 'appearance',
    group: 'personal',
    label: '外观',
    icon: SettingsIcons.appearance,
  },
  {
    id: 'profile',
    group: 'personal',
    label: '个人资料',
    icon: SettingsIcons.person,
  },
  {
    id: 'account',
    group: 'personal',
    label: '登录与授权',
    icon: SettingsIcons.devices,
  },
  {
    id: 'shortcuts',
    group: 'personal',
    label: '快捷键',
    icon: SettingsIcons.keyboard,
  },
  { id: 'members', group: 'team', label: '成员', icon: SettingsIcons.users },
  { id: 'channels', group: 'team', label: '频道', icon: SettingsIcons.hash },
  { id: 'agents', group: 'team', label: '智能体', icon: SettingsIcons.bot },
  { id: 'connections', group: 'team', label: '连接', icon: SettingsIcons.plug },
  {
    id: 'files',
    group: 'team',
    label: '文件与存储',
    icon: SettingsIcons.folder,
  },
];
export const GROUPS = [
  { id: 'personal', label: '个人' },
  { id: 'team', label: '团队' },
] as const;
/** Where each entry opens: your menu on 通知, the team's on 成员. */
export const FIRST = { personal: 'notifications', team: 'members' } as const;
export const sectionOf = (id: string) => SECTIONS.find((s) => s.id === id);
/** A group's sections as the map lists them. */
export const inOrder = (group: Section['group']) =>
  SECTIONS.filter((s) => s.group === group);
export const Profile = z.object({
  username: z.string(),
  name: z.string().nullable(),
  email: z.string().nullable(),
  team: z.string(),
});
export const Sessions = z.array(
  z.object({
    id: z.string(),
    current: z.boolean(),
    /** As "Chrome · Mac"; null for one that signed in before it was kept. */
    device: z.string().nullable(),
    createdAt: z.string(),
    lastSeenAt: z.string(),
  }),
);
export const Browsers = z.array(
  z.object({ id: z.string(), service: z.string(), createdAt: z.string() }),
);
/** The browser behind a push service, by the service's host. */
export const browserName = (host: string) =>
  host.endsWith('push.apple.com')
    ? 'Safari'
    : host.includes('mozilla')
      ? 'Firefox'
      : host.includes('notify.windows.com')
        ? 'Edge'
        : 'Chrome';
/** The keys, with the modifier this computer uses: ⌘ on a Mac, else Ctrl. */
export const SHORTCUTS = (mod: string) =>
  [
    ['搜索', mod + ' K'],
    ['发送消息', mod + ' ↵'],
    ['设置', mod + ' ,'],
    ['收起或展开侧栏', mod + ' \\'],
    ['返回', 'Esc'],
  ] as const;
export const Paired = z.object({
  token: z.string(),
  expiresAt: z.string(),
  url: z.string(),
});
