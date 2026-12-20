import { QueryState } from '../components/ui/Notice';
import { Link, useParams } from 'react-router';
import type { ApiProblem } from '../api/client';
import { useReportContext } from '../api/damage-reports';
import { useCreditRefunds, useStatement, useStatements, useStaysCreditRefunds } from '../api/queries';
import { BillStatus } from '../components/BillStatus';
import { RefundTable } from '../components/RefundList';
import { StatementView } from '../components/StatementView';
import { DateText, EmptyState, Loading, Money, Panel, ProblemNotice, Table, Td, Th, Tr } from '../components/ui';
import { formatCentavos, formatDate, issuedMonth, plural } from '../lib/format';
import { useSession } from '../session/session';
import { PageHeader } from '../shell/PageHeader';

/** A tenant's own statements (GET /v1/statements answers a tenant with its own bills only). */
export function StatementsPage() {
  const isTenant = useSession(s => s.me?.user.role === 'tenant');
  const q = useStatements();
  const stayContext = useReportContext(isTenant);
  // Newest first: issue date, then bill number, both from the server.
  const list = [...(q.data ?? [])].sort((a, b) => b.issueDate.localeCompare(a.issueDate) || b.billNumber.localeCompare(a.billNumber));
  const open = list.filter(s => s.status !== 'paid');
  const latest = list[0];
  const stayPropertyMatch = stayContext.data ? list.find(s => s.tenancyCode === stayContext.data?.tenancyCode) : undefined;
  const stayPropertyLabel = stayContext.data
    ? stayPropertyMatch
      ? `${stayPropertyMatch.propertyName} (${stayContext.data.propertyCode})`
      : stayContext.data.propertyCode
    : '';
  // Contract 1.5.0: credit refunds of the tenant's stays that have a final statement or a refund owed, owed and paid.
  const stays = [...new Set(list.filter(s => s.kind === 'final' || s.creditRefundOwedCentavos > 0).map(s => s.tenancyCode))].sort();
  const refunds = useStaysCreditRefunds(stays);
  // Contract 1.9.0 (ADR0029 D13): name the property under each statement only when the tenant's stays span more than one.
  const manyProperties = new Set(list.map(s => s.propertyName)).size > 1;
  const summary = q.data
    ? list.length === 0
      ? undefined
      : open.length === 0
        ? 'Every statement is paid.'
        : `${plural(open.length, 'statement')} still open. The latest total due is ${formatCentavos(latest.totalDueCentavos)}, due ${formatDate(latest.dueDate)}.`
    : undefined;
  return (
    <>
      <PageHeader title="Statements" summary={summary} />
      {stayContext.data ? (
        <Panel title="Current stay" className="mb-16">
          <dl className="grid grid-cols-1 gap-12 md:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-xs text-ink-2">Property</dt>
              <dd className="text-sm font-strong text-ink">{stayPropertyLabel}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-2">Unit</dt>
              <dd className="text-sm font-strong text-ink">{stayContext.data.unitCode}</dd>
            </div>
            {stayContext.data.roomCode ? (
              <div>
                <dt className="text-xs text-ink-2">Room</dt>
                <dd className="text-sm font-strong text-ink">{stayContext.data.roomCode}</dd>
              </div>
            ) : null}
            {stayContext.data.spaceCode ? (
              <div>
                <dt className="text-xs text-ink-2">Bed space</dt>
                <dd className="text-sm font-strong text-ink">{stayContext.data.spaceCode}</dd>
              </div>
            ) : null}
            <div>
              <dt className="text-xs text-ink-2">Stay code</dt>
              <dd className="text-sm font-strong text-ink">{stayContext.data.tenancyCode}</dd>
            </div>
          </dl>
        </Panel>
      ) : null}
      <QueryState query={q} label="Loading statements" />
      {q.data ? (
        <Panel flush>
          {list.length === 0 ? (
            <EmptyState title="No statements yet" body="Your first statement appears here after the billing date of your stay." />
          ) : (
            <Table caption="Your statements">
              <thead>
                <tr>
                  <Th>Statement</Th>
                  <Th className="hidden md:table-cell">Issued</Th>
                  <Th>Due</Th>
                  <Th numeric>Total due</Th>
                  <Th className="hidden md:table-cell">Status</Th>
                </tr>
              </thead>
              <tbody>
                {list.map(s => (
                  <Tr key={s.billNumber} interactive>
                    <Td>
                      <Link to={`/statements/${encodeURIComponent(s.billNumber)}`} className="lt-link">
                        {s.kind === 'final' ? 'Final statement' : 'Statement'} issued {issuedMonth(s.issueDate)}
                      </Link>
                      <span className="mt-2 block break-all text-xs text-ink-2">{s.billNumber}</span>
                      {manyProperties ? <span className="mt-2 block text-sm text-ink-2">{s.propertyName}</span> : null}
                      <span className="mt-2 block md:hidden">
                        <BillStatus value={s.status} plain />
                      </span>
                    </Td>
                    <Td className="hidden md:table-cell">
                      <DateText date={s.issueDate} />
                    </Td>
                    <Td>
                      <DateText date={s.dueDate} />
                    </Td>
                    <Td numeric>
                      <Money centavos={s.totalDueCentavos} />
                    </Td>
                    <Td className="hidden md:table-cell">
                      <BillStatus value={s.status} plain />
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </Panel>
      ) : null}
      {refunds.data && refunds.data.length > 0 ? (
        <div className="mt-24">
          <Panel title="Credit refunds" flush>
            <p className="px-16 pt-12 pb-4 text-sm text-ink-2">Credit left after a stay's bills and deposit are settled is paid back to you. It is not part of any total due.</p>
            <RefundTable refunds={refunds.data} caption="Your credit refunds" showStay={stays.length > 1} />
          </Panel>
        </div>
      ) : null}
      {refunds.error ? (
        <div className="mt-24">
          <ProblemNotice problem={refunds.error as ApiProblem} />
        </div>
      ) : null}
    </>
  );
}

export function StatementDetailPage() {
  const { billNumber = '' } = useParams();
  const q = useStatement(billNumber);
  // Contract 1.5.0: a final statement, or one whose stay has a refund owed, reads the stay's refunds, owed and paid.
  const refundsWanted = !!q.data && (q.data.kind === 'final' || q.data.creditRefundOwedCentavos > 0);
  const refunds = useCreditRefunds(q.data?.tenancyCode ?? '', refundsWanted);
  const crumbs = [{ to: '/statements', label: 'Statements' }];
  if (q.error) {
    const problem = q.error as ApiProblem;
    return (
      <>
        <PageHeader title={problem.code === 'NOT_FOUND' ? 'Statement not found' : billNumber} crumbs={crumbs} />
        <ProblemNotice problem={problem} action={<Link to="/statements" className="lt-link">Back to statements</Link>} />
      </>
    );
  }
  if (!q.data) return <Loading label="Loading statement" />;
  return (
    <>
      <PageHeader
        title={`${q.data.kind === 'final' ? 'Final statement' : 'Statement'} issued ${issuedMonth(q.data.issueDate)}`}
        crumbs={crumbs}
        actions={
          <Link to={`/statements/${encodeURIComponent(q.data.billNumber)}/print`} className="lt-link text-sm">
            Print statement
          </Link>
        }
      />
      <StatementView s={q.data} refunds={refunds.data} />
    </>
  );
}
