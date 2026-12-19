import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useSession } from '../session';
import { OfflineBadge } from './OfflineBadge';
import { ReminderBell } from '../pages/RemindersPage';
import { cx } from './ui';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import type { Issue } from '../types';

function CountBadge({ n }: { n: number }) {
  return (
    <span data-testid="attention-count" className="ml-auto inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-red-600 px-1.5 text-[11px] font-semibold leading-5 text-white">
      {n}
    </span>
  );
}

function navItems(role: string, hasMaps: boolean, roofMeasure = false) {
  // Crew have two tabs: their builds, and problems to go back and fix.
  if (role === 'crew')
    return [
      { to: '/', label: 'Builds', icon: '⌂', end: true },
      { to: '/attention', label: 'Needs attention', icon: '⚠', end: false },
    ];
  const items = [
    { to: '/', label: 'Board', icon: '▦', end: true },
    { to: '/contacts', label: 'Contacts', icon: '☰', end: false },
  ];
  // Everyone sees the jobs map, once a Google Maps key is set.
  if (hasMaps) items.push({ to: '/map', label: 'Map', icon: '⌖', end: false });
  // Roof measure test tool (local for now: ROOF_MEASURE=1).
  if (roofMeasure) items.push({ to: '/measure', label: 'Measure', icon: '⌂', end: false });
  if (role !== 'crew') items.push({ to: '/revenue', label: 'Revenue', icon: '◔', end: false });
  if (role === 'owner') {
    items.push({ to: '/feed', label: 'Photos', icon: '▣', end: false });
    items.push({ to: '/settings', label: 'Settings', icon: '⚙', end: false });
  }
  return items;
}

/** Where Back goes when there is no earlier page in this visit (the app was opened straight onto this one). */
function parentOf(path: string): string {
  const job = path.match(/^\/jobs\/(\d+)\/.+/);
  if (job) return `/jobs/${job[1]}`;
  const contactEdit = path.match(/^\/contacts\/(\d+)\/edit$/);
  if (contactEdit) return `/contacts/${contactEdit[1]}`;
  if (path.startsWith('/contacts/')) return '/contacts';
  if (path.startsWith('/settings/')) return '/settings';
  return '/';
}

export function Layout({ children }: { children: ReactNode }) {
  const { user, companyName, logoUrl, openAccount, mapsKey, roofMeasure } = useSession();
  const items = navItems(user.role, !!mapsKey, roofMeasure);
  // Crew see how many problems are waiting for them on the Needs attention tab.
  const issues = useQuery({ queryKey: ['issues', 'open'], queryFn: () => api.get<Issue[]>('/api/issues'), enabled: user.role === 'crew', refetchInterval: 60_000 });
  const count = (to: string) => (to === '/attention' && issues.data?.length ? issues.data.length : 0);
  const location = useLocation();
  const navigate = useNavigate();
  // Every page that isn't one of the main tabs gets a Back button: an installed phone app has no browser one.
  const showBack = !items.some((i) => i.to === location.pathname);
  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate(parentOf(location.pathname), { replace: true });
  };
  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 hidden h-dvh w-56 shrink-0 flex-col border-r border-slate-200 bg-white md:flex">
        <NavLink to="/" className="flex items-center justify-center px-4 py-4" aria-label={`${companyName} home`}>
          {logoUrl ? (
            <img src={logoUrl} alt={companyName} data-testid="sidebar-logo" className="max-h-20 w-auto max-w-full" />
          ) : (
            <span className="text-sm font-semibold leading-tight">{companyName}</span>
          )}
        </NavLink>
        <nav aria-label="Main" className="flex flex-col gap-0.5 px-2">
          {items.map((i) => (
            <NavLink
              key={i.to}
              to={i.to}
              end={i.end}
              className={({ isActive }) => cx('flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium', isActive ? 'bg-brand-50 text-brand-900' : 'text-slate-700 hover:bg-slate-100')}
            >
              <span aria-hidden className="w-4 text-center">
                {i.icon}
              </span>
              {i.label === 'Photos' ? 'Photos feed' : i.label}
              {count(i.to) > 0 && <CountBadge n={count(i.to)} />}
            </NavLink>
          ))}
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center gap-2 border-b border-slate-200 bg-white/95 px-4 py-2.5 backdrop-blur">
          {showBack && (
            <button
              type="button"
              onClick={goBack}
              data-testid="back-button"
              className="-ml-1.5 flex shrink-0 items-center gap-1 rounded-lg py-1.5 pl-1.5 pr-2.5 text-sm font-medium text-brand-800 hover:bg-slate-100"
            >
              <span aria-hidden className="text-xl leading-none">
                ‹
              </span>
              Back
            </button>
          )}
          <NavLink to="/" className="min-w-0 md:hidden" aria-label={`${companyName} home`}>
            {logoUrl ? (
              <img src={logoUrl} alt={companyName} data-testid="header-logo" className="h-9 w-auto max-w-[8rem]" />
            ) : (
              <span className="truncate text-sm font-semibold">{companyName}</span>
            )}
          </NavLink>
          <div className="ml-auto flex items-center gap-2">
            <OfflineBadge />
            <ReminderBell />
            <button
              type="button"
              onClick={openAccount}
              aria-label={`Account: ${user.name}`}
              data-testid="current-user"
              className="flex items-center gap-2 rounded-full border border-slate-300 py-1 pl-1 pr-3 text-sm font-medium hover:bg-slate-50"
            >
              <span aria-hidden className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-800 text-xs text-white">
                {user.name
                  .split(' ')
                  .map((p) => p[0])
                  .slice(0, 2)
                  .join('')}
              </span>
              <span className="max-w-[9rem] truncate">{user.name}</span>
            </button>
          </div>
        </header>
        <main className="min-w-0 flex-1 pb-24 md:pb-6">{children}</main>
      </div>

      <nav aria-label="Main" className="pb-safe fixed inset-x-0 bottom-0 z-30 flex border-t border-slate-200 bg-white md:hidden">
        {items.map((i) => (
          <NavLink
            key={i.to}
            to={i.to}
            end={i.end}
            className={({ isActive }) => cx('flex min-w-0 flex-1 flex-col items-center gap-0.5 py-2 text-xs font-medium', isActive ? 'text-brand-800' : 'text-slate-500')}
          >
            <span aria-hidden className="relative text-lg leading-none">
              {i.icon}
              {count(i.to) > 0 && (
                <span className="absolute -right-3 -top-1">
                  <CountBadge n={count(i.to)} />
                </span>
              )}
            </span>
            {i.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
