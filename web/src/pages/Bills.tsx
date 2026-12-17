import { QueryState } from '../components/ui/Notice';
// Staff bill list (GET /v1/bills). The tabs filter by derived status, plus
// Past due (ADR0030 D12, contract 1.10.0): every bill past its due date with
// money still owed, partly paid or not, on the Asia/Manila date; the staff
// dashboard's overdue figure is this list for one property, so its link opens
// /bills?pastDue=true&propertyCode=... and the list keeps the property across
// the tabs until the reader shows every property again.
import { Link, useSearchParams } from 'react-router';

import { useBills, useProperty, type BillFilter as Status } from '../api/queries';
import { BillStatus } from '../components/BillStatus';
import { CodeText } from '../components/CodeText';
import { Button, DateText, EmptyState, Money, Panel, TabBody, Table, TabList, Tabs, Td, Th, Tr } from '../components/ui';
import { downloadCsv } from '../lib/csv';
import { formatCentavos, plural } from '../lib/format';
import { useNarrow } from '../lib/media';
import { PageHeader } from '../shell/PageHeader';

const FILTERS: { value: Status; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'pastDue', label: 'Past due, any balance' },
  { value: 'overdue', label: 'Past due, no payments' },
  { value: 'unpaid', label: 'Unpaid' },
  { value: 'partial', label: 'Partly paid' },
  { value: 'paid', label: 'Paid' },
];

export function BillsPage() {
  const [params, setParams] = useSearchParams();
  const propertyCode = params.get('propertyCode') ?? undefined;
  const status: Status = params.get('pastDue') === 'true' ? 'pastDue' : (FILTERS.find(f => f.value !== 'pastDue' && f.value === params.get('status'))?.value ?? 'all');
  const q = useBills(status, propertyCode);
  // The summary names the property the way the dashboard does; the code stands in until it loads.
  const property = useProperty(propertyCode ?? '');
  const where = property.data?.propertyName ?? propertyCode;
  const narrow = useNarrow();
  const list = [...(q.data ?? [])].sort((a, b) => Number(b.balanceCentavos > 0) - Number(a.balanceCentavos > 0) || (a.balanceCentavos > 0 ? a.dueDate.localeCompare(b.dueDate) : b.issueDate.localeCompare(a.issueDate)) || b.issueDate.localeCompare(a.issueDate) || a.billNumber.localeCompare(b.billNumber));
  const balance = list.reduce((n, b) => n + b.balanceCentavos, 0);
  const which = status === 'all' ? '' : status === 'pastDue' ? ' past their due date' : ` ${FILTERS.find(f => f.value === status)?.label.toLowerCase()}`;
  const summary = q.data ? `${plural(list.length, 'bill')}${which}${where ? ` at ${where}` : ''}, ${formatCentavos(balance)} still owed on them.` : undefined;
  /** Tab change: keep the property; Past due is its own parameter, the rest are statuses. */
  const choose = (v: string) => {
    const next: Record<string, string> = {};
    if (propertyCode) next.propertyCode = propertyCode;
    if (v === 'pastDue') next.pastDue = 'true';
    else if (v !== 'all') next.status = v;
    setParams(next);
  };
  return (
    <>
      <PageHeader
        title="Bills"
        summary={summary}
        actions={
          <>
            {propertyCode ? (
              <Link to={status === 'all' ? '/bills' : status === 'pastDue' ? '/bills?pastDue=true' : `/bills?status=${status}`} className="lt-link">
                Show every property
              </Link>
            ) : null}
            {list.length > 0 ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() =>
                  downloadCsv(
                    `lintel-bills-${status}.csv`,
                    ['Bill Number', 'Tenant', 'Tenancy', 'Kind', 'Due Date', 'Billed (PHP)', 'Balance (PHP)', 'Status'],
                    list.map(b => [
                      b.billNumber,
                      b.tenantName,
                      b.tenancyCode,
                      b.kind,
                      b.dueDate,
                      (b.billedCentavos / 100).toFixed(2),
                      (b.balanceCentavos / 100).toFixed(2),
                      b.status,
                    ]),
                  )
                }
              >
                Export CSV
              </Button>
            ) : null}
          </>
        }
      />
      {status !== 'all' || propertyCode ? <Link to="/bills" className="lt-link mb-12 inline-block">Clear filters</Link> : null}
      <p className="mb-12 text-sm text-ink-2">Past due includes partly paid bills. Past due, no payments shows overdue bills with nothing paid or applied. Bills with a balance appear first, earliest due first.</p>
      <Tabs value={status} onValueChange={choose} activationMode="manual">
        <TabList label="Filter bills by status" tabs={FILTERS} />
        {/* One panel for the active filter, so each tab controls a real element. */}
        <TabBody value={status}>
        <QueryState query={q} label="Loading bills" />
        {q.data ? (
          <Panel flush>
            {list.length === 0 ? (
              <EmptyState
                title="No bills match"
                body={status === 'all' ? 'Bills appear here after a billing cycle is posted.' : status === 'pastDue' ? 'No bill is past its due date with money still owed.' : 'Choose another status to see other bills.'}
              />
            ) : narrow ? (
              <ul aria-label="Bills">
                {list.map(b => <li key={b.billNumber} className="border-b border-concrete px-16 py-12 last:border-b-0">
                  <div className="flex items-start justify-between gap-12">
                    <Link to={`/bills/${encodeURIComponent(b.billNumber)}`} className="lt-link font-label" aria-label={`Bill ${b.billNumber} for ${b.tenantName}`}>{b.tenantName}</Link>
                    <span className="shrink-0 font-label"><span className="sr-only">Balance </span><Money centavos={b.balanceCentavos} /></span>
                  </div>
                  <div className="mt-4 flex flex-wrap justify-between gap-8 text-sm text-ink-2">
                    <span>Due <DateText date={b.dueDate} /></span><BillStatus value={b.status} plain />
                  </div>
                  <details className="mt-4 text-sm"><summary className="cursor-pointer text-beam">Bill reference and details</summary>
                    <CodeText code={b.billNumber} />
                    <p>Stay <Link to={`/stays/${encodeURIComponent(b.tenancyCode)}`} className="lt-link">{b.tenancyCode}</Link></p><p>{b.kind === 'final' ? 'Final' : 'Regular'} bill, <Money centavos={b.billedCentavos} /> billed</p>
                  </details>
                </li>)}
              </ul>
            ) : (
              <Table caption="Bills">
                <thead>
                  <tr>
                    <Th>Bill</Th>
                    <Th>Tenant</Th>
                    <Th>Kind</Th>
                    <Th>Due</Th>
                    <Th numeric>Billed</Th>
                    <Th numeric>Balance</Th>
                    <Th>Status</Th>
                  </tr>
                </thead>
                <tbody>
                  {list.map(b => (
                    <Tr key={b.billNumber} interactive>
                      <Td className="whitespace-nowrap">
                        <Link to={`/bills/${encodeURIComponent(b.billNumber)}`} className="lt-link">
                          {b.billNumber}
                        </Link>
                      </Td>
                      <Td><Link to={`/stays/${encodeURIComponent(b.tenancyCode)}`} className="lt-link">{b.tenantName}</Link><span className="mt-2 block text-sm text-ink-2 whitespace-nowrap">{b.tenancyCode}</span></Td>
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
            )}
          </Panel>
        ) : null}
        </TabBody>
      </Tabs>
    </>
  );
}
