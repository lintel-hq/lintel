import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { api } from '../api/client';
import { brand } from '../brand';
import { BrandMark } from '../components/BrandMark';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../components/ui';
import { useNarrow } from '../lib/media';
import { useSession } from '../session/session';
import { homeFor, navFor, sectionOf } from './nav';
import { ShellTools } from './ShellTools';

const ROLE_LABEL = { admin: 'Administrator', landlord: 'Landlord', tenant: 'Tenant' } as const;

export function AppShell() {
  const me = useSession(s => s.me);
  const signedOut = useSession(s => s.signedOut);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { pathname } = useLocation();
  const narrow = useNarrow();
  // After a client-side navigation, start keyboard and screen reader users at the new page's content
  // (the link they used is often gone); the first load keeps the browser's own start point.
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    document.getElementById('main')?.focus({ preventScroll: true });
  }, [pathname]);
  if (!me) return null;
  const items = navFor(me.user.role);
  const active = sectionOf(items, pathname);
  // On a phone the staff sections move into the account menu; a tenant's one link stays in the beam.
  const inMenu = narrow && items.length > 1;

  async function signOut() {
    try {
      await api.post('/v1/auth/logout', null);
    } finally {
      queryClient.clear();
      signedOut();
      navigate('/sign-in', { replace: true });
    }
  }

  return (
    <div className="lt-app-backdrop flex min-h-screen flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-8 focus:top-8 focus:z-50 focus:rounded-control focus:bg-surface focus:px-12 focus:py-6">
        Skip to content
      </a>
      <header className="lt-no-print sticky top-0 z-30 border-b-2 border-brick/75 bg-beam text-on-beam shadow-card">
        <div className="mx-auto flex h-64 max-w-[1280px] items-stretch gap-12 px-16 lg:gap-16 lg:px-24">
          <NavLink to={homeFor(me.user.role)} className="flex shrink-0 items-center rounded-control" aria-label={`${brand.name} home`}>
            <BrandMark />
          </NavLink>
          <nav aria-label="Sections" className="flex min-w-0 flex-1 items-stretch gap-2">
            {inMenu && active ? (
              <span className="relative flex items-center whitespace-nowrap px-8 text-sm font-label text-on-beam after:absolute after:inset-x-6 after:bottom-0 after:h-3 after:rounded-control after:bg-brick">
                {active.label}
              </span>
            ) : null}
            {(inMenu ? [] : items).map(item => (
              <NavLink
                key={item.to}
                to={item.to}
                aria-current={active === item ? 'page' : undefined}
                className={[
                  'relative my-10 flex items-center whitespace-nowrap rounded-control px-8 text-sm font-label transition-[background-color,color] duration-100',
                  active === item
                    ? 'bg-on-beam/12 text-on-beam after:absolute after:inset-x-6 after:-bottom-10 after:h-3 after:bg-brick'
                    : 'text-on-beam-2 hover:bg-on-beam/8 hover:text-on-beam',
                ].join(' ')}
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
          <ShellTools role={me.user.role} />
          <Menu>
            <MenuTrigger className="my-auto flex h-36 shrink-0 max-w-[180px] items-center gap-8 rounded-control border border-on-beam/20 bg-on-beam/10 px-10 text-sm text-on-beam hover:bg-on-beam/16 data-[state=open]:bg-on-beam/20">
              <span className="truncate">{inMenu ? 'Menu' : me.user.email}</span>
              <svg aria-hidden width="10" height="6" viewBox="0 0 10 6" fill="none">
                <path d="M1 1l4 4 4-4" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </MenuTrigger>
            <MenuContent label={inMenu ? 'Sections and account' : 'Account'}>
              {inMenu ? (
                <>
                  {items.map(item => (
                    <MenuItem key={item.to} current={active === item} onSelect={() => navigate(item.to)}>
                      {item.label}
                    </MenuItem>
                  ))}
                  <MenuSeparator />
                  <MenuLabel>{me.user.email}</MenuLabel>
                </>
              ) : null}
              <MenuLabel>{ROLE_LABEL[me.user.role]}</MenuLabel>
              {me.user.role !== 'tenant' ? (
                <>
                  <MenuItem onSelect={() => navigate('/billing-runs')}>Billing runs</MenuItem>
                  {me.user.role === 'admin' ? <MenuItem onSelect={() => navigate('/admin')}>Users and audit</MenuItem> : null}
                  <MenuSeparator />
                </>
              ) : null}
              <MenuItem onSelect={() => navigate('/account')}>Account</MenuItem>
              <MenuSeparator />
              <MenuItem onSelect={() => void signOut()}>Sign out</MenuItem>
            </MenuContent>
          </Menu>
        </div>
      </header>
      <div className="flex flex-1 justify-center">
        <main id="main" tabIndex={-1} className="relative z-10 mx-auto w-full max-w-[1240px] px-20 pb-64 pt-32 outline-none focus:shadow-none lg:px-28 lg:pt-36">
          <Outlet />
        </main>
      </div>
      <footer className="lt-no-print border-t border-concrete/60 bg-surface/90">
        <div className="mx-auto flex max-w-[1240px] flex-wrap items-center justify-between gap-12 px-20 py-16 text-xs text-ink-2 lg:px-28">
          <span>{brand.name}</span>
          <span>Signed in as {ROLE_LABEL[me.user.role]}</span>
        </div>
      </footer>
    </div>
  );
}
