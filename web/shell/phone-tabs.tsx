import { InboxIcon, SearchIcon } from '../shared/icons.js';
import { Mark } from './menus.js';
import { useNavigation, useScreen } from './contexts.js';

/**
 * What floats at the foot of a phone's Home: what waits on you at one end,
 * search and what is about you at the other. Everywhere else the screen
 * belongs to the place, whose bar leads back here.
 */
export function PhoneTabs() {
  const { setFocus, setDraft, openSettings } = useNavigation();
  const { data, phone, screen, waiting } = useScreen();
  if (!phone || screen !== 'home') return null;
  return (
    <nav className="phone-dock" aria-label="位置">
      <button
        type="button"
        className="phone-dock-inbox"
        aria-label={waiting > 0 ? '收件箱 ' + String(waiting) : '收件箱'}
        data-waiting={waiting > 0 ? 'true' : undefined}
        onClick={() => {
          setDraft(null);
          setFocus({ kind: 'inbox' });
        }}
      >
        <InboxIcon size={24} />
        <span>收件箱</span>
        {waiting > 0 && <span className="phone-dock-count">{waiting}</span>}
      </button>
      <div className="phone-dock-tools">
        <button
          type="button"
          aria-label="搜索"
          title="搜索"
          onClick={() => {
            setDraft(null);
            setFocus({ kind: 'search' });
          }}
        >
          <SearchIcon size={24} />
        </button>
        <button
          type="button"
          aria-label="我"
          title="我"
          onClick={() => {
            openSettings('');
          }}
        >
          <Mark id={data.human.id} name={data.human.name} />
        </button>
      </div>
    </nav>
  );
}
