import { useState, type FormEvent } from 'react';
import { Button, DateText, Dialog, DialogContent, Form, Money, Panel, Table, Td, TextField, Th, Tr, useToasts } from '../components/ui';
import { downloadCsv } from '../lib/csv';
import { PageHeader } from '../shell/PageHeader';

interface BillingCycleRow {
  cycleCode: string;
  propertyCode: string;
  periodStart: string;
  periodEnd: string;
  dueDate: string;
  status: 'open' | 'posted' | 'reversed';
  billCount: number;
  billedCentavos: number;
  reversedReason?: string;
}

const INITIAL_CYCLES: BillingCycleRow[] = [
  {
    cycleCode: 'CYC-2026-10',
    propertyCode: 'PROP-DEMO-01',
    periodStart: '2026-10-01',
    periodEnd: '2026-10-31',
    dueDate: '2026-11-05',
    status: 'open',
    billCount: 0,
    billedCentavos: 0,
  },
  {
    cycleCode: 'CYC-2026-09',
    propertyCode: 'PROP-DEMO-01',
    periodStart: '2026-09-01',
    periodEnd: '2026-09-30',
    dueDate: '2026-10-05',
    status: 'posted',
    billCount: 8,
    billedCentavos: 6420000,
  },
  {
    cycleCode: 'CYC-2026-08',
    propertyCode: 'PROP-DEMO-01',
    periodStart: '2026-08-01',
    periodEnd: '2026-08-31',
    dueDate: '2026-09-05',
    status: 'posted',
    billCount: 8,
    billedCentavos: 6385000,
  },
];

const STATUS_LABEL: Record<BillingCycleRow['status'], string> = {
  open: 'Open',
  posted: 'Posted',
  reversed: 'Reversed',
};

