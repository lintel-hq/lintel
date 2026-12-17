// @vitest-environment jsdom
// Staff Stays list and stay page (ADR0037, contract 1.17.0; FR-002). The list
// reads GET /v1/tenancies with the published filters only (D2) and keeps the
// route's order (D7); the stay page shows the Tenancy in words, its bills,
// its inspections, the deposit link and the transfer links the server names
// (D4, D6); a tenant gets neither screen (D1).
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StayDetailPage, StaysPage, spaceText } from '../src/pages/Stays';
import { T, json, polyfillRadix, problem, renderRoute, signInAs, stubFetch, type Call } from './helpers-ui';

const page = (items: unknown[]) => ({ items, page: 1, limit: 100, total: items.length });
const PROPS = [
  { propertyCode: 'PROP-001', propertyName: 'Synthetic Lintel Property', addressLine: 'a', city: 'c', createdAt: T },
  { propertyCode: 'PROP-002', propertyName: 'Second Synthetic Property', addressLine: 'b', city: 'c', createdAt: T },
];
const stay = (over: Record<string, unknown>) => ({
  tenancyCode: 'TEN-X', tenantCode: 'T-0001', rateCode: 'RATE-1', space: { kind: 'bed', spaceCode: 'U-1205-BR1-B2' }, moveIn: '2026-09-01', moveOut: null,
  expectedMoveOut: null, depositAmountCentavos: 400000, currency: 'PHP', status: 'active', createdAt: T,
  propertyCode: 'PROP-001', tenantName: 'Synthetic Tenant One', transferredFromTenancyCode: null, transferredToTenancyCode: null, creditBalanceCentavos: 0,
  ...over,
});
// Deliberately not in code order: the page must keep the route's order (D7).
const B = stay({ tenancyCode: 'TEN-B', tenantName: 'Synthetic Tenant B', space: { kind: 'room', roomCode: 'U-2104-BR1' }, expectedMoveOut: '2027-03-31', propertyCode: 'PROP-002' });
const A = stay({ tenancyCode: 'TEN-A', tenantName: 'Synthetic Tenant A' });
const E = stay({ tenancyCode: 'TEN-E', tenantName: 'Synthetic Tenant E', status: 'ended', moveOut: '2026-10-30', space: { kind: 'unit', unitCode: 'U-2104' } });
const C = stay({ tenancyCode: 'TEN-C', tenantName: 'Synthetic Tenant C', status: 'cancelled' });

const query = (url: string) => Object.fromEntries(new URL(url, 'http://x').searchParams);
const reads = (calls: Call[], path: string) => calls.filter(c => c.url.split('?')[0] === path).map(c => query(c.url));

function stubList(byStatus: (q: Record<string, string>) => unknown[]) {
  return stubFetch(call => {
    const path = call.url.split('?')[0];
    if (path === '/v1/properties') return json(200, page(PROPS));
    if (path === '/v1/tenancies') return json(200, page(byStatus(query(call.url))));
    return problem(404, 'NOT_FOUND', `unexpected ${call.url}`);
  });
}

beforeEach(() => {
  polyfillRadix();
  signInAs('landlord');
});
afterEach(() => vi.unstubAllGlobals());

