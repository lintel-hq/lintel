// @vitest-environment jsdom
// Regression tests for frontend QA findings DEF-01 through DEF-05 (web/ only).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CloseStayDialog, TransferStayDialog } from '../src/components/StayDialogs';
import { ToastHost, useToasts } from '../src/components/ui';
import { AdminAccessPage } from '../src/pages/AdminAccess';
import { BillingRunsPage } from '../src/pages/BillingRuns';
import { DamageReportDetailPage } from '../src/pages/DamageReportDetail';
import { StatementsPage } from '../src/pages/Statements';
import { T, json, polyfillRadix, problem, renderRoute, signInAs, stubFetch } from './helpers-ui';

const page = (items: unknown[], total = items.length, p = 1, limit = 100) => ({ items, page: p, limit, total });

beforeEach(() => {
  polyfillRadix();
  useToasts.setState({ items: [] });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('DEF-02 stay dialog cache invalidation', () => {
  it('invalidates stay bills, inspections and deposits after closing a stay', async () => {
    signInAs('landlord');
    stubFetch(call => {
      if (call.method === 'POST' && call.url === '/v1/tenancies/TEN-CLOSE-01/close') {
        return json(200, { resultId: 'TEN-CLOSE-01', resource: 'tenancy', code: 'CLOSED' });
      }
      return problem(404, 'NOT_FOUND', `unexpected ${call.url}`);
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const onOpenChange = vi.fn();
    render(
      <QueryClientProvider client={qc}>
        <ToastHost>
          <CloseStayDialog tenancyCode="TEN-CLOSE-01" tenantName="QA Tenant" open onOpenChange={onOpenChange} />
        </ToastHost>
      </QueryClientProvider>,
    );
    await userEvent.type(screen.getByLabelText('Billing cycle code'), 'CYC-2026-11');
    await userEvent.click(screen.getByRole('button', { name: 'Close stay' }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    const keys = spy.mock.calls.map(c => c[0]?.queryKey);
    expect(keys).toContainEqual(['stay-bills', 'TEN-CLOSE-01']);
    expect(keys).toContainEqual(['inspections']);
    expect(keys).toContainEqual(['deposit-settlements', 'TEN-CLOSE-01']);
  });

  it('invalidates stay bills, inspections and deposits after transferring a stay', async () => {
    signInAs('landlord');
    stubFetch(call => {
      if (call.method === 'POST' && call.url === '/v1/tenancies/TEN-TR-01/transfer') {
        return json(201, { resultId: 'TEN-TR-02', resource: 'tenancy', code: 'CREATED' });
      }
      return problem(404, 'NOT_FOUND', `unexpected ${call.url}`);
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const onOpenChange = vi.fn();
    render(
      <QueryClientProvider client={qc}>
        <ToastHost>
          <TransferStayDialog tenancyCode="TEN-TR-01" tenantName="QA Tenant" open onOpenChange={onOpenChange} />
        </ToastHost>
      </QueryClientProvider>,
    );
    await userEvent.type(screen.getByLabelText('New tenancy code'), 'TEN-TR-02');
    await userEvent.type(screen.getByLabelText('Rate code'), 'RATE-BED-STD');
    await userEvent.type(screen.getByLabelText('Destination space code'), 'U-1205-BR2-B1');
    await userEvent.type(screen.getByLabelText('Billing cycle code'), 'CYC-2026-11');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm transfer' }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    const keys = spy.mock.calls.map(c => c[0]?.queryKey);
    expect(keys).toContainEqual(['stay-bills', 'TEN-TR-01']);
    expect(keys).toContainEqual(['inspections']);
    expect(keys).toContainEqual(['deposit-settlements', 'TEN-TR-01']);
  });
});

describe('DEF-01 damage report evidence viewer', () => {
  const EV_REF = 'EV-64df8095-93fd-43d4-b6a3-51ac21366dbc';
  const REPORT = {
    reportCode: 'REPORT-QA-02-LAMP',
    unitCode: 'U-SMP-0801',
    roomCode: 'U-SMP-0801-BR1',
    spaceCode: 'U-SMP-0801-BR1-B2',
    tenancyCode: 'TEN-DEMO-02',
    assetCode: 'ASSET-U-SMP-0801-BR1-B2',
    inspectionCode: null,
    issueCategoryCode: 'CAT-ELECTRICAL',
    baselineConditionCode: null,
    description: 'Lamp flickers',
    classification: 'undetermined',
    status: 'REPORTED',
    attachmentRefs: [EV_REF],
    reportedBy: null,
    reportedAt: T,
    verifiedBy: null,
    verifiedAt: null,
    resolutionNote: null,
    resolvedBy: null,
    resolvedAt: null,
    createdAt: T,
  };

  it('loads evidence, renders preview, download link and lightbox, and revokes blob URL on unmount', async () => {
    signInAs('landlord');
    const createObjectURL = vi.fn(() => 'blob:http://localhost/evidence-1');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }));

    stubFetch(call => {
      if (call.url === '/v1/damage-reports/REPORT-QA-02-LAMP') return json(200, REPORT);
      if (call.url.startsWith('/v1/damage-reports/REPORT-QA-02-LAMP/repairs')) return json(200, page([]));
      if (call.url === `/v1/evidence/${EV_REF}`) {
        return json(200, { evidenceRef: EV_REF, mediaType: 'image/png', contentBase64: 'iVBORw0KGgo=' });
      }
      return problem(404, 'NOT_FOUND', `unexpected ${call.url}`);
    });

    const view = renderRoute('/damage-reports/REPORT-QA-02-LAMP', '/damage-reports/:reportCode', <DamageReportDetailPage />);
    const img = await screen.findByRole('img', { name: `Evidence photo ${EV_REF} for REPORT-QA-02-LAMP` });
    expect(img.getAttribute('src')).toBe('blob:http://localhost/evidence-1');
    expect(screen.getByText(EV_REF)).toBeTruthy();
    const download = screen.getByRole('link', { name: 'Download' });
    expect(download.getAttribute('download')).toBe(`${EV_REF}.png`);
    expect(download.getAttribute('href')).toBe('blob:http://localhost/evidence-1');

    await userEvent.click(screen.getByRole('button', { name: 'View full size' }));
    const dialog = await screen.findByRole('dialog', { name: `Evidence ${EV_REF}` });
    expect(within(dialog).getByRole('img', { name: `Evidence photo ${EV_REF} for REPORT-QA-02-LAMP` })).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));

    view.unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/evidence-1');
  });

  it('shows a readable notice when fetching evidence fails', async () => {
    signInAs('landlord');
    stubFetch(call => {
      if (call.url === '/v1/damage-reports/REPORT-QA-02-LAMP') return json(200, REPORT);
      if (call.url.startsWith('/v1/damage-reports/REPORT-QA-02-LAMP/repairs')) return json(200, page([]));
      if (call.url === `/v1/evidence/${EV_REF}`) return problem(404, 'NOT_FOUND', 'Evidence not found.');
      return problem(404, 'NOT_FOUND', `unexpected ${call.url}`);
    });
    renderRoute('/damage-reports/REPORT-QA-02-LAMP', '/damage-reports/:reportCode', <DamageReportDetailPage />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(EV_REF)).toBeTruthy();
  });

  it('falls back to a download message when blob image preview is blocked', async () => {
    signInAs('landlord');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:http://localhost/evidence-2'), revokeObjectURL: vi.fn() }));
    stubFetch(call => {
      if (call.url === '/v1/damage-reports/REPORT-QA-02-LAMP') return json(200, REPORT);
      if (call.url.startsWith('/v1/damage-reports/REPORT-QA-02-LAMP/repairs')) return json(200, page([]));
      if (call.url === `/v1/evidence/${EV_REF}`) {
        return json(200, { evidenceRef: EV_REF, mediaType: 'image/png', contentBase64: 'iVBORw0KGgo=' });
      }
      return problem(404, 'NOT_FOUND', `unexpected ${call.url}`);
    });
    renderRoute('/damage-reports/REPORT-QA-02-LAMP', '/damage-reports/:reportCode', <DamageReportDetailPage />);
    const img = await screen.findByRole('img', { name: `Evidence photo ${EV_REF} for REPORT-QA-02-LAMP` });
    fireEvent.error(img);
    expect(await screen.findByText('Preview unavailable; download the image to inspect it.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Download' })).toBeTruthy();
  });
});

describe('DEF-03 admin users search and filter', () => {
  const USERS = [
    { id: '00000000-0000-4000-8000-000000000001', email: 'admin@example.test', role: 'admin', status: 'active', tenantCode: null, createdAt: T },
    { id: '00000000-0000-4000-8000-000000000002', email: 'landlord@example.test', role: 'landlord', status: 'active', tenantCode: null, createdAt: T },
    { id: '00000000-0000-4000-8000-000000000003', email: 'qa.tenant@example.test', role: 'tenant', status: 'disabled', tenantCode: 'T-DEMO-02', createdAt: T },
  ];

  it('filters across search text, role and status, initializes from ?q= and clears filters', async () => {
    signInAs('admin');
    stubFetch(call => {
      if (call.url.startsWith('/v1/auth/users')) return json(200, page(USERS));
      return problem(404, 'NOT_FOUND', `unexpected ${call.url}`);
    });
    const router = createMemoryRouter([{ path: '/admin', element: <AdminAccessPage /> }], { initialEntries: ['/admin?q=qa.tenant'] });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastHost>
          <RouterProvider router={router} />
        </ToastHost>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('qa.tenant@example.test')).toBeTruthy();
    expect(screen.queryByText('admin@example.test')).toBeNull();
    expect(screen.getByText('Accounts (1 of 3)')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Manage qa.tenant@example.test' });
    expect(within(dialog).getByText('00000000-0000-4000-8000-000000000003')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    const search = screen.getByLabelText('Search users');
    await userEvent.clear(search);
    await userEvent.type(search, 'no-such-user');
    expect(await screen.findByText('No matching accounts')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('admin@example.test')).toBeTruthy();
    expect(screen.getByText('Accounts (3)')).toBeTruthy();

    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Disabled' }));
    expect(screen.getByText('qa.tenant@example.test')).toBeTruthy();
    expect(screen.queryByText('landlord@example.test')).toBeNull();
  });
});

describe('DEF-04 duplicate billing run toast', () => {
  const CYCLES = [
    { cycleCode: 'CYC-2026-10', propertyCode: 'PROP-001', periodStart: '2026-10-01', periodEnd: '2026-10-31', billingDate: '2026-10-01', dueDate: '2026-10-05', status: 'posted', createdAt: T, reversedAt: null },
  ];

  it('shows distinct toast messages for 201 posted and 200 already posted', async () => {
    signInAs('landlord');
    let postStatus = 201;
    stubFetch(call => {
      if (call.url.startsWith('/v1/properties')) return json(200, page([{ propertyCode: 'PROP-001', propertyName: 'Prop 1', addressLine: 'a', city: 'c', createdAt: T }]));
      if (call.url.startsWith('/v1/billing/cycles')) return json(200, page(CYCLES));
      if (call.method === 'POST' && call.url === '/v1/billing/runs') {
        return json(postStatus, { resultId: 'CYC-2026-10', resource: 'billing_cycle', code: 'POSTED' });
      }
      return problem(404, 'NOT_FOUND', `unexpected ${call.url}`);
    });
    renderRoute('/billing-runs', '/billing-runs', <BillingRunsPage />);
    await screen.findByText('CYC-2026-10');

    await userEvent.click(screen.getByRole('button', { name: 'Run monthly billing' }));
    await userEvent.type(screen.getByLabelText('Cycle code'), 'CYC-2026-10');
    expect(screen.getByText('This cycle is already posted; submitting again will not create duplicate bills.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Post billing run' }));
    expect(await screen.findByText('Billing run CYC-2026-10 posted.')).toBeTruthy();

    postStatus = 200;
    await userEvent.click(screen.getByRole('button', { name: 'Run monthly billing' }));
    await userEvent.type(screen.getByLabelText('Cycle code'), 'CYC-2026-10');
    await userEvent.click(screen.getByRole('button', { name: 'Post billing run' }));
    expect(await screen.findByText('Billing run CYC-2026-10 was already posted; no new bills were created.')).toBeTruthy();
  });
});

describe('DEF-05 tenant current stay summary', () => {
  it('shows the Current stay panel on /statements before the first bill is posted', async () => {
    signInAs('tenant');
    stubFetch(call => {
      if (call.url.startsWith('/v1/statements')) return json(200, page([]));
      if (call.url === '/v1/report-context') {
        return json(200, {
          tenancyCode: 'TEN-DEMO-02',
          propertyCode: 'PROP-DEMO-SMP',
          unitCode: 'U-SMP-0801',
          roomCode: 'U-SMP-0801-BR1',
          spaceCode: 'U-SMP-0801-BR1-B2',
          assetCodes: [],
          categoryCodes: ['CAT-ELECTRICAL'],
        });
      }
      return problem(404, 'NOT_FOUND', `unexpected ${call.url}`);
    });
    renderRoute('/statements', '/statements', <StatementsPage />);
    const panel = await screen.findByRole('region', { name: 'Current stay' });
    expect(within(panel).getByText('PROP-DEMO-SMP')).toBeTruthy();
    expect(within(panel).getByText('U-SMP-0801')).toBeTruthy();
    expect(within(panel).getByText('U-SMP-0801-BR1')).toBeTruthy();
    expect(within(panel).getByText('U-SMP-0801-BR1-B2')).toBeTruthy();
    expect(within(panel).getByText('TEN-DEMO-02')).toBeTruthy();
    expect(await screen.findByText('No statements yet')).toBeTruthy();
  });

  it('omits the Current stay panel silently when report-context returns 404', async () => {
    signInAs('tenant');
    stubFetch(call => {
      if (call.url.startsWith('/v1/statements')) return json(200, page([]));
      if (call.url === '/v1/report-context') return problem(404, 'NOT_FOUND', 'No active stay.');
      return problem(404, 'NOT_FOUND', `unexpected ${call.url}`);
    });
    renderRoute('/statements', '/statements', <StatementsPage />);
    expect(await screen.findByText('No statements yet')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Current stay' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
