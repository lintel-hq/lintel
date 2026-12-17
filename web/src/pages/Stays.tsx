import { QueryState } from '../components/ui/Notice';
// Staff Stays list and stay page (ADR0037, contract 1.17.0; FR-002).
// /stays reads GET /v1/tenancies with the published filters only (D2): the
// property choice sends propertyCode, Current sends status=active, Ended
// status=ended and All no status; every page is read in the route's order
// (D7). /stays/:tenancyCode reads GET /v1/tenancies/{id} and shows the
// Tenancy in words, the stay's bills (GET /v1/bills?tenancyId), its
// inspections (GET /v1/inspections?tenancyCode), the deposit page and the
// stay it was transferred from or to when the server names one (D4, D6).
// Nothing is computed here: no balance, no occupancy count, no history.
// ADR0038 D5 (contract 1.18.0): the stay page also shows the server's
// creditBalanceCentavos as "Unused credit", "None" at zero.
// Both screens are read-only (D1); scope is the server's, an out-of-scope
// code is its 404.
import { useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import type { ApiProblem } from '../api/client';
import { useInspections, useProperties, useStayBills, useTenancies, useTenancy, type StayFilter } from '../api/queries';
import type { Tenancy } from '../api/types';
import { BillStatus } from '../components/BillStatus';
import { SpaceLink } from '../components/SpaceLink';
import { AssignStayDialog, CloseStayDialog, TransferStayDialog } from '../components/StayDialogs';
import { Button, DateText, EmptyState, Loading, Money, Panel, ProblemNotice, RowList, Select, TabBody, Table, TabList, Tabs, Td, Th, Tr } from '../components/ui';
import { INSPECTION_KIND } from '../lib/care';
import { downloadCsv } from '../lib/csv';
import { formatDate, formatDayOf, plural } from '../lib/format';
import { useNarrow } from '../lib/media';
import { PageHeader } from '../shell/PageHeader';

const ALL = 'all';

const TABS: { value: StayFilter; label: string }[] = [
  { value: 'current', label: 'Current' },
  { value: 'ended', label: 'Ended' },
  { value: 'all', label: 'All' },
];

const STATUS: Record<Tenancy['status'], string> = { active: 'Current', ended: 'Ended', cancelled: 'Cancelled' };

/** The stay's one space leg in words: "Bed U-1205-BR1-B2", "Room U-1205-BR2", "Whole unit U-2104". */
export function spaceText(space: Tenancy['space']): string {
  if (space.kind === 'bed') return `Bed ${space.spaceCode}`;
  if (space.kind === 'room') return `Room ${space.roomCode}`;
  return `Whole unit ${space.unitCode}`;
}

/** Move-out as stored: the actual date once the stay ended, else the expected date, else open. */
function MoveOut({ t }: { t: Tenancy }) {
  if (t.moveOut) return <DateText date={t.moveOut} />;
  if (t.expectedMoveOut) {
    return (
      <span className="whitespace-nowrap">
        Expected <DateText date={t.expectedMoveOut} />
      </span>
    );
  }
  return <span className="text-ink-2">No date yet</span>;
}

const stayLink = (code: string) => `/stays/${encodeURIComponent(code)}`;

function filterFrom(params: URLSearchParams): StayFilter {
  const v = params.get('status');
  return v === 'ended' || v === 'all' ? v : 'current';
}

export function StaysPage() {
  const [params, setParams] = useSearchParams();
  const [assignOpen, setAssignOpen] = useState(false);
  const narrow = useNarrow();
  const propertyCode = params.get('propertyCode') ?? undefined;
  const filter = filterFrom(params);
  const q = useTenancies(filter, propertyCode);
  const properties = useProperties();
  const names = new Map((properties.data ?? []).map(p => [p.propertyCode, p.propertyName]));
  const where = propertyCode ? (names.get(propertyCode) ?? propertyCode) : undefined;
  const list = q.data ?? [];
  const which = filter === 'current' ? 'current ' : filter === 'ended' ? 'ended ' : '';
  const summary = q.data ? `${plural(list.length, `${which}stay`)}${where ? ` at ${where}` : ' in your properties'}.` : undefined;
  // The property column earns its place only when more than one property can appear.
  const showProperty = !propertyCode && (properties.data?.length ?? 0) > 1;
  const showStatus = filter === 'all';

  function go(next: { status?: StayFilter; propertyCode?: string }) {
    const out: Record<string, string> = {};
    if (next.propertyCode) out.propertyCode = next.propertyCode;
    if (next.status && next.status !== 'current') out.status = next.status;
    setParams(out);
  }

  const propertyOptions = [{ value: ALL, label: 'All properties' }, ...(properties.data ?? []).map(p => ({ value: p.propertyCode, label: p.propertyName }))];

  return (
    <>
      <PageHeader
        title="Stays"
        summary={summary}
        actions={
          <>
            {list.length > 0 ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() =>
                  downloadCsv(
                    `lintel-stays-${filter}.csv`,
                    ['Tenancy Code', 'Tenant', 'Property', 'Space', 'Move-in', 'Move-out', 'Status'],
                    list.map(s => [s.tenancyCode, s.tenantName, s.propertyCode, spaceText(s.space), s.moveIn, s.moveOut ?? s.expectedMoveOut ?? '', STATUS[s.status]]),
                  )
                }
              >
                Export CSV
              </Button>
            ) : null}
            <Button type="button" variant="primary" onClick={() => setAssignOpen(true)}>
              Assign tenant
            </Button>
          </>
        }
      />
      <AssignStayDialog open={assignOpen} onOpenChange={setAssignOpen} />
      <div className="mb-16 w-full md:w-[320px]">
        <Select
          label="Property"
          value={propertyCode ?? ALL}
          options={propertyOptions}
          onChange={v => go({ status: filter, propertyCode: v === ALL ? undefined : v })}
          disabled={!properties.data}
        />
      </div>
      {propertyCode || filter !== 'current' ? <Link to="/stays" className="lt-link mb-12 inline-block">Clear filters</Link> : null}
      <Tabs value={filter} onValueChange={v => go({ status: v as StayFilter, propertyCode })} activationMode="manual">
        <TabList label="Filter stays by status" tabs={TABS} />
        <TabBody value={filter}>
          <QueryState query={q} label="Loading stays" />
          {q.data ? (
            <Panel flush>
              {list.length === 0 ? (
                <EmptyState
                  title={filter === 'current' ? 'No current stays' : filter === 'ended' ? 'No ended stays' : 'No stays yet'}
                  body={
                    filter === 'ended'
                      ? 'A stay is listed here once it is closed or transferred.'
                      : 'A stay is listed here once a tenant is assigned to a space.'
                  }
                />
              ) : narrow ? (
                <RowList
                  label="Stays"
                  items={list.map(t => ({
                    key: t.tenancyCode,
                    title: (
                      <Link to={stayLink(t.tenancyCode)} className="lt-link">
                        {t.tenancyCode}
                      </Link>
                    ),
                    facts: [
                      ['Tenant', t.tenantName],
                      ...(showProperty ? ([['Property', names.get(t.propertyCode) ?? t.propertyCode]] as [string, ReactNode][]) : []),
                      ['Space', spaceText(t.space)],
                      ['Move-in', <DateText key="in" date={t.moveIn} />],
                      ['Move-out', <MoveOut key="out" t={t} />],
                      ...(showStatus ? ([['Status', STATUS[t.status]]] as [string, ReactNode][]) : []),
                    ],
                  }))}
                />
              ) : (
                <Table caption="Stays">
                  <thead>
                    <tr>
                      <Th>Stay</Th>
                      <Th>Tenant</Th>
                      {showProperty ? <Th>Property</Th> : null}
                      <Th>Space</Th>
                      <Th>Move-in</Th>
                      <Th>Move-out</Th>
                      {showStatus ? <Th>Status</Th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {list.map(t => (
                      <Tr key={t.tenancyCode} interactive>
                        <Td className="whitespace-nowrap">
                          <Link to={stayLink(t.tenancyCode)} className="lt-link">
                            {t.tenancyCode}
                          </Link>
                        </Td>
                        <Td>{t.tenantName}</Td>
                        {showProperty ? <Td>{names.get(t.propertyCode) ?? t.propertyCode}</Td> : null}
                        <Td className="whitespace-nowrap"><SpaceLink space={t.space}>{spaceText(t.space)}</SpaceLink></Td>
                        <Td>
                          <DateText date={t.moveIn} />
                        </Td>
                        <Td>
                          <MoveOut t={t} />
                        </Td>
                        {showStatus ? <Td>{STATUS[t.status]}</Td> : null}
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Panel>
          ) : null}
        </TabBody>
      </Tabs>
    </>
  );
}

/** Performed on its Asia/Manila day, or pending. */
function InspectionState({ performedAt }: { performedAt: string | null }) {
  return performedAt ? <span className="whitespace-nowrap tabular-nums">Performed {formatDayOf(performedAt)}</span> : <span className="font-label text-amber-ink">Pending</span>;
}

/** One fact of the stay; the label column is as wide as its longest label. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-2">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}

export function StayDetailPage() {
  const { tenancyCode = '' } = useParams();
  const [transferOpen, setTransferOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  const stay = useTenancy(tenancyCode);
  const ready = !!stay.data;
  const bills = useStayBills(tenancyCode, ready);
  const inspections = useInspections({ tenancyCode }, ready);
  const properties = useProperties();
  const narrow = useNarrow();
  const crumbs = [{ to: '/stays', label: 'Stays' }];

  if (stay.error) {
    const problem = stay.error as ApiProblem;
    return (
      <>
        <PageHeader title={problem.code === 'NOT_FOUND' ? 'Stay not found' : tenancyCode} crumbs={crumbs} />
        <ProblemNotice problem={problem} action={<Link to="/stays" className="lt-link">Back to stays</Link>} />
      </>
    );
  }
  if (!stay.data) return <Loading label="Loading stay" />;
  const t = stay.data;
  const property = properties.data?.find(p => p.propertyCode === t.propertyCode)?.propertyName ?? t.propertyCode;
  const space = spaceText(t.space);
  // The space keeps its code on one line (a code never breaks at its hyphens).
  const where = <span className="whitespace-nowrap">{space}</span>;
  // A date in the sentence stays on one line too ("30 Sept 2026" never breaks at 375).
  const day = (d: string) => <span className="whitespace-nowrap">{formatDate(d)}</span>;
  const summary =
    t.status === 'active' ? (
      <>
        {t.tenantName} in {where} since {day(t.moveIn)}.
      </>
    ) : t.status === 'ended' && t.moveOut ? (
      <>
        {t.tenantName} stayed in {where} from {day(t.moveIn)} to {day(t.moveOut)}.
      </>
    ) : (
      <>
        {t.tenantName}&apos;s stay in {where} was cancelled.
      </>
    );

  return (
    <>
      <PageHeader
        title={t.tenancyCode}
        crumbs={crumbs}
        summary={summary}
        actions={
          t.status === 'active' ? (
            <>
              <Button type="button" variant="secondary" onClick={() => setTransferOpen(true)}>
                Transfer stay
              </Button>
              <Button type="button" variant="danger" onClick={() => setCloseOpen(true)}>
                Close stay
              </Button>
            </>
          ) : null
        }
      />
      <TransferStayDialog tenancyCode={t.tenancyCode} tenantName={t.tenantName} open={transferOpen} onOpenChange={setTransferOpen} />
      <CloseStayDialog tenancyCode={t.tenancyCode} tenantName={t.tenantName} open={closeOpen} onOpenChange={setCloseOpen} />
      {/* Side by side from xl only: at 1024 the bill table needs the full width. */}
      <div className="grid grid-cols-1 gap-24 xl:grid-cols-12">
        <section aria-label="Stay details" className="xl:col-span-4">
          <dl className="grid grid-cols-[max-content_1fr] gap-x-24 gap-y-6 text-md">
            <Fact label="Tenant">
              {t.tenantName}
              <span className="block text-sm text-ink-2">{t.tenantCode}</span>
            </Fact>
            <Fact label="Property">{property}</Fact>
            <Fact label="Space"><SpaceLink space={t.space}>{space}</SpaceLink></Fact>
            <Fact label="Rate">{t.rateCode}</Fact>
            <Fact label="Move-in">
              <DateText date={t.moveIn} />
            </Fact>
            <Fact label={t.moveOut ? 'Move-out' : 'Expected move-out'}>
              {t.moveOut ? <DateText date={t.moveOut} /> : t.expectedMoveOut ? <DateText date={t.expectedMoveOut} /> : <span className="text-ink-2">Not set</span>}
            </Fact>
            <Fact label="Agreed deposit">
              <Money centavos={t.depositAmountCentavos} />
            </Fact>
            {/* ADR0038 D5: the stay's unused credit, always shown; "None" at zero. */}
            <Fact label="Unused credit">
              {t.creditBalanceCentavos > 0 ? (
                <>
                  <Money centavos={t.creditBalanceCentavos} />
                  <span className="block text-sm text-ink-2">Overpaid, not yet used by a bill or refunded</span>
                </>
              ) : (
                <span className="text-ink-2">None</span>
              )}
            </Fact>
            <Fact label="Status">{STATUS[t.status]}</Fact>
            {t.transferredFromTenancyCode ? (
              <Fact label="Transferred from">
                <Link to={stayLink(t.transferredFromTenancyCode)} className="lt-link">
                  {t.transferredFromTenancyCode}
                </Link>
              </Fact>
            ) : null}
            {t.transferredToTenancyCode ? (
              <Fact label="Transferred to">
                <Link to={stayLink(t.transferredToTenancyCode)} className="lt-link">
                  {t.transferredToTenancyCode}
                </Link>
              </Fact>
            ) : null}
          </dl>
          <p className="mt-16 text-md">
            <Link to={`${stayLink(t.tenancyCode)}/deposit`} className="lt-link">
              Deposit entries for this stay
            </Link>
          </p>
        </section>
        <div className="flex min-w-0 flex-col gap-24 xl:col-span-8">
          <Panel title="Bills" flush>
            {bills.isPending ? <Loading label="Loading bills" /> : null}
            {bills.error ? (
              <div className="p-16">
                <ProblemNotice problem={bills.error as ApiProblem} />
              </div>
            ) : null}
            {bills.data && bills.data.length === 0 ? <EmptyState title="No bills yet" body="Bills for this stay appear here after a billing cycle is posted." /> : null}
            {bills.data && bills.data.length > 0 ? (
              narrow ? (
                <RowList
                  label={`Bills of ${t.tenancyCode}`}
                  items={bills.data.map(b => ({
                    key: b.billNumber,
                    title: (
                      <Link to={`/bills/${encodeURIComponent(b.billNumber)}`} className="lt-link break-all">
                        {b.billNumber}
                      </Link>
                    ),
                    facts: [
                      ['Kind', b.kind === 'final' ? 'Final' : 'Regular'],
                      ['Due', <DateText key="due" date={b.dueDate} />],
                      ['Balance', <Money key="balance" centavos={b.balanceCentavos} />],
                      ['Status', <BillStatus key="status" value={b.status} plain />],
                    ],
                  }))}
                />
              ) : (
                <Table caption={`Bills of ${t.tenancyCode}`}>
                  <thead>
                    <tr>
                      <Th>Bill</Th>
                      <Th>Kind</Th>
                      <Th>Due</Th>
                      <Th numeric>Billed</Th>
                      <Th numeric>Balance</Th>
                      <Th>Status</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {bills.data.map(b => (
                      <Tr key={b.billNumber} interactive>
                        <Td className="whitespace-nowrap">
                          <Link to={`/bills/${encodeURIComponent(b.billNumber)}`} className="lt-link">
                            {b.billNumber}
                          </Link>
                        </Td>
                        <Td>{b.kind === 'final' ? 'Final' : 'Regular'}</Td>
                        <Td>
                          <DateText date={b.dueDate} />
                        </Td>
                        <Td numeric>
                          <Money centavos={b.billedCentavos} />
                        </Td>
                        <Td numeric>
                          <Money centavos={b.balanceCentavos} />
                        </Td>
                        <Td>
                          <BillStatus value={b.status} plain />
                        </Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )
            ) : null}
          </Panel>
          <Panel title="Inspections" flush>
            {inspections.isPending ? <Loading label="Loading inspections" /> : null}
            {inspections.error ? (
              <div className="p-16">
                <ProblemNotice problem={inspections.error as ApiProblem} />
              </div>
            ) : null}
            {inspections.data && inspections.data.length === 0 ? (
              <EmptyState title="No inspections yet" body="A move-in inspection is added when a stay is assigned and a move-out inspection when it ends." />
            ) : null}
            {inspections.data && inspections.data.length > 0 ? (
              narrow ? (
                <RowList
                  label={`Inspections of ${t.tenancyCode}`}
                  items={inspections.data.map(i => ({
                    key: i.inspectionCode,
                    title: (
                      <Link to={`/inspections/${encodeURIComponent(i.inspectionCode)}`} className="lt-link">
                        {i.inspectionCode}
                      </Link>
                    ),
                    facts: [
                      ['Kind', INSPECTION_KIND[i.kind]],
                      ['Status', <InspectionState key="status" performedAt={i.performedAt} />],
                    ],
                  }))}
                />
              ) : (
                <Table caption={`Inspections of ${t.tenancyCode}`}>
                  <thead>
                    <tr>
                      <Th>Inspection</Th>
                      <Th>Kind</Th>
                      <Th>Status</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {inspections.data.map(i => (
                      <Tr key={i.inspectionCode} interactive>
                        <Td className="whitespace-nowrap">
                          <Link to={`/inspections/${encodeURIComponent(i.inspectionCode)}`} className="lt-link">
                            {i.inspectionCode}
                          </Link>
                        </Td>
                        <Td>{INSPECTION_KIND[i.kind]}</Td>
                        <Td>
                          <InspectionState performedAt={i.performedAt} />
                        </Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )
            ) : null}
          </Panel>
        </div>
      </div>
    </>
  );
}