describe('TC-FR-002-WEB-01 stay list and its status tabs', () => {
  it('puts the one space leg in words', () => {
    expect(spaceText({ kind: 'bed', spaceCode: 'U-1205-BR1-B2' } as never)).toBe('Bed U-1205-BR1-B2');
    expect(spaceText({ kind: 'room', roomCode: 'U-1205-BR2' } as never)).toBe('Room U-1205-BR2');
    expect(spaceText({ kind: 'unit', unitCode: 'U-2104' } as never)).toBe('Whole unit U-2104');
  });

  it('opens on Current with status=active, keeps the route order and links each stay', async () => {
    const calls = stubList(q => (q.status === 'active' ? [B, A] : q.status === 'ended' ? [E] : [B, A, E, C]));
    renderRoute('/stays', '/stays', <StaysPage />);
    expect(await screen.findByText('2 current stays in your properties.')).toBeTruthy();
    expect(reads(calls, '/v1/tenancies')).toEqual([{ page: '1', limit: '100', status: 'active' }]);
    const rows = within(screen.getByRole('table', { name: 'Stays' })).getAllByRole('row').slice(1);
    expect(rows.map(r => within(r).getAllByRole('cell')[0].textContent)).toEqual(['TEN-B', 'TEN-A']);
    expect(within(rows[0]).getByRole('link', { name: 'TEN-B' }).getAttribute('href')).toBe('/stays/TEN-B');
    // Two properties in scope: the property column is shown, by name.
    expect(within(rows[0]).getByText('Second Synthetic Property')).toBeTruthy();
    expect(within(rows[0]).getByText('Room U-2104-BR1')).toBeTruthy();
    expect(rows[0].textContent).toContain('Expected 31 Mar 2027');
    expect(within(rows[1]).getByText('No date yet')).toBeTruthy();
    // Status is the tab on Current, so no status column.
    expect(screen.queryByRole('columnheader', { name: 'Status' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Current' }).getAttribute('aria-selected')).toBe('true');
  });

  it('sends status=ended on Ended and no status on All, where a cancelled stay is labelled', async () => {
    const user = userEvent.setup();
    const calls = stubList(q => (q.status === 'active' ? [B, A] : q.status === 'ended' ? [E] : [B, A, E, C]));
    renderRoute('/stays', '/stays', <StaysPage />);
    await screen.findByText('2 current stays in your properties.');

    await user.click(screen.getByRole('tab', { name: 'Ended' }));
    expect(await screen.findByText('1 ended stay in your properties.')).toBeTruthy();
    expect(reads(calls, '/v1/tenancies').at(-1)).toEqual({ page: '1', limit: '100', status: 'ended' });
    const ended = within(screen.getByRole('table', { name: 'Stays' })).getAllByRole('row')[1];
    expect(within(ended).getByText('Whole unit U-2104')).toBeTruthy();
    expect(ended.textContent).toContain('30 Oct 2026');

    await user.click(screen.getByRole('tab', { name: 'All' }));
    expect(await screen.findByText('4 stays in your properties.')).toBeTruthy();
    expect(reads(calls, '/v1/tenancies').at(-1)).toEqual({ page: '1', limit: '100' });
    expect(screen.getByRole('columnheader', { name: 'Status' })).toBeTruthy();
    const all = within(screen.getByRole('table', { name: 'Stays' })).getAllByRole('row').slice(1);
    expect(all.map(r => within(r).getAllByRole('cell').at(-1)?.textContent)).toEqual(['Current', 'Current', 'Ended', 'Cancelled']);
    expect(reads(calls, '/v1/tenancies').every(q => q.status !== 'current')).toBe(true);
  });

  it('reads the status from the address, so a shared /stays?status=ended opens on Ended', async () => {
    const calls = stubList(q => (q.status === 'ended' ? [E] : []));
    renderRoute('/stays?status=ended', '/stays', <StaysPage />);
    expect(await screen.findByText('1 ended stay in your properties.')).toBeTruthy();
    expect(reads(calls, '/v1/tenancies')).toEqual([{ page: '1', limit: '100', status: 'ended' }]);
    expect(screen.getByRole('tab', { name: 'Ended' }).getAttribute('aria-selected')).toBe('true');
  });
});

describe('TC-FR-002-WEB-02 property choice and empty states', () => {
  it('sends propertyCode with the status, names the property and drops the property column', async () => {
    const user = userEvent.setup();
    const calls = stubList(q => (q.propertyCode === 'PROP-002' ? [B] : [B, A]));
    renderRoute('/stays', '/stays', <StaysPage />);
    await screen.findByText('2 current stays in your properties.');
    await user.click(screen.getByRole('combobox', { name: 'Property' }));
    await user.click(await screen.findByRole('option', { name: 'Second Synthetic Property' }));
    expect(await screen.findByText('1 current stay at Second Synthetic Property.')).toBeTruthy();
    expect(reads(calls, '/v1/tenancies').at(-1)).toEqual({ page: '1', limit: '100', propertyCode: 'PROP-002', status: 'active' });
    expect(screen.queryByRole('columnheader', { name: 'Property' })).toBeNull();
  });

  it('shows an empty state that says when a stay is listed', async () => {
    stubList(() => []);
    renderRoute('/stays?status=ended&propertyCode=PROP-001', '/stays', <StaysPage />);
    expect(await screen.findByText('No ended stays')).toBeTruthy();
    expect(screen.getByText('A stay is listed here once it is closed or transferred.')).toBeTruthy();
    expect(screen.getByText('0 ended stays at Synthetic Lintel Property.')).toBeTruthy();
  });

  it('offers the Assign tenant control on the list', async () => {
    stubList(() => [A]);
    renderRoute('/stays', '/stays', <StaysPage />);
    await screen.findByText('1 current stay in your properties.');
    expect(screen.getByRole('button', { name: 'Assign tenant' })).toBeTruthy();
  });
});

const BILL = {
  billNumber: 'FINAL-CYC-2026-09-TEN-A', cycleCode: 'CYC-2026-09', tenancyCode: 'TEN-A', kind: 'final', issueDate: '2026-10-01', dueDate: '2026-10-05',
  items: [{ kind: 'rent', itemKey: 'rent', description: 'Rent', amountCentavos: 450000, currency: 'PHP' }],
  billedCentavos: 450000, paidCentavos: 0, depositAppliedCentavos: 0, balanceCentavos: 450000, creditAppliedCentavos: 0, creditForwardedCentavos: 0, creditRefundOwedCentavos: 0, creditBalanceCentavos: 0, previousBalanceCentavos: 0, totalDueCentavos: 450000, currency: 'PHP', status: 'unpaid', propertyName: 'Synthetic Lintel Property', tenantName: 'Synthetic Tenant A', propertyAddressLine: 'a', propertyCity: 'c', stay: { kind: 'bed' as const, unitCode: 'U-1205', roomCode: 'U-1205-BR1', roomLabel: 'BR1', spaceCode: 'U-1205-BR1-B2', spaceLabel: 'B2' },
};
const INSP = { inspectionCode: 'INSP-OUT-TEN-A', tenancyCode: 'TEN-A', kind: 'move_out', status: 'pending', requestedAt: T, performedAt: null, performedBy: null, createdAt: T };

function stubStay(t: unknown | null) {
  return stubFetch(call => {
    const path = call.url.split('?')[0];
    if (path === '/v1/properties') return json(200, page(PROPS));
    if (path === '/v1/tenancies/TEN-A') return t ? json(200, t) : problem(404, 'NOT_FOUND', 'The resource does not exist.');
    if (path === '/v1/bills') return json(200, page([BILL]));
    if (path === '/v1/inspections') return json(200, page([INSP]));
    return problem(404, 'NOT_FOUND', `unexpected ${call.url}`);
  });
}

describe('TC-FR-002-WEB-03 stay page', () => {
  it('shows the Tenancy in words with its bills, inspections, deposit link and the stay it was transferred to', async () => {
    const t = stay({ tenancyCode: 'TEN-A', tenantName: 'Synthetic Tenant A', tenantCode: 'T-0020', status: 'ended', moveIn: '2026-08-01', moveOut: '2026-10-10', transferredToTenancyCode: 'TEN-A-T' });
    const calls = stubStay(t);
    renderRoute('/stays/TEN-A', '/stays/:tenancyCode', <StayDetailPage />);
    expect(await screen.findByRole('heading', { name: 'TEN-A', level: 1 })).toBeTruthy();
    expect(screen.getByText(/Synthetic Tenant A stayed in/).textContent).toBe('Synthetic Tenant A stayed in Bed U-1205-BR1-B2 from 1 Aug 2026 to 10 Oct 2026.');
    // Each date of the sentence is kept on one line.
    expect(screen.getByText('10 Oct 2026', { selector: 'span.whitespace-nowrap' })).toBeTruthy();
    const facts = screen.getByRole('region', { name: 'Stay details' });
    expect(within(facts).getByText('T-0020')).toBeTruthy();
    expect(within(facts).getByText('Synthetic Lintel Property')).toBeTruthy();
    expect(within(facts).getByText('Move-out')).toBeTruthy();
    expect(within(facts).getByText('₱4,000.00')).toBeTruthy();
    expect(within(facts).getByText('Ended')).toBeTruthy();
    expect(within(facts).getByRole('link', { name: 'TEN-A-T' }).getAttribute('href')).toBe('/stays/TEN-A-T');
    expect(within(facts).queryByText('Transferred from')).toBeNull();
    expect(within(facts).getByRole('link', { name: 'Deposit entries for this stay' }).getAttribute('href')).toBe('/stays/TEN-A/deposit');

    const bills = await screen.findByRole('table', { name: 'Bills of TEN-A' });
    expect(within(bills).getByRole('link', { name: 'FINAL-CYC-2026-09-TEN-A' }).getAttribute('href')).toBe('/bills/FINAL-CYC-2026-09-TEN-A');
    expect(within(bills).getByText('Final')).toBeTruthy();
    const insp = await screen.findByRole('table', { name: 'Inspections of TEN-A' });
    expect(within(insp).getByRole('link', { name: 'INSP-OUT-TEN-A' }).getAttribute('href')).toBe('/inspections/INSP-OUT-TEN-A');
    expect(within(insp).getByText('Pending')).toBeTruthy();

    expect(reads(calls, '/v1/bills')).toEqual([{ tenancyId: 'TEN-A', page: '1', limit: '100' }]);
    expect(reads(calls, '/v1/inspections')).toEqual([{ tenancyCode: 'TEN-A', page: '1', limit: '100' }]);
    expect(screen.getByRole('link', { name: 'Stays' }).getAttribute('href')).toBe('/stays');
    expect(screen.queryByRole('button', { name: /assign|transfer|close/i })).toBeNull();
  });

  it('names a current stay since its move-in and links the stay it was transferred from', async () => {
    stubStay(stay({ tenancyCode: 'TEN-A', tenantName: 'Synthetic Tenant A', transferredFromTenancyCode: 'TEN-Z', moveIn: '2026-10-10' }));
    renderRoute('/stays/TEN-A', '/stays/:tenancyCode', <StayDetailPage />);
    expect((await screen.findByText(/Synthetic Tenant A in/)).textContent).toBe('Synthetic Tenant A in Bed U-1205-BR1-B2 since 10 Oct 2026.');
    const facts = screen.getByRole('region', { name: 'Stay details' });
    expect(within(facts).getByRole('link', { name: 'TEN-Z' }).getAttribute('href')).toBe('/stays/TEN-Z');
    expect(within(facts).queryByText('Transferred to')).toBeNull();
    expect(within(facts).getByText('Expected move-out')).toBeTruthy();
    expect(within(facts).getByText('Not set')).toBeTruthy();
  });

  it("shows the server's 404 as Stay not found with a way back, and reads no bills or inspections", async () => {
    const calls = stubStay(null);
    renderRoute('/stays/TEN-A', '/stays/:tenancyCode', <StayDetailPage />);
    expect(await screen.findByRole('heading', { name: 'Stay not found', level: 1 })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to stays' }).getAttribute('href')).toBe('/stays');
    await waitFor(() => expect(reads(calls, '/v1/tenancies/TEN-A').length).toBe(1));
    expect(reads(calls, '/v1/bills')).toEqual([]);
    expect(reads(calls, '/v1/inspections')).toEqual([]);
  });
});

describe('TC-FR-003-WEB-11 unused credit on the stay page (ADR0038 D5)', () => {
  it('shows the server figure with what it means when the stay holds credit', async () => {
    stubStay(stay({ tenancyCode: 'TEN-A', tenantName: 'Synthetic Tenant A', creditBalanceCentavos: 15000 }));
    renderRoute('/stays/TEN-A', '/stays/:tenancyCode', <StayDetailPage />);
    const facts = await screen.findByRole('region', { name: 'Stay details' });
    const value = within(facts).getByText('Unused credit').nextElementSibling as HTMLElement;
    expect(value.textContent).toBe('₱150.00Overpaid, not yet used by a bill or refunded');
    expect(within(facts).queryByText('None')).toBeNull();
  });
  it('says None at zero instead of a zero amount', async () => {
    stubStay(stay({ tenancyCode: 'TEN-A', tenantName: 'Synthetic Tenant A', creditBalanceCentavos: 0 }));
    renderRoute('/stays/TEN-A', '/stays/:tenancyCode', <StayDetailPage />);
    const facts = await screen.findByRole('region', { name: 'Stay details' });
    expect((within(facts).getByText('Unused credit').nextElementSibling as HTMLElement).textContent).toBe('None');
    expect(within(facts).queryByText('₱0.00')).toBeNull();
    expect(within(facts).queryByText(/not yet used by a bill/)).toBeNull();
  });
});

describe('TC-FR-002-WEB-04 tenant route guard on Stays', () => {
  for (const path of ['/stays', '/stays/TEN-1205-03']) {
    it(`shows a tenant "not available" on ${path} and reads no tenancy`, async () => {
      const urls: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        urls.push(url);
        if (url === '/v1/auth/me') {
          return json(200, {
            user: { id: '00000000-0000-4000-8000-000000000003', email: 'tenant@example.test', role: 'tenant', status: 'active', tenantCode: 'T-0003', createdAt: T },
            propertyScope: { kind: 'self', tenantCode: 'T-0003' },
            csrfToken: 'csrf-test-token',
          });
        }
        return problem(404, 'NOT_FOUND', 'nope');
      }));
      vi.resetModules();
      window.history.pushState({}, '', path);
      const { App } = await import('../src/App');
      const view = render(<App />);
      expect(await screen.findByText('Not available for your account')).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Stays' })).toBeNull();
      expect(urls.filter(u => u.startsWith('/v1/tenancies'))).toEqual([]);
      view.unmount();
    });
  }
});
