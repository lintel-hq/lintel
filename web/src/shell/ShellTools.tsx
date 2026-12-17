import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useBills, useTenancies } from '../api/queries';
import type { Role } from '../api/types';
import { Dialog, DialogContent, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, TextField } from '../components/ui';

interface QuickDestination {
  label: string;
  detail: string;
  to: string;
}

const STAFF_PAGES: QuickDestination[] = [
  { label: 'Dashboard', detail: 'Property summary and waiting actions', to: '/dashboard' },
  { label: 'Properties', detail: 'Buildings and unit list', to: '/properties' },
  { label: 'Occupancy', detail: 'Room capacity and restrictions', to: '/occupancy' },
  { label: 'Stays', detail: 'Current and ended tenancies', to: '/stays' },
  { label: 'Bills', detail: 'Statements, past-due and payments', to: '/bills' },
  { label: 'Billing runs', detail: 'Post or reverse monthly billing cycles', to: '/billing-runs' },
  { label: 'Inspections', detail: 'Move-in and move-out checklists', to: '/inspections' },
  { label: 'Damage reports', detail: 'Filed reports and repair history', to: '/damage-reports' },
  { label: 'Maintenance', detail: 'Scheduled upkeep tasks', to: '/maintenance' },
  { label: 'Users and audit', detail: 'Account provisioning, grants and audit trail', to: '/admin' },
];

const TENANT_PAGES: QuickDestination[] = [
  { label: 'Statements', detail: 'Your monthly bills and balances', to: '/statements' },
  { label: 'Payments', detail: 'Your payment history and receipts', to: '/payments' },
  { label: 'Damage reports', detail: 'Report an issue or check status', to: '/damage-reports' },
  { label: 'Account', detail: 'Change your password', to: '/account' },
];

export function ShellTools({ role }: { role: Role }) {
  const navigate = useNavigate();
  const isStaff = role !== 'tenant';
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [dismissed, setDismissed] = useState(false);

  const bills = useBills('all', undefined);
  const stays = useTenancies('all', undefined);

  const overdueCount = useMemo(() => {
    if (!isStaff || !bills.data) return 0;
    return bills.data.filter(b => b.status === 'overdue' || (b.balanceCentavos > 0 && b.status === 'partial')).length;
  }, [isStaff, bills.data]);

  const notifications = useMemo(() => {
    if (!isStaff) {
      return [
        { id: 'tenant-statements', label: 'Review your latest statements', to: '/statements' },
        { id: 'tenant-reports', label: 'Check your damage report updates', to: '/damage-reports' },
      ];
    }
    const items: { id: string; label: string; to: string }[] = [];
    if (overdueCount > 0) {
      items.push({ id: 'overdue', label: `${overdueCount} unpaid or overdue bill${overdueCount === 1 ? '' : 's'} need attention`, to: '/bills?pastDue=true' });
    }
    items.push({ id: 'reports', label: 'Review open tenant damage reports', to: '/damage-reports' });
    items.push({ id: 'runs', label: 'Check monthly billing runs', to: '/billing-runs' });
    return items;
  }, [isStaff, overdueCount]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const pages = (isStaff ? STAFF_PAGES : TENANT_PAGES).filter(p => !q || p.label.toLowerCase().includes(q) || p.detail.toLowerCase().includes(q));
    if (!isStaff || !q) return pages.slice(0, 8);

    const billHits: QuickDestination[] = (bills.data ?? [])
      .filter(b => b.billNumber.toLowerCase().includes(q) || b.tenantName.toLowerCase().includes(q) || b.tenancyCode.toLowerCase().includes(q))
      .slice(0, 4)
      .map(b => ({ label: `${b.billNumber} (${b.tenantName})`, detail: `Bill, status ${b.status}`, to: `/bills/${encodeURIComponent(b.billNumber)}` }));

    const stayHits: QuickDestination[] = (stays.data ?? [])
      .filter(s => s.tenancyCode.toLowerCase().includes(q) || s.tenantName.toLowerCase().includes(q))
      .slice(0, 4)
      .map(s => ({ label: `${s.tenantName} (${s.tenancyCode})`, detail: `Stay, ${s.status}`, to: `/stays/${encodeURIComponent(s.tenancyCode)}` }));

    return [...billHits, ...stayHits, ...pages].slice(0, 10);
  }, [isStaff, query, bills.data, stays.data]);

  const unreadCount = dismissed ? 0 : notifications.length;

  function go(to: string) {
    setSearchOpen(false);
    setQuery('');
    navigate(to);
  }

  return (
    <div className="my-auto flex shrink-0 items-center gap-8">
      <button
        type="button"
        onClick={() => setSearchOpen(true)}
        aria-label="Quick search"
        className="flex h-36 items-center gap-8 rounded-control border border-on-beam/20 bg-on-beam/10 px-10 text-sm text-on-beam hover:bg-on-beam/16"
      >
        <svg aria-hidden width="14" height="14" viewBox="0 0 16 16" fill="none">
          <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.5" />
          <path d="M11 11l3.2 3.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        <span className="hidden lg:inline">Search</span>
      </button>

      <Menu>
        <MenuTrigger
          aria-label={unreadCount > 0 ? `Notifications (${unreadCount})` : 'Notifications'}
          className="relative flex h-36 w-36 items-center justify-center rounded-control border border-on-beam/20 bg-on-beam/10 text-on-beam hover:bg-on-beam/16 data-[state=open]:bg-on-beam/20"
        >
          <svg aria-hidden width="15" height="15" viewBox="0 0 16 16" fill="none">
            <path d="M8 2a4 4 0 0 0-4 4v2.6L2.8 11h10.4L12 8.6V6a4 4 0 0 0-4-4Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            <path d="M6.5 13a1.5 1.5 0 0 0 3 0" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
          {unreadCount > 0 ? (
            <span aria-hidden className="absolute right-6 top-6 h-8 w-8 rounded-full bg-brick" />
          ) : null}
        </MenuTrigger>
        <MenuContent label="Notifications">
          <MenuLabel>Notifications</MenuLabel>
          {notifications.map(item => (
            <MenuItem key={item.id} onSelect={() => navigate(item.to)}>
              {item.label}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem onSelect={() => setDismissed(true)}>Mark all read</MenuItem>
        </MenuContent>
      </Menu>

      <Dialog open={searchOpen} onOpenChange={setSearchOpen}>
        {searchOpen ? (
          <DialogContent title="Quick search" description="Jump to a page, tenant stay or bill number.">
            <div className="flex flex-col gap-12">
              <TextField
                label="Search"
                placeholder="Type a tenant name, bill code or page"
                value={query}
                onChange={e => setQuery(e.target.value)}
                autoFocus
              />
              <ul className="divide-y divide-concrete/60 rounded-control border border-concrete/70">
                {results.length === 0 ? (
                  <li className="px-14 py-12 text-sm text-ink-2">No matching pages, stays or bills.</li>
                ) : (
                  results.map(item => (
                    <li key={`${item.to}-${item.label}`}>
                      <button
                        type="button"
                        onClick={() => go(item.to)}
                        className="flex w-full flex-col items-start px-14 py-10 text-left hover:bg-beam-tint/50"
                      >
                        <span className="text-sm font-strong text-ink">{item.label}</span>
                        <span className="text-xs text-ink-2">{item.detail}</span>
                      </button>
                    </li>
                  ))
                )}
              </ul>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}