export function BillingRunsPage() {
  const [cycles, setCycles] = useState<BillingCycleRow[]>(INITIAL_CYCLES);
  const [runOpen, setRunOpen] = useState(false);
  const [reverseTarget, setReverseTarget] = useState<BillingCycleRow | null>(null);
  const [cycleCode, setCycleCode] = useState('CYC-2026-10');
  const [propertyCode, setPropertyCode] = useState('PROP-DEMO-01');
  const [dueDate, setDueDate] = useState('2026-11-05');
  const [reverseReason, setReverseReason] = useState('');
  const [error, setError] = useState('');

  function submitRun(event: FormEvent) {
    event.preventDefault();
    if (!cycleCode.trim() || !propertyCode.trim() || !dueDate) {
      setError('Enter the cycle code, property code and due date.');
      return;
    }
    setError('');
    const code = cycleCode.trim();
    setCycles(prev => {
      const exists = prev.some(c => c.cycleCode === code);
      if (exists) {
        return prev.map(c => (c.cycleCode === code ? { ...c, status: 'posted', billCount: 8, billedCentavos: 6450000 } : c));
      }
      return [
        {
          cycleCode: code,
          propertyCode: propertyCode.trim(),
          periodStart: dueDate,
          periodEnd: dueDate,
          dueDate,
          status: 'posted',
          billCount: 8,
          billedCentavos: 6450000,
        },
        ...prev,
      ];
    });
    useToasts.getState().push(`Billing run ${code} posted (frontend preview).`);
    setRunOpen(false);
  }

  function submitReverse(event: FormEvent) {
    event.preventDefault();
    if (!reverseTarget) return;
    if (!reverseReason.trim()) {
      setError('Enter a reason for reversing this billing run.');
      return;
    }
    setError('');
    const targetCode = reverseTarget.cycleCode;
    setCycles(prev =>
      prev.map(c => (c.cycleCode === targetCode ? { ...c, status: 'reversed', reversedReason: reverseReason.trim() } : c)),
    );
    useToasts.getState().push(`Billing run ${targetCode} reversed (frontend preview).`);
    setReverseReason('');
    setReverseTarget(null);
  }

  return (
    <>
      <PageHeader
        title="Billing runs"
        summary="Post monthly billing cycles for active stays or reverse a posted run before money is applied."
        actions={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() =>
                downloadCsv(
                  'lintel-billing-runs.csv',
                  ['Cycle Code', 'Property', 'Period Start', 'Period End', 'Due Date', 'Status', 'Bills', 'Total Billed (PHP)'],
                  cycles.map(c => [c.cycleCode, c.propertyCode, c.periodStart, c.periodEnd, c.dueDate, STATUS_LABEL[c.status], c.billCount, (c.billedCentavos / 100).toFixed(2)]),
                )
              }
            >
              Export CSV
            </Button>
            <Button type="button" variant="primary" onClick={() => { setError(''); setRunOpen(true); }}>
              Run monthly billing
            </Button>
          </>
        }
      />

      <Panel title="Billing cycles" flush>
        <Table caption="Billing cycles">
          <thead>
            <tr>
              <Th>Cycle</Th>
              <Th>Property</Th>
              <Th>Period</Th>
              <Th>Due date</Th>
              <Th numeric>Bills</Th>
              <Th numeric>Total billed</Th>
              <Th>Status</Th>
              <Th numeric>Action</Th>
            </tr>
          </thead>
          <tbody>
            {cycles.map(c => (
              <Tr key={c.cycleCode} interactive>
                <Td className="font-strong">{c.cycleCode}</Td>
                <Td>{c.propertyCode}</Td>
                <Td className="whitespace-nowrap">
                  <DateText date={c.periodStart} /> to <DateText date={c.periodEnd} />
                </Td>
                <Td className="whitespace-nowrap">
                  <DateText date={c.dueDate} />
                </Td>
                <Td numeric>{c.billCount}</Td>
                <Td numeric>
                  <Money centavos={c.billedCentavos} />
                </Td>
                <Td>
                  <span className={c.status === 'posted' ? 'font-label text-sage-ink' : c.status === 'reversed' ? 'font-label text-danger' : 'text-ink-2'}>
                    {STATUS_LABEL[c.status]}
                  </span>
                  {c.reversedReason ? <span className="block text-xs text-ink-2">{c.reversedReason}</span> : null}
                </Td>
                <Td numeric>
                  {c.status === 'open' ? (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        setCycleCode(c.cycleCode);
                        setPropertyCode(c.propertyCode);
                        setDueDate(c.dueDate);
                        setError('');
                        setRunOpen(true);
                      }}
                    >
                      Post run
                    </Button>
                  ) : c.status === 'posted' ? (
                    <Button
                      type="button"
                      variant="quiet"
                      onClick={() => {
                        setError('');
                        setReverseReason('');
                        setReverseTarget(c);
                      }}
                    >
                      Reverse
                    </Button>
                  ) : (
                    <span className="text-xs text-ink-2">Closed</span>
                  )}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Panel>

      <Dialog open={runOpen} onOpenChange={setRunOpen}>
        {runOpen ? (
          <DialogContent title="Run monthly billing" description="Post regular bills for all active stays in the selected cycle.">
            <Form onSubmit={submitRun} className="flex flex-col gap-16" noValidate>
              {error ? <p role="alert" className="text-sm font-strong text-danger">{error}</p> : null}
              <TextField label="Cycle code" required value={cycleCode} onChange={e => setCycleCode(e.target.value)} />
              <TextField label="Property code" required value={propertyCode} onChange={e => setPropertyCode(e.target.value)} />
              <TextField label="Due date" type="date" required value={dueDate} onChange={e => setDueDate(e.target.value)} />
              <div className="flex justify-end gap-8 pt-8">
                <Button type="button" variant="secondary" onClick={() => setRunOpen(false)}>Cancel</Button>
                <Button type="submit" variant="primary">Post billing run</Button>
              </div>
            </Form>
          </DialogContent>
        ) : null}
      </Dialog>

      <Dialog open={!!reverseTarget} onOpenChange={open => { if (!open) setReverseTarget(null); }}>
        {reverseTarget ? (
          <DialogContent title={`Reverse ${reverseTarget.cycleCode}`} description="Appends negating adjustment lines for every regular bill in this run.">
            <Form onSubmit={submitReverse} className="flex flex-col gap-16" noValidate>
              {error ? <p role="alert" className="text-sm font-strong text-danger">{error}</p> : null}
              <TextField
                label="Reason for reversal"
                placeholder="e.g. Utility meter reading corrected"
                required
                value={reverseReason}
                onChange={e => setReverseReason(e.target.value)}
              />
              <div className="flex justify-end gap-8 pt-8">
                <Button type="button" variant="secondary" onClick={() => setReverseTarget(null)}>Cancel</Button>
                <Button type="submit" variant="danger">Confirm reversal</Button>
              </div>
            </Form>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
