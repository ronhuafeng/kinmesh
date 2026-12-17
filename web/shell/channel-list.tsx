import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';
import { ChannelIcon } from '../shared/faces.js';
import { ActionForm, AddButton, InlineField } from '../shared/forms.js';
import { ChannelMenu } from './menus.js';
import { OpenTopics } from './open-topics.js';
import { Fragment, useState } from 'react';
import { SettingsIcons } from '../shared/icons.js';
import { levelOf } from '../shared/levels.js';
import { useNavigation, useScreen, useActions } from './contexts.js';
import { PlaceLink } from '../shared/place-link.js';
import { hrefsOf } from './place-hrefs.js';
import { startRenaming, useRenaming } from './renaming.js';

/**
 * Channels you are not in but may join, muted under the rest: public ones
 * open to look in, and every one is one click from joining.
 */
export function JoinableChannels({
  teamId,
  channels,
  current,
  hrefOf,
  onOpen,
  onDone,
}: {
  teamId: string;
  channels: WorkspaceSnapshot['publicChannels'];
  /** The one open to look in. */
  current: string | null;
  hrefOf: (id: string) => string;
  onOpen: (id: string) => void;
  onDone: (id: string) => void;
}) {
  if (channels.length === 0) return null;
  return (
    <ul className="left-channels" aria-label="可加入的频道">
      {channels.map((c) => (
        <li key={c.id}>
          {c.visibility === 'public' ? (
            <PlaceLink
              className="button"
              href={hrefOf(c.id)}
              aria-current={current === c.id ? 'page' : undefined}
              onOpen={() => {
                onOpen(c.id);
              }}
            >
              <span aria-hidden="true">#</span> {c.name}
            </PlaceLink>
          ) : (
            <span>
              <span aria-hidden="true">#</span> {c.name}
            </span>
          )}
          <ActionForm
            title={'加入 ' + c.name}
            path={`/api/teams/${teamId}/channels/${c.id}/subscribe`}
            build={() => ({})}
            submit="加入"
            onDone={() => {
              onDone(c.id);
            }}
          />
        </li>
      ))}
    </ul>
  );
}
/**
 * The channels you are in, a new one written in place, the ones you may
 * join, and more when there are more.
 */
export function ChannelList() {
  const navigation = useNavigation();
  const hrefs = hrefsOf(navigation);
  const { next, selectChannel } = navigation;
  const {
    data,
    phone,
    channel,
    channelPath,
    directWith,
    tabValue,
    screen,
    looking,
    waitingIn,
  } = useScreen();
  const {
    leaveChannelById,
    changeVisibility,
    archiveChannel,
    notify,
    refresh,
  } = useActions();
  const [addingChannel, setAddingChannel] = useState(false);
  // The channel being named again, in place in its row.
  const renaming = useRenaming();
  const unread = (id: string) =>
    data.latest.find((l) => l.channelId === id)?.unread === true;
  return (
    <>
      <nav aria-label="频道">
        <div className="nav-heading">
          <h2>频道</h2>
          <AddButton
            label="新建频道"
            onClick={() => {
              setAddingChannel(true);
            }}
          />
        </div>
        {/* Beside the people, your own conversation with one is their
                    row there, said once. */}
        {data.channels.items
          .filter((c) => !directWith.has(c.id))
          .map((c) => (
            <Fragment key={c.id}>
              {renaming === c.id && channelPath !== null ? (
                <InlineField
                  name="name"
                  label="频道名称"
                  placeholder="频道名称"
                  maxLength={80}
                  path={`/api/teams/${data.team.id}/channels/${c.id}/rename`}
                  initial={c.name}
                  taken="这个名称已被占用"
                  onClose={() => {
                    startRenaming(null);
                  }}
                  onCreated={() => {
                    refresh();
                  }}
                />
              ) : (
                <ChannelMenu
                  data={data}
                  channelId={c.id}
                  channelName={c.name}
                  onLeave={leaveChannelById}
                  onFailed={notify}
                  onRename={startRenaming}
                  onVisibility={changeVisibility}
                  onArchive={archiveChannel}
                >
                  <PlaceLink
                    className="button"
                    href={hrefs.channel(c.id)}
                    data-muted={
                      levelOf(data, c.id) === 'mute' ? 'true' : undefined
                    }
                    data-unread={unread(c.id) ? 'true' : undefined}
                    aria-current={
                      // Only one place is current: a channel while you are
                      // in its chat or board.
                      channel?.id === c.id &&
                      (tabValue === 'chat' || tabValue === 'board') &&
                      !(phone && screen === 'home')
                        ? 'page'
                        : undefined
                    }
                    onOpen={() => {
                      selectChannel(c.id);
                    }}
                  >
                    <ChannelIcon id={c.id} name={c.name} />
                    <span className="channel-name" title={c.name}>
                      {c.name}
                    </span>
                    {/* What the weight and the grey say, heard. */}
                    {unread(c.id) && (
                      <span className="visually-hidden">未读</span>
                    )}
                    {levelOf(data, c.id) === 'mute' && (
                      <span className="visually-hidden">已静音</span>
                    )}
                    {/* You follow it: every message notifies you. */}
                    {levelOf(data, c.id) === 'follow' && (
                      <span className="channel-follow" title="每条消息都通知你">
                        <SettingsIcons.bell size={16} />
                        <span className="visually-hidden">
                          每条消息都通知你
                        </span>
                      </span>
                    )}
                    {/* Something in this channel waits on you; once
                            nothing does, the dot fades out. */}
                    <span
                      className="waiting-dot"
                      data-on={waitingIn.has(c.id) ? 'true' : undefined}
                      {...(waitingIn.has(c.id)
                        ? { title: '等你处理' }
                        : { 'aria-hidden': true })}
                    >
                      {waitingIn.has(c.id) && (
                        <span className="visually-hidden">等你处理</span>
                      )}
                    </span>
                  </PlaceLink>
                </ChannelMenu>
              )}
              {channel?.id === c.id && <OpenTopics />}
            </Fragment>
          ))}
        {addingChannel && (
          <InlineField
            name="name"
            label="频道名称"
            placeholder="频道名称"
            maxLength={80}
            path={`/api/teams/${data.team.id}/channels`}
            className="channel-new"
            taken="这个名称已被占用"
            onClose={() => {
              setAddingChannel(false);
            }}
            // The channel just made is where you meant to go.
            onCreated={selectChannel}
            // Open to the team unless someone makes it private.
            extra={{ visibility: 'public' }}
          />
        )}
        {/* Channels you left, only when there are any: one click back. */}
        <JoinableChannels
          teamId={data.team.id}
          channels={[...data.publicChannels, ...data.leftChannels]}
          current={looking && channel ? channel.id : null}
          hrefOf={hrefs.channel}
          onOpen={selectChannel}
          onDone={selectChannel}
        />
      </nav>
      {data.channels.nextCursor && (
        <button
          className="quiet"
          onClick={() => {
            next('channelsCursor', data.channels.nextCursor);
          }}
        >
          更多频道
        </button>
      )}
    </>
  );
}
