import { useState } from 'react';
import { ChannelLevel } from '../../src/domain/notify.js';
import { Avatar, Presence } from '../shared/faces.js';
import { ActionForm } from '../shared/forms.js';
import { workerConnected } from '../shared/format.js';
import { Group, ListRow, OpenRow, SelectRow } from '../shared/list.js';
import { LEVEL_LABELS } from '../shared/levels.js';
import { Sheet } from '../shared/sheet.js';
import { RegisterAgent } from '../agents/team.js';
import { useActions, useNavigation, useScreen } from './contexts.js';

/**
 * A channel's own page (its 成员 view; on a phone, opened from its name):
 * who is in it,
 * its pins, how loud it is for you and who can see it, then archiving and
 * leaving it, each asked once more in a sheet.
 */
export function ChannelPage() {
  const { setView, openAgent } = useNavigation();
  const { data, channel, channelPath, channelLevel, directWith, canAct } =
    useScreen();
  const { openDirect, refresh } = useActions();
  const { changeLevel, changeVisibility, archiveChannel, leaveChannel } =
    useActions();
  const [asking, setAsking] = useState<'' | 'archive' | 'leave'>('');
  const [registering, setRegistering] = useState(false);
  if (!channel) return null;
  const direct = directWith.has(channel.id);
  const people = data.people.filter((p) => p.id !== data.human.id);
  const invite = (kind: 'human' | 'agent', id: string, name: string) =>
    channelPath && !direct ? (
      <ActionForm
        title={'邀请 ' + name}
        path={channelPath + '/participants/invite'}
        build={() => ({ member: { kind, id } })}
        onDone={refresh}
        submit="加入"
        submitName={'把 ' + name + ' 加入 #' + channel.name}
      />
    ) : null;
  return (
    <section className="page grouped channel-page" aria-label={channel.name}>
      <div className="page-body settings-body">
        <Group title="成员">
          <ul className="list-rows">
            <ListRow
              lead={
                <Avatar
                  kind="human"
                  name={data.human.name}
                  id={data.human.id}
                  size="md"
                />
              }
              title={data.human.name}
              end={<span className="muted">你</span>}
            />
            {people.map((p) => (
              <ListRow
                key={p.id}
                lead={<Avatar kind="human" name={p.name} id={p.id} size="md" />}
                title={p.name}
                quiet={!data.joinedHumanIds.includes(p.id)}
                onOpen={() => {
                  openDirect(p.id);
                }}
                end={
                  data.joinedHumanIds.includes(p.id) ? (
                    <Presence online={p.online} />
                  ) : (
                    invite('human', p.id, p.name)
                  )
                }
              />
            ))}
            {data.agents.map((a) => (
              <ListRow
                key={a.id}
                lead={<Avatar kind="agent" name={a.name} id={a.id} size="md" />}
                title={a.name}
                quiet={!data.joinedAgentIds.includes(a.id)}
                onOpen={() => {
                  openAgent(a.id);
                }}
                end={
                  data.joinedAgentIds.includes(a.id) ? (
                    <Presence online={workerConnected(data.wake, a.id)} />
                  ) : a.lifecycle === 'active' ? (
                    invite('agent', a.id, a.name)
                  ) : null
                }
              />
            ))}
          </ul>
          {registering ? (
            <RegisterAgent
              teamId={data.team.id}
              channelPath={channelPath}
              onClose={() => {
                setRegistering(false);
              }}
              onRegistered={(id) => {
                setRegistering(false);
                refresh();
                openAgent(id);
              }}
            />
          ) : (
            <div className="you-row you-row-action" data-tone="add">
              <button
                type="button"
                disabled={!canAct}
                onClick={() => {
                  setRegistering(true);
                }}
              >
                添加智能体
              </button>
            </div>
          )}
        </Group>
        <Group>
          {data.pinned.length > 0 && (
            <OpenRow
              label="置顶"
              value={String(data.pinned.length)}
              onOpen={() => {
                setView('pins');
              }}
            />
          )}
          <SelectRow
            label="通知"
            options={ChannelLevel.options.map((id) => ({
              id,
              label: LEVEL_LABELS[id],
            }))}
            value={channelLevel}
            disabled={!canAct}
            onChoose={changeLevel}
          />
          {!direct && (
            <SelectRow
              label="谁能看到"
              options={[
                { id: 'public', label: '团队所有人' },
                { id: 'private', label: '只有成员' },
              ]}
              value={channel.visibility}
              disabled={!canAct}
              onChoose={(visibility) => {
                changeVisibility(channel.id, visibility);
              }}
            />
          )}
        </Group>
        <Group>
          {!direct && (
            <div className="you-row you-row-action">
              <button
                type="button"
                disabled={!canAct}
                onClick={() => {
                  setAsking('archive');
                }}
              >
                归档频道
              </button>
            </div>
          )}
          <div className="you-row you-row-danger">
            <button
              type="button"
              disabled={!canAct}
              onClick={() => {
                setAsking('leave');
              }}
            >
              退出频道
            </button>
          </div>
        </Group>
      </div>
      <Sheet
        open={asking === 'archive'}
        label="归档频道"
        note={'归档后 ' + channel.name + ' 不在列表里，仍能查看和搜索。'}
        actions={[
          {
            label: '归档频道',
            danger: true,
            onSelect: () => {
              archiveChannel(channel.id);
            },
          },
        ]}
        onClose={() => {
          setAsking('');
        }}
      />
      <Sheet
        open={asking === 'leave'}
        label="退出频道"
        note={'退出后不再收到 ' + channel.name + ' 的消息，可以再加入。'}
        actions={[{ label: '退出频道', danger: true, onSelect: leaveChannel }]}
        onClose={() => {
          setAsking('');
        }}
      />
    </section>
  );
}
