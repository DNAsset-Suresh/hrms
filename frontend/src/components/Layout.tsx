import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth, useMe } from '../hooks/auth';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import { greetingName, initials, ROLE_LABEL, safeDisplayName } from '../services/format';
import { NotificationBell } from './NotificationBell';
import logo from '../assets/dnasset-logo-white.png';
import {
  ChevronDownIcon,
  HelpCircleIcon,
  LogOutIcon,
  MenuIcon,
  MoonIcon,
  NavIcon,
  SettingsIcon,
  SunIcon,
  UserCircleIcon,
  XIcon,
} from './Icons';

import type { Me, PermissionModule, Role } from '../types';
const ALL: Role[] = ['hr', 'manager', 'employee'];
const MG: Role[] = ['hr', 'manager'];
const HR: Role[] = ['hr'];

const ROUTE_PERM: Partial<Record<string, PermissionModule>> = {
  '/employees': 'employees',
  '/employees/profiles': 'employees',
  '/planning': 'employees',
  '/recruitment': 'recruitment',
  '/onboarding': 'onboarding_offboarding',
  '/offboarding': 'onboarding_offboarding',
  '/attendance': 'attendance',
  '/work-locations': 'hr_settings',
  '/leave': 'leave',
  '/payroll': 'payroll',
  '/compliance': 'payroll',
  '/compensation': 'payroll',
  '/tasks': 'tasks',
  '/work-reports': 'tasks',
  '/analytics': 'reports_analytics',
  '/team-reports': 'reports_analytics',
  '/audit': 'reports_analytics',
  '/cases': 'helpdesk',
  '/settings': 'hr_settings',
};

export function canViewNav(me: Me, path: string): boolean {
  if (me.user.role !== 'hr' || me.user.isSuperAdmin || !me.user.modulePermissions) return true;
  const mod = ROUTE_PERM[path];
  if (!mod) return true;
  return Boolean(me.user.modulePermissions[mod]?.view);
}
/** Navigation mirrors the reference. Hiding links is convenience only: the API enforces every permission. */
export const NAV: ([string] | [string, string, Role[], boolean?])[] = [
  ['Overview'], ['/', 'Dashboard', ALL], ['/me', 'My workspace', ALL, true], ['/ai-assistant', 'AI Assistant', ALL], ['/org-chart', 'Org Chart', ALL], ['/approvals', 'Approvals', HR], ['/interviews', 'Interviews', ['manager']],
  ['Work Management'], ['/tasks', 'Tasks', ALL], ['/work-reports', 'Work Progress', ALL],
  ['Reports & Analytics'], ['/team-reports', 'Team reports', MG], ['/analytics', 'Analytics', HR],
  ['Talent'], ['/planning', 'Workforce planning', HR], ['/recruitment', 'Recruitment', HR], ['/onboarding', 'Onboarding', ALL], ['/employees/profiles', 'Employee profiles', ALL],
  ['Workforce Management'], ['/attendance', 'Attendance', ALL], ['/work-locations', 'Work locations', HR], ['/leave', 'Leave', ALL],
  ['Pay'], ['/payroll', 'Payroll', ALL], ['/compliance', 'Statutory compliance', HR], ['/compensation', 'Compensation & benefits', ALL], ['/expenses', 'Expenses', ALL],
  ['Growth'], ['/performance', 'Performance', ALL], ['/learning', 'Learning', ALL],
  ['Workplace'], ['/cases', 'Helpdesk & cases', ALL], ['/assets', 'Assets', ALL], ['/offboarding', 'Offboarding', ALL],
  ['System'], ['/governance', 'Policy Governance', HR], ['/crms-access', 'CRMS Personas & Franchises', HR], ['/audit', 'Audit log', HR], ['/settings', 'Settings', HR],
];

type Theme = 'light' | 'dark';

