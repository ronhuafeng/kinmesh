import { AccountMenu } from './menus.js';
import { InboxIcon, ProjectsIcon, SidebarIcon } from '../shared/icons.js';
import { PlaceLink } from '../shared/place-link.js';
import { SettingsNav } from '../settings/settings-nav.js';
import { SidebarSearch } from '../search/palette.js';
import { readRecent } from './use-recent.js';
import { TeamMenu } from './menus.js';
import { ChannelList } from './channel-list.js';
import { PeopleList } from './people-list.js';
import { useNavigation, useScreen, useActions } from './contexts.js';
import { hrefsOf } from './place-hrefs.js';
import { Connection } from './connection.js';
import { readProjectsAhead } from '../projects/t3-read.js';
import { useEffect } from 'react';

/**
 * The sidebar: the team and search, what waits on you, the channels and
 * the people in the open one, and you at its foot; in settings, their map.
 */
export function Sidebar() {
  const navigation = useNavigation();
  const {
    focus,
    setFocus,
    setDraft,
    closeFocus,
    openSettings,
    leavePage,
    goHome,
  } = navigation;
  const {
    data,
    phone,
    sidebar: { sidebarRef, onSearch, pad, rowToggle, toggle },
    inSettings,
    settingsSection,
    waiting,
    stale,
    refreshing,
  } = useScreen();
  const { signOut, notify, commands, remote } = useActions();
  // 项目 opens with its projects: they are read as the workspace opens.
  const teamId = data.team.id;
  const usesT3 = data.nativeT3Origin !== null;
  useEffect(() => {
    if (usesT3) readProjectsAhead(teamId);
  }, [teamId, usesT3]);
  const teamName = (
    <TeamMenu data={data} onSettings={openSettings}>
      <span
        className="team-name"
        title={data.team.name}
        data-long={data.team.name.length > 12 || undefined}
      >
        {data.team.name}
      </span>
    </TeamMenu>
  );
  // What waits on you across the team, above the channels it comes from (an
  // empty inbox needs no number), then what people do in the team's T3
  // outside any channel.
  const places = (
    <nav className="sidebar-inbox" aria-label="收件箱和项目">
      <button
        type="button"
        aria-current={focus?.kind === 'inbox' ? 'page' : undefined}
        onClick={() => {
          setDraft(null);
          setFocus({ kind: 'inbox' });
        }}
      >
        <InboxIcon size={20} />
        <span>收件箱</span>
        {waiting > 0 && <span className="count">{waiting}</span>}
      </button>
      {data.nativeT3Origin && (
        <PlaceLink
          href={hrefsOf(navigation).projects()}
          aria-current={focus?.kind === 'projects' ? 'page' : undefined}
          onOpen={() => {
            setDraft(null);
            setFocus({ kind: 'projects', project: '', thread: '' });
          }}
        >
          <ProjectsIcon size={20} />
          <span>项目</span>
        </PlaceLink>
      )}
    </nav>
  );
  return (
    <aside className="sidebar" id="sidebar" ref={sidebarRef} aria-label="侧栏">
      {inSettings && !phone ? (
        <SettingsNav
          current={settingsSection}
          hrefOf={hrefsOf(navigation).settings}
          onSelect={openSettings}
          onBack={closeFocus}
        />
      ) : (
        <>
          {/* The organization, as Feishu names it, set as a wordmark,
              with search at the end of its row. A long name wraps to two
              lines, smaller. A phone's Home is this sidebar as it is. */}
          <SidebarSearch
            commands={commands}
            remote={remote}
            recent={readRecent()}
            onOpen={
              // A phone searches from Home, where this row is on screen.
              phone
                ? () => {
                    leavePage();
                    goHome();
                  }
                : onSearch
            }
            end={
              pad && (
                <button
                  type="button"
                  ref={rowToggle}
                  className="quiet icon-button sidebar-toggle"
                  aria-label="收起侧栏"
                  title="收起侧栏"
                  aria-expanded="true"
                  aria-controls="sidebar"
                  aria-keyshortcuts="Meta+Backslash Control+Backslash"
                  onClick={toggle}
                >
                  <SidebarIcon size={20} />
                </button>
              )
            }
          >
            {teamName}
          </SidebarSearch>
          {/* A phone's Home has no bar of its own: what is under way
              with the hub hangs under the team's row, as it does under a
              channel's bar, so nothing under it moves. */}
          <div role="status" className="home-connection">
            {phone && <Connection stale={stale} refreshing={refreshing} />}
          </div>
          {places}
          <ChannelList />
          <PeopleList />
        </>
      )}
      {/* You, at the foot: your mark opens what is about you. */}
      <div className="sidebar-foot">
        <AccountMenu
          data={data}
          onSettings={openSettings}
          onSignOut={signOut}
          onFailed={notify}
        />
      </div>
    </aside>
  );
}
