import { Link, NavLink } from 'react-router-dom';
import logo from '../../assets/dnasset-logo-white.png';
import { ChevronDownIcon, MenuIcon, XIcon } from '../icons/ActionIcons';
import { NavIcon } from '../icons/NavIcon';
import type { VisibleNavGroup } from './navConfig';

export interface SidebarNavProps {
  readonly groups: readonly VisibleNavGroup[];
  readonly collapsed: boolean;
  readonly pendingApprovalsCount: number;
  readonly collapsedGroups: Readonly<Record<string, boolean>>;
  readonly onToggleSidebarCollapse: () => void;
  readonly onCloseMobileDrawer: () => void;
  readonly onToggleGroup: (heading: string) => void;
}

export function SidebarNav({
  groups,
  collapsed,
  pendingApprovalsCount,
  collapsedGroups,
  onToggleSidebarCollapse,
  onCloseMobileDrawer,
  onToggleGroup,
}: SidebarNavProps) {
  return (
    <aside className="side" aria-label="Modules">
      <div className="side-head">
        <Link className="brand" to="/" aria-label="Go to home page">
          <img className="brand-logo" src={logo} alt="DNAsset" />
          <small>People &amp; HR</small>
        </Link>
        <button
          type="button"
          className="icon-btn side-close"
          onClick={() => {
            if (window.matchMedia('(max-width: 900px)').matches) {
              onCloseMobileDrawer();
            } else {
              onToggleSidebarCollapse();
            }
          }}
          aria-label={collapsed ? 'Expand navigation menu' : 'Close navigation menu'}
          title={collapsed ? 'Expand menu' : 'Collapse menu'}
        >
          {collapsed ? <MenuIcon size={17} /> : <XIcon size={17} />}
        </button>
      </div>
      <nav aria-label="Primary navigation">
        {groups.map((grp) => {
          const isGroupCollapsed = !collapsed && Boolean(collapsedGroups[grp.heading]);
          return (
            <div key={grp.heading} className="nav-sec">
              {grp.heading && !collapsed && (
                <button
                  type="button"
                  className="nav-g nav-g-btn"
                  style={{
                    appearance: 'none',
                    WebkitAppearance: 'none',
                    background: 'transparent',
                    border: 0,
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                  aria-expanded={!isGroupCollapsed}
                  onClick={() => onToggleGroup(grp.heading)}
                >
                  <span>{grp.heading}</span>
                  <ChevronDownIcon size={12} className={`nav-g-chev ${isGroupCollapsed ? 'is-closed' : ''}`} />
                </button>
              )}
              {!isGroupCollapsed && (
                <div className="nav-sec-items">
                  {grp.items.map((item) => {
                    const pendingCount = item.path === '/approvals' ? pendingApprovalsCount : 0;
                    return (
                      <NavLink
                        key={item.path}
                        to={item.path}
                        end={item.path === '/' || item.path === '/employees'}
                        data-tooltip={collapsed ? item.displayLabel : undefined}
                        aria-label={collapsed ? item.displayLabel : undefined}
                        className={({ isActive }) => `nav-i ${isActive ? 'on' : ''}`}
                      >
                        <span className="nav-l">
                          <NavIcon path={item.path} size={17} />
                          <span className="nav-lbl">{item.displayLabel}</span>
                        </span>
                        {pendingCount > 0 && (
                          <span className="badge" aria-label={`${pendingCount} pending`}>
                            {pendingCount}
                          </span>
                        )}
                      </NavLink>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>
      <div className="side-bottom">
        <div className="side-art" aria-hidden="true">
          <svg viewBox="0 0 180 68" fill="none">
            <path d="M12 58h156" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1" />
            <circle cx="46" cy="28" r="8" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.4" />
            <path d="M31 58c0-9 6.7-15 15-15s15 6 15 15" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.4" />
            <circle cx="90" cy="24" r="9.5" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.5" />
            <path d="M72 58c0-10.5 8-17 18-17s18 6.5 18 17" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.5" />
            <circle cx="134" cy="28" r="8" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.4" />
            <path d="M119 58c0-9 6.7-15 15-15s15 6 15 15" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.4" />
          </svg>
        </div>
      </div>
    </aside>
  );
}
