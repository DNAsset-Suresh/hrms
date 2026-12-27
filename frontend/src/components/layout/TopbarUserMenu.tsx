import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useI18n } from '../../hooks/i18n';
import { ROLE_LABEL } from '../../services/format';
import type { Me } from '../../types';
import { NotificationBell } from '../NotificationBell';
import {
  ChevronDownIcon,
  HelpCircleIcon,
  LogOutIcon,
  MenuIcon,
  MoonIcon,
  SettingsIcon,
  SunIcon,
  UserCircleIcon,
} from '../icons/ActionIcons';
import { NavIcon } from '../icons/NavIcon';
import { type Theme, type VisibleNavGroup, type VisibleNavItem } from './navConfig';

export interface TopbarUserMenuProps {
  readonly me: Me;
  readonly displayName: string;
  readonly greetingNameText: string;
  readonly greetingTimeText: string;
  readonly avatarInitials: string;
  readonly visibleGroups: readonly VisibleNavGroup[];
  readonly menuExpanded: boolean;
  readonly theme: Theme;
  readonly onToggleNav: () => void;
  readonly onChangeTheme: (theme: Theme) => void;
  readonly onLogout: () => Promise<void>;
}

interface SearchMatch extends VisibleNavItem {
  readonly group: string;
}

export function TopbarUserMenu({
  me,
  displayName,
  greetingNameText,
  greetingTimeText,
  avatarInitials,
  visibleGroups,
  menuExpanded,
  theme,
  onToggleNav,
  onChangeTheme,
  onLogout,
}: TopbarUserMenuProps) {
  const { lang, setLang } = useI18n();
  const navigate = useNavigate();
  const [navQuery, setNavQuery] = useState('');
  const [navSearchOpen, setNavSearchOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const navSearchRef = useRef<HTMLDivElement>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);

  const trimmedQuery = navQuery.trim().toLowerCase();
  const navMatches: SearchMatch[] = trimmedQuery
    ? visibleGroups
        .flatMap((grp) => grp.items.map((item) => ({ ...item, group: grp.heading })))
        .filter((item) => item.displayLabel.toLowerCase().includes(trimmedQuery))
    : [];

  useEffect(() => {
    if (!navSearchOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (navSearchRef.current && !navSearchRef.current.contains(e.target as Node)) setNavSearchOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNavSearchOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [navSearchOpen]);

  useEffect(() => {
    if (!userMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) setUserMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setUserMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [userMenuOpen]);

  const role = me.user.role;
  const selectNavMatch = (path: string) => {
    navigate(path);
    setNavQuery('');
    setNavSearchOpen(false);
  };

  return (
    <header className="top">
      <button
        type="button"
        className="icon-btn menu"
        onClick={onToggleNav}
        aria-label="Open navigation menu"
        aria-expanded={menuExpanded}
      >
        <MenuIcon size={19} />
      </button>
      <div className="top-greet">
        <b>
          Hello, {greetingNameText} <span className="welcome-wave" aria-hidden="true">👋</span>
        </b>
        <small>{greetingTimeText}</small>
      </div>
      <span className="spacer" />
      <div className="top-search-wrap" ref={navSearchRef}>
        <svg className="top-search-ic" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </svg>
        <input
          type="search"
          className="top-search"
          placeholder="Search modules…"
          aria-label="Jump to module"
          value={navQuery}
          onFocus={() => setNavSearchOpen(true)}
          onChange={(e) => {
            setNavQuery(e.target.value);
            setNavSearchOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && navMatches.length > 0 && navMatches[0]) {
              selectNavMatch(navMatches[0].path);
            }
          }}
        />
        {navSearchOpen && navQuery.trim() && (
          navMatches.length === 0 ? (
            <div className="top-search-pop" role="status">
              <div className="sm muted" style={{ padding: '10px 12px' }}>
                No matching modules.
              </div>
            </div>
          ) : (
            <div className="top-search-pop" role="listbox" aria-label="Module results">
              {navMatches.slice(0, 8).map((match) => (
                <button
                  key={match.path}
                  type="button"
                  className="top-search-item"
                  role="option"
                  aria-selected={false}
                  onClick={() => selectNavMatch(match.path)}
                >
                  <NavIcon path={match.path} size={15} />
                  <span>{match.displayLabel}</span>
                  <small className="muted">{match.group}</small>
                </button>
              ))}
            </div>
          )
        )}
      </div>
      <div className="theme-seg" role="group" aria-label="Language toggle" style={{ marginRight: 6 }}>
        <button type="button" className={lang === 'en' ? 'on' : ''} onClick={() => setLang('en')} aria-pressed={lang === 'en'} title="English">
          <span>EN</span>
        </button>
        <button type="button" className={lang === 'ta' ? 'on' : ''} onClick={() => setLang('ta')} aria-pressed={lang === 'ta'} title="Tamil">
          <span>தமிழ்</span>
        </button>
      </div>
      <div className="theme-seg" role="group" aria-label="Color theme">
        <button type="button" className={theme === 'light' ? 'on' : ''} onClick={() => onChangeTheme('light')} aria-pressed={theme === 'light'} title="Light mode">
          <SunIcon size={13} />
          <span>Light</span>
        </button>
        <button type="button" className={theme === 'dark' ? 'on' : ''} onClick={() => onChangeTheme('dark')} aria-pressed={theme === 'dark'} title="Dark mode">
          <MoonIcon size={13} />
          <span>Dark</span>
        </button>
      </div>
      <NotificationBell />
      <div className="user-wrap" ref={userMenuRef}>
        <button
          type="button"
          className="user-btn"
          onClick={() => setUserMenuOpen((prev) => !prev)}
          aria-expanded={userMenuOpen}
          aria-haspopup="menu"
          aria-label="User account menu"
        >
          <span className="avatar" aria-hidden="true">{avatarInitials}</span>
          <span className="who-txt">
            <b>{displayName}</b>
            <small>{ROLE_LABEL[role]}{me.employee ? ` · ${me.employee.code}` : ''}</small>
          </span>
          <ChevronDownIcon size={14} className={`user-chev ${userMenuOpen ? 'open' : ''}`} />
        </button>
        {userMenuOpen && (
          <div className="user-menu" role="menu">
            <div className="user-menu-head">
              <b>{displayName}</b>
              {me.user.email && <small>{me.user.email}</small>}
              <span className="user-role-tag">{ROLE_LABEL[role]}{me.employee ? ` · ${me.employee.code}` : ''}</span>
            </div>
            {me.employee && (
              <Link className="user-menu-item" to="/me" role="menuitem" onClick={() => setUserMenuOpen(false)}>
                <UserCircleIcon size={15} />
                <span>My workspace</span>
              </Link>
            )}
            {role === 'hr' && (
              <Link className="user-menu-item" to="/settings" role="menuitem" onClick={() => setUserMenuOpen(false)}>
                <SettingsIcon size={15} />
                <span>Settings &amp; data</span>
              </Link>
            )}
            <Link className="user-menu-item" to="/help" role="menuitem" onClick={() => setUserMenuOpen(false)}>
              <HelpCircleIcon size={15} />
              <span>Help &amp; acceptance tests</span>
            </Link>
            <div className="user-menu-sep" />
            <button
              type="button"
              className="user-menu-item"
              role="menuitem"
              onClick={() => {
                setUserMenuOpen(false);
                void onLogout();
              }}
            >
              <LogOutIcon size={15} />
              <span>Sign out</span>
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
