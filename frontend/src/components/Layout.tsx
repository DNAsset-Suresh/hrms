import { Suspense, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { useAuth, useMe } from '../hooks/auth';
import { useGet } from '../hooks/data';
import { greetingName, initials, safeDisplayName } from '../services/format';
import { ErrorBoundary } from './ErrorBoundary';
import { SidebarNav } from './layout/SidebarNav';
import { TopbarUserMenu } from './layout/TopbarUserMenu';
import {
  applyTheme,
  buildVisibleNavGroups,
  canViewNav,
  NAV,
  resolveInitialTheme,
  timeOfDayGreeting,
  type Theme,
} from './layout/navConfig';
import { Loading } from './ui';

export { canViewNav, NAV };

export function Layout() {
  const me = useMe();
  const { logout } = useAuth();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [theme, setTheme] = useState<Theme>(resolveInitialTheme);
  const swipeRef = useRef<{ x: number; y: number; edge: boolean } | null>(null);

  useEffect(() => {
    applyTheme(theme);
    try {
      localStorage.setItem('hrms-theme', theme);
    } catch {
      // Ignore storage failures in restricted browser sessions.
    }
  }, [theme]);

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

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
    const touch = e.touches[0];
    if (touch) swipeRef.current = { x: touch.clientX, y: touch.clientY, edge: touch.clientX <= 36 };
  };

  const onTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeRef.current;
    swipeRef.current = null;
    if (!start || e.changedTouches.length !== 1) return;
    const touch = e.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dy) > Math.abs(dx) * 0.7) return;
    if (!open && start.edge && dx > 60) setOpen(true);
    else if (open && dx < -60) setOpen(false);
  };

  const approvals = useGet<{ items: readonly unknown[] }>(me.user.role === 'hr' ? '/approvals' : null);
  const visibleGroups = buildVisibleNavGroups(me);
  const rawName = me.employee?.name ?? me.user.displayName;
  const role = me.user.role;
  const routeSegment = location.pathname.split('/')[1] || 'home';

  return (
    <div
      className={`layout ${open ? 'nav-open' : ''} ${collapsed ? 'nav-collapsed' : ''}`}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      <a className="skip" href="#content">
        Skip to content
      </a>
      <SidebarNav
        groups={visibleGroups}
        collapsed={collapsed}
        pendingApprovalsCount={Array.isArray(approvals.data?.items) ? approvals.data.items.length : 0}
        collapsedGroups={collapsedGroups}
        onToggleSidebarCollapse={() => setCollapsed((prev) => !prev)}
        onCloseMobileDrawer={() => setOpen(false)}
        onToggleGroup={(heading) =>
          setCollapsedGroups((prev) => ({ ...prev, [heading]: !prev[heading] }))
        }
      />
      <div className="scrim" onClick={() => setOpen(false)} />
      <div className="main">
        <TopbarUserMenu
          me={me}
          displayName={safeDisplayName(rawName, role)}
          greetingNameText={greetingName(rawName, role)}
          greetingTimeText={timeOfDayGreeting()}
          avatarInitials={initials(rawName, role)}
          visibleGroups={visibleGroups}
          menuExpanded={open || !collapsed}
          theme={theme}
          onToggleNav={() => {
            if (window.matchMedia('(max-width: 900px)').matches) setOpen((prev) => !prev);
            else setCollapsed((prev) => !prev);
          }}
          onChangeTheme={setTheme}
          onLogout={logout}
        />
        <main className="content" id="content" tabIndex={-1}>
          <div key={routeSegment} className="page-enter">
            <ErrorBoundary
              key={location.pathname}
              title="Unable to display this module"
              message="An unexpected error occurred while rendering this view. Try again or pick another module."
            >
              <Suspense fallback={<Loading />}>
                <Outlet />
              </Suspense>
            </ErrorBoundary>
          </div>
        </main>
      </div>
    </div>
  );
}
