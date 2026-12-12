import { PlaceLink } from '../shared/place-link.js';
import { BackIcon } from '../shared/icons.js';
import { GROUPS, inOrder } from './sections.js';
import { Avatar } from '../shared/faces.js';
import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';

/**
 * In settings the sidebar is the map: back to where you were, then the
 * sections by group, the current one lit as a channel is.
 */
export function SettingsNav({
  current,
  hrefOf,
  onSelect,
  onBack,
}: {
  current: string;
  /** A section's address. */
  hrefOf: (id: string) => string;
  onSelect: (id: string) => void;
  onBack: () => void;
}) {
  return (
    <nav className="settings-nav" aria-label="设置">
      <div className="settings-nav-head">
        <button
          type="button"
          className="quiet icon-button"
          aria-label="返回"
          title="返回"
          onClick={onBack}
        >
          <BackIcon size={20} />
        </button>
        <h2>设置</h2>
      </div>
      {GROUPS.map((group) => (
        <section key={group.id} aria-label={group.label}>
          <div className="nav-heading">
            <h2>{group.label}</h2>
          </div>
          {inOrder(group.id).map((s) => (
            <PlaceLink
              key={s.id}
              className="button settings-nav-item"
              href={hrefOf(s.id)}
              aria-current={current === s.id ? 'page' : undefined}
              onOpen={() => {
                onSelect(s.id);
              }}
            >
              <s.icon size={20} />
              <span>{s.label}</span>
            </PlaceLink>
          ))}
        </section>
      ))}
    </nav>
  );
}
/**
 * A phone's map: who you are and your team at its head, which opens your
 * profile, then the two groups as iOS grouped lists, with how many there
 * are where it helps. What is for a keyboard is not on a phone.
 */
export function SettingsList({
  data,
  hrefOf,
  onSelect,
}: {
  data: WorkspaceSnapshot;
  hrefOf: (id: string) => string;
  onSelect: (id: string) => void;
}) {
  const counts: Record<string, number> = {
    members: data.people.length,
    channels: data.channels.items.length,
    agents: data.agents.length,
  };
  return (
    <div className="settings-list">
      <PlaceLink
        className="settings-me"
        href={hrefOf('profile')}
        onOpen={() => {
          onSelect('profile');
        }}
      >
        <Avatar
          kind="human"
          name={data.human.name}
          id={data.human.id}
          size="xl"
        />
        <strong>{data.human.name}</strong>
        <span>{data.team.name}</span>
      </PlaceLink>
      {GROUPS.map((group) => (
        <section key={group.id} aria-label={group.label}>
          <h2>{group.label}</h2>
          <ul>
            {inOrder(group.id)
              // The head is your profile; shortcuts are for a keyboard.
              .filter((s) => s.id !== 'shortcuts' && s.id !== 'profile')
              .map((s) => (
                <li key={s.id}>
                  <PlaceLink
                    className="button"
                    href={hrefOf(s.id)}
                    onOpen={() => {
                      onSelect(s.id);
                    }}
                  >
                    <s.icon size={20} />
                    <span>{s.label}</span>
                    {counts[s.id] !== undefined && (
                      <span className="settings-count">
                        {String(counts[s.id])}
                      </span>
                    )}
                  </PlaceLink>
                </li>
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