function resolveInitialTheme(): Theme {
  try {
    const saved = localStorage.getItem('hrms-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch { /* preference only */ }
  return 'dark';
}

function applyTheme(t: Theme) {
  document.documentElement.setAttribute('data-theme', t);
}

function timeOfDayGreeting() {
  const hr = new Date().getHours();
  if (hr < 12) return 'Good Morning';
  if (hr < 17) return 'Good Afternoon';
  return 'Good Evening';
}

export function Layout() {
  const me = useMe();
  const { lang, setLang } = useI18n();
  const { logout } = useAuth();
  const loc = useLocation();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [navQ, setNavQ] = useState('');
  const [navSearchOpen, setNavSearchOpen] = useState(false);
  const [theme, setTheme] = useState<Theme>(resolveInitialTheme);
  const navSearchRef = useRef<HTMLDivElement>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const swipeRef = useRef<{ x: number; y: number; edge: boolean } | null>(null);

  useEffect(() => {
    applyTheme(theme);
    try { localStorage.setItem('hrms-theme', theme); } catch { /* preference only */ }
  }, [theme]);

  useEffect(() => {
    setOpen(false);
    setMenuOpen(false);
  }, [loc.pathname]);

  useEffect(() => {
    if (!open) return;
    const isMobile = window.matchMedia('(max-width: 900px)').matches;
    const prevOverflow = document.body.style.overflow;
    if (isMobile) document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      if (isMobile) document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const onTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!window.matchMedia('(max-width: 900px)').matches || e.touches.length !== 1) {
      swipeRef.current = null;
      return;
    }
    const t = e.touches[0];
    swipeRef.current = { x: t.clientX, y: t.clientY, edge: t.clientX <= 36 };
  };

  const onTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeRef.current;
    swipeRef.current = null;
    if (!start || e.changedTouches.length !== 1) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dy) > Math.abs(dx) * 0.7) return;
    if (!open && start.edge && dx > 60) setOpen(true);
    else if (open && dx < -60) setOpen(false);
  };

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const approvals = useGet<{ items: any[] }>(me.user.role === 'hr' ? '/approvals' : null);
  const role = me.user.role;
  const visibleGroups: { heading: string; items: { path: string; label: string; displayLabel: string }[] }[] = [];
  for (const n of NAV) {
    if (n.length === 1) {
      visibleGroups.push({ heading: n[0], items: [] });
      continue;
    }
    const [path, label, roles, needsEmp] = n;
    if (!roles.includes(role) || (needsEmp && !me.employee) || !canViewNav(me, path)) continue;
    const displayLabel = path === '/onboarding' && role === 'employee' ? 'Joining Checklist' : label;
    if (!visibleGroups.length) visibleGroups.push({ heading: '', items: [] });
    visibleGroups[visibleGroups.length - 1].items.push({ path, label, displayLabel });
  }
  const navMatches = navQ.trim()
    ? visibleGroups.flatMap((g) => g.items.map((it) => ({ ...it, group: g.heading }))).filter((it) => it.displayLabel.toLowerCase().includes(navQ.trim().toLowerCase()))
    : [];
  useEffect(() => {
    if (!navSearchOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (navSearchRef.current && !navSearchRef.current.contains(e.target as Node)) setNavSearchOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNavSearchOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [navSearchOpen]);
  const rawName = me.employee?.name || me.user.displayName;
  const name = safeDisplayName(rawName, role);
  const greetFirst = greetingName(rawName, role);
  const greetingTime = timeOfDayGreeting();
  const ini = initials(rawName, role);

  return (
    <div
      className={`layout ${open ? 'nav-open' : ''} ${collapsed ? 'nav-collapsed' : ''}`}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      <a className="skip" href="#content">Skip to content</a>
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
              if (window.matchMedia('(max-width: 900px)').matches) setOpen(false);
              else setCollapsed((c) => !c);
            }}
            aria-label={collapsed ? 'Expand navigation menu' : 'Close navigation menu'}
            title={collapsed ? 'Expand menu' : 'Collapse menu'}
          >
            {collapsed ? <MenuIcon size={17} /> : <XIcon size={17} />}
          </button>
        </div>
        <nav>
          {visibleGroups
            .filter((grp) => grp.items.length > 0)
            .map((grp) => {
              const isGrpCollapsed = !collapsed && !!collapsedGroups[grp.heading];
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
                      aria-expanded={!isGrpCollapsed}
                      onClick={() =>
                        setCollapsedGroups((prev) => ({ ...prev, [grp.heading]: !prev[grp.heading] }))
                      }
                    >
                      <span>{grp.heading}</span>
                      <ChevronDownIcon size={12} className={`nav-g-chev ${isGrpCollapsed ? 'is-closed' : ''}`} />
                    </button>
                  )}
                  {!isGrpCollapsed && (
                    <div className="nav-sec-items">
                      {grp.items.map((it) => {
                        const pend = it.path === '/approvals' && approvals.data?.items.length ? approvals.data.items.length : 0;
                        return (
                          <NavLink
                            key={it.path}
                            to={it.path}
                            end={it.path === '/' || it.path === '/employees'}
                            data-tooltip={collapsed ? it.displayLabel : undefined}
                            aria-label={collapsed ? it.displayLabel : undefined}
                            className={({ isActive }) => `nav-i ${isActive ? 'on' : ''}`}
                          >
                            <span className="nav-l">
                              <NavIcon path={it.path} size={17} />
                              <span className="nav-lbl">{it.displayLabel}</span>
                            </span>
                            {pend > 0 && <span className="badge" aria-label={`${pend} pending`}>{pend}</span>}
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
      <div className="scrim" onClick={() => setOpen(false)} />
      <div className="main">
        <header className="top">
          <button
            type="button"
            className="icon-btn menu"
            onClick={() => {
              if (window.matchMedia('(max-width: 900px)').matches) setOpen((o) => !o);
              else setCollapsed((c) => !c);
            }}
            aria-label="Open navigation menu"
            aria-expanded={open || !collapsed}
          >
            <MenuIcon size={19} />
          </button>
          <div className="top-greet">
            <b>Hello, {greetFirst} <span className="welcome-wave" aria-hidden="true">👋</span></b>
            <small>{greetingTime}</small>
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
              value={navQ}
              onFocus={() => setNavSearchOpen(true)}
              onChange={(e) => {
                setNavQ(e.target.value);
                setNavSearchOpen(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && navMatches.length > 0) {
                  nav(navMatches[0].path);
                  setNavQ('');
                  setNavSearchOpen(false);
                }
              }}
            />
            {navSearchOpen && navQ.trim() && (
              <div className="top-search-pop" role="listbox" aria-label="Module results">
                {navMatches.length === 0 ? (
                  <div className="sm muted" style={{ padding: '10px 12px' }}>No matching modules.</div>
                ) : (
                  navMatches.slice(0, 8).map((m) => (
                    <button
                      key={m.path}
                      type="button"
                      className="top-search-item"
                      role="option"
                      onClick={() => {
                        nav(m.path);
                        setNavQ('');
                        setNavSearchOpen(false);
                      }}
                    >
                      <NavIcon path={m.path} size={15} />
                      <span>{m.displayLabel}</span>
                      <small className="muted">{m.group}</small>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
          <div className="theme-seg" role="group" aria-label="Language toggle" style={{ marginRight: 6 }}>
            <button
              type="button"
              className={lang === 'en' ? 'on' : ''}
              onClick={() => setLang('en')}
              aria-pressed={lang === 'en'}
              title="English"
            >
              <span>EN</span>
            </button>
            <button
              type="button"
              className={lang === 'ta' ? 'on' : ''}
              onClick={() => setLang('ta')}
              aria-pressed={lang === 'ta'}
              title="Tamil"
            >
              <span>தமிழ்</span>
            </button>
          </div>
          <div className="theme-seg" role="group" aria-label="Color theme">
            <button
              type="button"
              className={theme === 'light' ? 'on' : ''}
              onClick={() => setTheme('light')}
              aria-pressed={theme === 'light'}
              title="Light mode"
            >
              <SunIcon size={13} />
              <span>Light</span>
            </button>
            <button
              type="button"
              className={theme === 'dark' ? 'on' : ''}
              onClick={() => setTheme('dark')}
              aria-pressed={theme === 'dark'}
              title="Dark mode"
            >
              <MoonIcon size={13} />
              <span>Dark</span>
            </button>
          </div>
          <NotificationBell />
          <div className="user-wrap" ref={userMenuRef}>
            <button
              type="button"
              className="user-btn"
              onClick={() => setMenuOpen((v) => !v)}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              aria-label="User account menu"
            >
              <span className="avatar" aria-hidden="true">{ini}</span>
              <span className="who-txt">
                <b>{name}</b>
                <small>{ROLE_LABEL[role]}{me.employee ? ` · ${me.employee.code}` : ''}</small>
              </span>
              <ChevronDownIcon size={14} className={`user-chev ${menuOpen ? 'open' : ''}`} />
            </button>
            {menuOpen && (
              <div className="user-menu" role="menu">
                <div className="user-menu-head">
                  <b>{name}</b>
                  <small>{me.user.email}</small>
                  <span className="user-role-tag">{ROLE_LABEL[role]}{me.employee ? ` · ${me.employee.code}` : ''}</span>
                </div>
                {me.employee && (
                  <Link className="user-menu-item" to="/me" role="menuitem" onClick={() => setMenuOpen(false)}>
                    <UserCircleIcon size={15} />
                    <span>My workspace</span>
                  </Link>
                )}
                {role === 'hr' && (
                  <Link className="user-menu-item" to="/settings" role="menuitem" onClick={() => setMenuOpen(false)}>
                    <SettingsIcon size={15} />
                    <span>Settings &amp; data</span>
                  </Link>
                )}
                <Link className="user-menu-item" to="/help" role="menuitem" onClick={() => setMenuOpen(false)}>
                  <HelpCircleIcon size={15} />
                  <span>Help &amp; acceptance tests</span>
                </Link>
                <div className="user-menu-sep" />
                <button
                  type="button"
                  className="user-menu-item"
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); logout(); }}
                >
                  <LogOutIcon size={15} />
                  <span>Sign out</span>
                </button>
              </div>
            )}
          </div>
        </header>
        <main className="content" id="content" tabIndex={-1}>
          <div key={loc.pathname.split('/')[1] || 'home'} className="page-enter">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
