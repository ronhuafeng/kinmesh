import { AgentPage } from '../agents/agent-page.js';
import { ArchivedBar } from './channel-bars.js';
import { Board } from '../tasks/board.js';
import { Chat } from '../chat/chat.js';
import { Files } from '../shared/files.js';
import { JoinBar } from './channel-bars.js';
import { T3Bar } from '../shared/t3-bar.js';
import { threadLink } from '../../src/workspace/links.js';
import { MutationPermission } from '../shared/api.js';
import { Pins } from '../chat/pins.js';
import * as Tabs from '@radix-ui/react-tabs';
import { Team } from '../agents/team.js';
import { draftFromMessage } from '../shared/task-draft.js';
import { useNavigation, useScreen, useActions } from './contexts.js';
import { hrefsOf } from './place-hrefs.js';

/** The views of the place on screen, and an agent's page. */
export function Views() {
  const navigation = useNavigation();
  const hrefs = hrefsOf(navigation);
  const {
    selection,
    setSelection,
    target,
    boardFilter,
    setBoardFilter,
    backTo,
    setView,
    back,
    setCursors,
    focus,
    setFocus,
    setDraft,
    next,
    selectChannel,
    openAgent,
    openTask,
    startNewTask,
  } = navigation;
  const {
    data,
    channel,
    channelPath,
    switchingSlowly,
    canAct,
    looking,
    pageAgent,
    loadedPlace,
  } = useScreen();
  const { openMessageIn, openTaskIn, openDirect, incoming, refresh } =
    useActions();
  // The topic the messages on screen were read for ('' for all).
  const shownTopic =
    new URLSearchParams(loadedPlace ?? '').get('topicId') ?? '';
  // A topic that is a thread opened in T3 is read here, written to there.
  const thread =
    [...data.namedTopics, ...data.topics.items].find((t) => t.id === shownTopic)
      ?.thread ?? null;
  return (
    <>
      {switchingSlowly && (
        <div className="view-skeleton" aria-hidden="true">
          <span className="skeleton-card" />
          <span className="skeleton-card" />
          <span className="skeleton-card" />
        </div>
      )}
      {/* A public channel you only look in: read, but nothing to do there until you join. */}
      <MutationPermission value={canAct && !looking}>
        <Tabs.Content value="chat" key={channel?.id ?? 'no-channel'}>
          {channel && channelPath ? (
            <Chat
              data={data}
              channelPath={channelPath}
              topic={selection.topic}
              shownTopic={shownTopic}
              onTopic={(topic) => {
                setSelection((old) => ({ ...old, topic }));
                setCursors({});
              }}
              // Asked for here, and here on screen: never sought among
              // another place's messages.
              target={
                target?.channel === selection.channel &&
                target.channel === channel.id &&
                target.topic === selection.topic &&
                target.topic === shownTopic
                  ? target
                  : null
              }
              onOpenMessage={(id) => {
                openMessageIn(channel.id, id);
              }}
              onDone={refresh}
              next={next}
              onEarlier={(cursor) => {
                next('messagesCursor', cursor);
              }}
              onMakeTask={(message) => {
                setDraft(draftFromMessage(message, data));
                setFocus(null);
                setView('board');
              }}
              openAgent={openAgent}
              onLeave={() => {
                selectChannel('');
              }}
              onTeam={() => {
                setView('team');
              }}
              incoming={incoming}
              join={
                data.channelArchived ? (
                  <MutationPermission value={canAct}>
                    <ArchivedBar
                      teamId={data.team.id}
                      channel={channel}
                      onDone={refresh}
                    />
                  </MutationPermission>
                ) : looking ? (
                  <MutationPermission value={canAct}>
                    <JoinBar
                      teamId={data.team.id}
                      channel={channel}
                      onDone={refresh}
                    />
                  </MutationPermission>
                ) : thread ? (
                  <T3Bar
                    href={
                      data.nativeT3Origin &&
                      threadLink(data.nativeT3Origin, {
                        backend: 't3',
                        ...thread,
                      })
                    }
                  />
                ) : null
              }
            />
          ) : (
            <div className="empty">
              <h3>没有打开的频道</h3>
              <p>选一个已加入的频道来查看和发消息。</p>
            </div>
          )}
        </Tabs.Content>
        <Tabs.Content value="board">
          {channelPath ? (
            <Board
              data={data}
              openTask={openTask}
              taskHref={hrefs.task}
              onNewTask={startNewTask}
              openId={focus?.kind === 'task' ? focus.id : null}
              filter={boardFilter}
              onFilter={setBoardFilter}
            />
          ) : (
            <div className="empty">
              <p>先建一个频道，再创建任务。</p>
            </div>
          )}
        </Tabs.Content>
        <Tabs.Content value="files">
          {channel && (
            <section className="channel-files" aria-label="文件">
              <Files
                data={data}
                channelId={channel.id}
                openMessage={openMessageIn}
              />
            </section>
          )}
        </Tabs.Content>
        <Tabs.Content value="pins">
          {channel && channelPath && (
            <section className="channel-files" aria-label="置顶">
              <Pins
                data={data}
                channelPath={channelPath}
                openMessage={openMessageIn}
                onDone={refresh}
              />
            </section>
          )}
        </Tabs.Content>
        <Tabs.Content value="team">
          <Team
            data={data}
            channelPath={channelPath}
            channelName={channel?.name ?? ''}
            onDone={refresh}
            openAgent={openAgent}
            openPerson={openDirect}
          />
        </Tabs.Content>
      </MutationPermission>
      <Tabs.Content value="agent">
        {pageAgent ? (
          <AgentPage
            key={pageAgent.id}
            agent={pageAgent}
            data={data}
            channelPath={channelPath}
            onBack={() => {
              back(() => {
                setView(backTo);
              });
            }}
            onOwnWorker={() => {
              setFocus({ kind: 'worker', id: pageAgent.id });
            }}
            links={{
              channel: hrefs.channel,
              message: hrefs.message,
              task: hrefs.taskIn,
              openChannel: (id) => {
                if (id !== channel?.id) selectChannel(id);
                setView('chat');
              },
              // A reply is in the conversation, however far back.
              openMessage: openMessageIn,
              openTask: openTaskIn,
            }}
            onDone={refresh}
          />
        ) : (
          <div className="empty">
            <p>这个智能体不在你的团队里。</p>
          </div>
        )}
      </Tabs.Content>
    </>
  );
}
