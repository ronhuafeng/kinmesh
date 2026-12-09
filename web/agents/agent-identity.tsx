import { useRef, useState } from 'react';
import { type Agent, ProfileInput } from '../../src/domain/agents.js';
import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';
import { useRequest } from '../shared/api.js';
import { Notice } from '../shared/forms.js';
import { Avatar } from '../shared/faces.js';
import { composing } from '../shared/keys.js';

/** A square, small picture from any image the browser can read. */
async function avatarFrom(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas');
  context.drawImage(
    bitmap,
    (bitmap.width - side) / 2,
    (bitmap.height - side) / 2,
    side,
    side,
    0,
    0,
    256,
    256,
  );
  bitmap.close();
  for (const quality of [0.86, 0.7, 0.5]) {
    const blob = await new Promise<Blob | null>((done) => {
      canvas.toBlob(done, 'image/webp', quality);
    });
    if (blob?.type === 'image/webp' && blob.size <= 120 * 1024) return blob;
  }
  const png = await new Promise<Blob | null>((done) => {
    canvas.toBlob(done, 'image/png');
  });
  if (!png || png.size > 120 * 1024) throw new Error('Too large');
  return png;
}
/** The agent's face: click it to choose a picture. */
export function AvatarPicker({
  agent,
  data,
  onDone,
}: {
  agent: Agent;
  data: WorkspaceSnapshot;
  onDone: () => void;
}) {
  const picture = useRequest({}, '这张图片没有成功，换一张试试。');
  const file = useRef<HTMLInputElement>(null);
  const has = data.avatars.some((a) => a.agentId === agent.id);
  const path = `/api/teams/${data.team.id}/agents/${agent.id}/avatar`;
  const send = (body: Blob | undefined, method: 'PUT' | 'DELETE') =>
    picture.send(path, body, method).then((done) => {
      if (done !== undefined) onDone();
    });
  return (
    <div className="avatar-picker">
      <button
        type="button"
        className="avatar-change"
        aria-label={`更换 ${agent.name} 的头像`}
        title="更换头像"
        disabled={picture.disabled}
        onClick={() => file.current?.click()}
      >
        <Avatar kind="agent" name={agent.name} id={agent.id} size="xl" />
      </button>
      <input
        ref={file}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          const chosen = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!chosen) return;
          void avatarFrom(chosen).then(
            (blob) => send(blob, 'PUT'),
            () => {
              picture.setError('Kinmesh 无法使用这个文件作为图片。');
            },
          );
        }}
      />
      {has && (
        <button
          type="button"
          className="link-button subtle-danger"
          disabled={picture.disabled}
          onClick={() => {
            void send(undefined, 'DELETE');
          }}
        >
          移除头像
        </button>
      )}
      {picture.error && <Notice>{picture.error}</Notice>}
    </div>
  );
}
/** Saving the agent's profile with one change, and what refused it. */
export function useProfile(agent: Agent, teamId: string, onDone: () => void) {
  const action = useRequest({ 409: '已有同名的智能体。' });
  const save = (
    change: { name?: string; role?: Agent['role'] },
    refused?: () => void,
  ) => {
    void action
      .send(
        `/api/teams/${teamId}/agents/${agent.id}`,
        ProfileInput.parse({
          name: agent.name,
          role: agent.role,
          memoryLocation: agent.memoryLocation,
          preferences: agent.preferences,
          ...change,
        }),
        'PUT',
      )
      .then((done) => {
        if (done !== undefined) onDone();
        else refused?.();
      });
  };
  return { save, error: action.error, disabled: action.disabled };
}
type Profile = ReturnType<typeof useProfile>;
/**
 * The agent's name, typed where it is shown: it reads as the name until
 * touched; Enter or leaving keeps a new one, Esc puts it back.
 */
export function NameField({
  agent,
  profile,
}: {
  agent: Agent;
  profile: Profile;
}) {
  const field = useRef<HTMLInputElement>(null);
  return (
    <input
      key={agent.name}
      ref={field}
      className="agent-name"
      aria-label="名称"
      defaultValue={agent.name}
      maxLength={80}
      size={Math.max(2, agent.name.length)}
      disabled={profile.disabled}
      onKeyDown={(event) => {
        if (composing(event)) return;
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          event.currentTarget.value = agent.name;
          event.currentTarget.blur();
        }
      }}
      onBlur={(event) => {
        const name = event.currentTarget.value.trim();
        if (name === '' || name === agent.name) {
          event.currentTarget.value = agent.name;
          return;
        }
        // A refused name leaves the field showing the name the agent has.
        profile.save({ name }, () => {
          if (field.current) field.current.value = agent.name;
        });
      }}
    />
  );
}
/** The agent's role, chosen in place at the end of its state line. */
export function RoleSelect({
  agent,
  profile,
}: {
  agent: Agent;
  profile: Profile;
}) {
  return (
    <select
      className="agent-role"
      aria-label="角色"
      value={agent.role}
      disabled={profile.disabled}
      onChange={(event) => {
        const role = ProfileInput.shape.role.safeParse(
          event.currentTarget.value,
        );
        if (role.success) profile.save({ role: role.data });
      }}
    >
      <option value="developer">开发</option>
      <option value="reviewer">审核</option>
      <option value="assistant">助手</option>
    </select>
  );
}
/**
 * Disabling the agent, the page's one destructive action: a second press
 * says what it does. Re-enabling brings it back with its setup.
 */
export function Lifecycle({
  agent,
  teamId,
  onDone,
}: {
  agent: Agent;
  teamId: string;
  onDone: () => void;
}) {
  const action = useRequest();
  const [asking, setAsking] = useState(false);
  const active = agent.lifecycle === 'active';
  return (
    <>
      <button
        type="button"
        className={active ? 'link-button subtle-danger' : 'link-button'}
        disabled={action.disabled}
        onBlur={() => {
          setAsking(false);
        }}
        onClick={() => {
          if (active && !asking) {
            setAsking(true);
            return;
          }
          setAsking(false);
          void action
            .send(`/api/teams/${teamId}/agents/${agent.id}/lifecycle`, {
              lifecycle: active ? 'disabled' : 'active',
            })
            .then((done) => {
              if (done !== undefined) onDone();
            });
        }}
      >
        {active
          ? asking
            ? `确认停用：${agent.name} 不再接新的请求`
            : '停用智能体'
          : '重新启用智能体'}
      </button>
      {action.error && <Notice>{action.error}</Notice>}
    </>
  );
}
