import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { api, newIdempotencyKey, type ApiProblem } from '../api/client';
import { useProperties } from '../api/queries';
import type { Schemas } from '../api/types';
import { Button, DateText, Dialog, DialogContent, EmptyState, Form, Loading, Panel, ProblemNotice, Select, Table, Td, TextField, Th, Tr, useToasts } from '../components/ui';
import { downloadCsv } from '../lib/csv';
import { formatDateTime } from '../lib/format';
import { PageHeader } from '../shell/PageHeader';

type BillingCycle = Schemas['BillingCycle'];

function cycleStatusLabel(c: BillingCycle): string {
  if (c.reversedAt) return 'Reversed';
  return c.status === 'posted' ? 'Posted' : 'Open';
}

export function BillingRunsPage() {
  const qc = useQueryClient();
  const properties = useProperties();
  const [propertyCode, setPropertyCode] = useState('');
  const [runOpen, setRunOpen] = useState(false);
  const [reverseTarget, setReverseTarget] = useState<BillingCycle | null>(null);
  const [cycleCode, setCycleCode] = useState('');
  const [reverseReason, setReverseReason] = useState('');
  const [error, setError] = useState('');
  const runKey = useRef(newIdempotencyKey());
  const revKey = useRef(newIdempotencyKey());

  const cyclesQuery = useQuery<Schemas['BillingCyclePage'], ApiProblem>({
    queryKey: ['billing-cycles', propertyCode],
    queryFn: () => api.get('/v1/billing/cycles', 'BillingCyclePage', { page: 1, limit: 100, ...(propertyCode ? { propertyCode } : {}) }),
  });

  const postRun = useMutation<Schemas['MutationResult'], ApiProblem, { cycleCode: string }>({
    mutationFn: body => api.post('/v1/billing/runs', 'MutationResult', body, runKey.current),
    onSuccess: async (_res, vars) => {
      runKey.current = newIdempotencyKey();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['billing-cycles'] }),
        qc.invalidateQueries({ queryKey: ['bills'] }),
        qc.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
      useToasts.getState().push(`Billing run ${vars.cycleCode} posted.`);
      setCycleCode('');
      setRunOpen(false);
    },
  });

  const reverseRun = useMutation<Schemas['MutationResult'], ApiProblem, { cycleCode: string; reason: string }>({
    mutationFn: ({ cycleCode: code, reason }) =>
      api.post(`/v1/billing/runs/${encodeURIComponent(code)}/reversal`, 'MutationResult', { reason }, revKey.current),
    onSuccess: async (_res, vars) => {
      revKey.current = newIdempotencyKey();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['billing-cycles'] }),
        qc.invalidateQueries({ queryKey: ['bills'] }),
        qc.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
      useToasts.getState().push(`Billing run ${vars.cycleCode} reversed.`);
      setReverseReason('');
      setReverseTarget(null);
    },
  });

  const cycles = cyclesQuery.data?.items ?? [];

  function submitRun(event: FormEvent) {
    event.preventDefault();
    if (!cycleCode.trim()) {
      setError('Enter the cycle code to post.');
      return;
    }
    setError('');
    postRun.mutate({ cycleCode: cycleCode.trim() });
  }

  function submitReverse(event: FormEvent) {
    event.preventDefault();
    if (!reverseTarget) return;
    if (!reverseReason.trim()) {
      setError('Enter a reason for reversing this billing run.');
      return;
    }
    setError('');
    reverseRun.mutate({ cycleCode: reverseTarget.cycleCode, reason: reverseReason.trim() });
  }

  const propertyOptions = [
    { value: '', label: 'All properties' },
    ...(properties.data ?? []).map(p => ({ value: p.propertyCode, label: p.propertyName })),
  ];

  return (
    <>
      <PageHeader
        title="Billing runs"
        summary="Post monthly billing cycles for active stays or reverse a posted run before money is applied."
        actions={
          <>
            {cycles.length > 0 ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() =>
                  downloadCsv(
                    'lintel-billing-runs.csv',
                    ['Cycle Code', 'Property', 'Period Start', 'Period End', 'Billing Date', 'Due Date', 'Status', 'Reversed At'],
                    cycles.map(c => [c.cycleCode, c.propertyCode, c.periodStart, c.periodEnd, c.billingDate, c.dueDate, cycleStatusLabel(c), c.reversedAt ?? '']),
                  )
                }
              >
                Export CSV
              </Button>
            ) : null}
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                setError('');
                postRun.reset();
                runKey.current = newIdempotencyKey();
                setRunOpen(true);
              }}
            >
              Run monthly billing
            </Button>
          </>
        }
      />

      {properties.data && properties.data.length > 1 ? (
        <div className="mb-16 w-full md:w-[320px]">
          <Select label="Property" value={propertyCode} options={propertyOptions} onChange={setPropertyCode} fullWidth />
        </div>
      ) : null}

      {cyclesQuery.error ? <ProblemNotice problem={cyclesQuery.error} /> : null}
      {cyclesQuery.isPending ? <Loading label="Loading billing cycles" /> : null}

      {cyclesQuery.data ? (
        <Panel title="Billing cycles" flush>
          {cycles.length === 0 ? (
            <EmptyState title="No billing cycles found" body="Billing cycles for your properties will appear here." />
          ) : (
            <Table caption="Billing cycles">
              <thead>
                <tr>
                  <Th>Cycle</Th>
                  <Th>Property</Th>
                  <Th>Period</Th>
                  <Th>Billing date</Th>
                  <Th>Due date</Th>
                  <Th>Status</Th>
                  <Th numeric>Action</Th>
                </tr>
              </thead>
              <tbody>
                {cycles.map(c => {
                  const statusLabel = cycleStatusLabel(c);
                  return (
                    <Tr key={c.cycleCode} interactive>
                      <Td className="font-strong">{c.cycleCode}</Td>
                      <Td>{c.propertyCode}</Td>
                      <Td className="whitespace-nowrap">
                        <DateText date={c.periodStart} /> to <DateText date={c.periodEnd} />
                      </Td>
                      <Td className="whitespace-nowrap">
                        <DateText date={c.billingDate} />
                      </Td>
                      <Td className="whitespace-nowrap">
                        <DateText date={c.dueDate} />
                      </Td>
                      <Td>
                        <span className={c.reversedAt ? 'font-label text-danger' : c.status === 'posted' ? 'font-label text-sage-ink' : 'text-ink-2'}>
                          {statusLabel}
                        </span>
                        {c.reversedAt ? <span className="block text-xs text-ink-2">{formatDateTime(c.reversedAt)}</span> : null}
                      </Td>
                      <Td numeric>
                        {c.status === 'open' ? (
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => {
                              setCycleCode(c.cycleCode);
                              setError('');
                              postRun.reset();
                              runKey.current = newIdempotencyKey();
                              setRunOpen(true);
                            }}
                          >
                            Post run
                          </Button>
                        ) : !c.reversedAt ? (
                          <Button
                            type="button"
                            variant="quiet"
                            onClick={() => {
                              setError('');
                              setReverseReason('');
                              reverseRun.reset();
                              revKey.current = newIdempotencyKey();
                              setReverseTarget(c);
                            }}
                          >
                            Reverse
                          </Button>
                        ) : (
                          <span className="text-xs text-ink-2">Reversed</span>
                        )}
                      </Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Panel>
      ) : null}

      <Dialog open={runOpen} onOpenChange={setRunOpen}>
        {runOpen ? (
          <DialogContent title="Run monthly billing" description="Post regular bills for all active stays in the selected open cycle.">
            <Form onSubmit={submitRun} className="flex flex-col gap-16" noValidate>
              {postRun.error ? <ProblemNotice problem={postRun.error} /> : null}
              {error ? <p role="alert" className="text-sm font-strong text-danger">{error}</p> : null}
              <TextField label="Cycle code" placeholder="e.g. CYC-2026-10" required value={cycleCode} onChange={e => setCycleCode(e.target.value)} />
              <div className="flex justify-end gap-8 pt-8">
                <Button type="button" variant="secondary" onClick={() => setRunOpen(false)}>Cancel</Button>
                <Button type="submit" variant="primary" loading={postRun.isPending} loadingLabel="Posting run">Post billing run</Button>
              </div>
            </Form>
          </DialogContent>
        ) : null}
      </Dialog>

      <Dialog open={!!reverseTarget} onOpenChange={open => { if (!open) setReverseTarget(null); }}>
        {reverseTarget ? (
          <DialogContent title={`Reverse ${reverseTarget.cycleCode}`} description="Appends negating adjustment lines for every regular bill in this run.">
            <Form onSubmit={submitReverse} className="flex flex-col gap-16" noValidate>
              {reverseRun.error ? <ProblemNotice problem={reverseRun.error} /> : null}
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
                <Button type="submit" variant="danger" loading={reverseRun.isPending} loadingLabel="Reversing">Confirm reversal</Button>
              </div>
            </Form>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
