import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { api, newIdempotencyKey, type ApiProblem } from '../api/client';
import { ledgerKeys } from '../api/queries';
import type { Schemas } from '../api/types';
import { Button, Checkbox, Dialog, DialogContent, Form, ProblemNotice, Select, TextField, useToasts } from './ui';

type SpaceKind = 'bed' | 'room' | 'unit';

function buildSpaceRef(kind: SpaceKind, code: string): Schemas['SpaceRef'] {
  if (kind === 'bed') return { kind: 'bed', spaceCode: code };
  if (kind === 'room') return { kind: 'room', roomCode: code };
  return { kind: 'unit', unitCode: code };
}

export function AssignStayDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const qc = useQueryClient();
  const keyRef = useRef(newIdempotencyKey());
  const tenantKeyRef = useRef(newIdempotencyKey());
  const [registerNewTenant, setRegisterNewTenant] = useState(false);
  const [fullName, setFullName] = useState('');
  const [registrationPropertyCode, setRegistrationPropertyCode] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [tenancyCode, setTenancyCode] = useState('');
  const [tenantCode, setTenantCode] = useState('');
  const [rateCode, setRateCode] = useState('');
  const [spaceKind, setSpaceKind] = useState<SpaceKind>('bed');
  const [spaceCode, setSpaceCode] = useState('');
  const [moveIn, setMoveIn] = useState(() => new Date().toISOString().slice(0, 10));
  const [expectedMoveOut, setExpectedMoveOut] = useState('');
  const [depositPesos, setDepositPesos] = useState('0');
  const [error, setError] = useState('');

  const create = useMutation<Schemas['MutationResult'], ApiProblem, { tenant?: Schemas['CreateTenant']; tenancy: Schemas['CreateTenancy'] }>({
    mutationFn: async ({ tenant, tenancy }) => {
      if (tenant) {
        await api.post('/v1/tenants', 'MutationResult', tenant, tenantKeyRef.current);
      }
      return api.post('/v1/tenancies', 'MutationResult', tenancy, keyRef.current);
    },
    onSuccess: async () => {
      keyRef.current = newIdempotencyKey();
      tenantKeyRef.current = newIdempotencyKey();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['tenancies'] }),
        qc.invalidateQueries({ queryKey: ['inspections'] }),
        qc.invalidateQueries({ queryKey: ['occupancy'] }),
        qc.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
      useToasts.getState().push(`Stay ${tenancyCode.trim()} assigned.`);
      setRegisterNewTenant(false);
      setFullName('');
      setRegistrationPropertyCode('');
      setContactEmail('');
      setContactPhone('');
      setTenancyCode('');
      setTenantCode('');
      setRateCode('');
      setSpaceCode('');
      setExpectedMoveOut('');
      setDepositPesos('0');
      onOpenChange(false);
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const deposit = Math.round(Number(depositPesos || '0') * 100);
    if (!tenancyCode.trim() || !tenantCode.trim() || !rateCode.trim() || !spaceCode.trim() || !moveIn || !Number.isFinite(deposit) || deposit < 0) {
      setError('Enter tenancy code, tenant code, rate code, space code, move-in date and a valid deposit.');
      return;
    }
    if (registerNewTenant && (!fullName.trim() || !registrationPropertyCode.trim())) {
      setError('Enter the new tenant full name and registration property code.');
      return;
    }
    setError('');
    create.mutate({
      ...(registerNewTenant
        ? {
            tenant: {
              tenantCode: tenantCode.trim(),
              registrationPropertyCode: registrationPropertyCode.trim(),
              fullName: fullName.trim(),
              ...(contactEmail.trim() ? { contactEmail: contactEmail.trim() } : {}),
              ...(contactPhone.trim() ? { contactPhone: contactPhone.trim() } : {}),
            },
          }
        : {}),
      tenancy: {
        tenancyCode: tenancyCode.trim(),
        tenantCode: tenantCode.trim(),
        rateCode: rateCode.trim(),
        space: buildSpaceRef(spaceKind, spaceCode.trim()),
        moveIn,
        ...(expectedMoveOut ? { expectedMoveOut } : {}),
        depositAmountCentavos: deposit,
        currency: 'PHP',
      },
    });
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) { create.reset(); keyRef.current = newIdempotencyKey(); tenantKeyRef.current = newIdempotencyKey(); } onOpenChange(v); }}>
      {open ? (
        <DialogContent title="Assign new tenant" description="Create a new stay for a bed, room or whole unit.">
          <Form onSubmit={submit} className="flex flex-col gap-14" noValidate>
            {create.error ? <ProblemNotice problem={create.error} /> : null}
            {error ? <p role="alert" className="text-sm font-strong text-danger">{error}</p> : null}
            <Checkbox
              label="Register a new tenant record first (POST /v1/tenants)"
              checked={registerNewTenant}
              onChange={setRegisterNewTenant}
            />
            {registerNewTenant ? (
              <div className="flex flex-col gap-12 rounded-control border border-concrete/70 bg-plaster/45 p-12">
                <TextField label="Tenant full name" required value={fullName} onChange={e => setFullName(e.target.value)} />
                <TextField label="Registration property code" placeholder="e.g. PROP-001" required value={registrationPropertyCode} onChange={e => setRegistrationPropertyCode(e.target.value)} />
                <TextField label="Contact email (optional)" type="email" value={contactEmail} onChange={e => setContactEmail(e.target.value)} />
                <TextField label="Contact phone (optional)" value={contactPhone} onChange={e => setContactPhone(e.target.value)} />
              </div>
            ) : null}
            <TextField label="Tenancy code" placeholder="e.g. TEN-1205-10" required value={tenancyCode} onChange={e => setTenancyCode(e.target.value)} />
            <TextField label="Tenant code" placeholder="e.g. T-0001" required value={tenantCode} onChange={e => setTenantCode(e.target.value)} />
            <TextField label="Rate code" placeholder="e.g. RATE-BED-STD" required value={rateCode} onChange={e => setRateCode(e.target.value)} />
            <Select
              label="Space grain"
              value={spaceKind}
              options={[
                { value: 'bed', label: 'Bed space' },
                { value: 'room', label: 'Room' },
                { value: 'unit', label: 'Whole unit' },
              ]}
              onChange={v => setSpaceKind(v as SpaceKind)}
              fullWidth
            />
            <TextField label="Space code" placeholder="e.g. U-1205-BR1-B2" required value={spaceCode} onChange={e => setSpaceCode(e.target.value)} />
            <TextField label="Move-in date" type="date" required value={moveIn} onChange={e => setMoveIn(e.target.value)} />
            <TextField label="Expected move-out (optional)" type="date" value={expectedMoveOut} onChange={e => setExpectedMoveOut(e.target.value)} />
            <TextField label="Agreed deposit (PHP)" type="number" min="0" step="0.01" required value={depositPesos} onChange={e => setDepositPesos(e.target.value)} />
            <div className="flex justify-end gap-8 pt-8">
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" variant="primary" loading={create.isPending} loadingLabel="Assigning">Assign tenant</Button>
            </div>
          </Form>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

export function TransferStayDialog({ tenancyCode, tenantName, open, onOpenChange }: { tenancyCode: string; tenantName: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const qc = useQueryClient();
  const keyRef = useRef(newIdempotencyKey());
  const [newTenancyCode, setNewTenancyCode] = useState('');
  const [rateCode, setRateCode] = useState('');
  const [spaceKind, setSpaceKind] = useState<SpaceKind>('bed');
  const [newSpace, setNewSpace] = useState('');
  const [transferDate, setTransferDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [billingCycleCode, setBillingCycleCode] = useState('');
  const [depositPesos, setDepositPesos] = useState('0');
  const [error, setError] = useState('');

  const transfer = useMutation<Schemas['MutationResult'], ApiProblem, Schemas['TransferTenancy']>({
    mutationFn: body => api.post(`/v1/tenancies/${encodeURIComponent(tenancyCode)}/transfer`, 'MutationResult', body, keyRef.current),
    onSuccess: async () => {
      keyRef.current = newIdempotencyKey();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['tenancies'] }),
        qc.invalidateQueries({ queryKey: ledgerKeys.tenancy(tenancyCode) }),
        qc.invalidateQueries({ queryKey: ledgerKeys.stayBills(tenancyCode) }),
        qc.invalidateQueries({ queryKey: ledgerKeys.deposits(tenancyCode) }),
        qc.invalidateQueries({ queryKey: ['bills'] }),
        qc.invalidateQueries({ queryKey: ['inspections'] }),
        qc.invalidateQueries({ queryKey: ['occupancy'] }),
        qc.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
      useToasts.getState().push(`Transferred ${tenantName} to ${newTenancyCode.trim()}.`);
      setNewTenancyCode('');
      setRateCode('');
      setNewSpace('');
      setBillingCycleCode('');
      setDepositPesos('0');
      onOpenChange(false);
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const deposit = Math.round(Number(depositPesos || '0') * 100);
    if (!newTenancyCode.trim() || !rateCode.trim() || !newSpace.trim() || !transferDate || !billingCycleCode.trim() || !Number.isFinite(deposit) || deposit < 0) {
      setError('Enter the new tenancy code, rate code, destination space code, transfer date, billing cycle code and deposit.');
      return;
    }
    setError('');
    transfer.mutate({
      tenancyCode: newTenancyCode.trim(),
      rateCode: rateCode.trim(),
      space: buildSpaceRef(spaceKind, newSpace.trim()),
      transferDate,
      depositAmountCentavos: deposit,
      currency: 'PHP',
      billingCycleCode: billingCycleCode.trim(),
    });
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) { transfer.reset(); keyRef.current = newIdempotencyKey(); } onOpenChange(v); }}>
      {open ? (
        <DialogContent title="Transfer stay" description={`Move ${tenantName} (${tenancyCode}) to another room or bed.`}>
          <Form onSubmit={submit} className="flex flex-col gap-14" noValidate>
            {transfer.error ? <ProblemNotice problem={transfer.error} /> : null}
            {error ? <p role="alert" className="text-sm font-strong text-danger">{error}</p> : null}
            <TextField label="New tenancy code" placeholder={`e.g. ${tenancyCode}-T`} required value={newTenancyCode} onChange={e => setNewTenancyCode(e.target.value)} />
            <TextField label="Rate code" placeholder="e.g. RATE-BED-STD" required value={rateCode} onChange={e => setRateCode(e.target.value)} />
            <Select
              label="Destination space grain"
              value={spaceKind}
              options={[
                { value: 'bed', label: 'Bed space' },
                { value: 'room', label: 'Room' },
                { value: 'unit', label: 'Whole unit' },
              ]}
              onChange={v => setSpaceKind(v as SpaceKind)}
              fullWidth
            />
            <TextField label="Destination space code" placeholder="e.g. U-1205-BR2-B1" required value={newSpace} onChange={e => setNewSpace(e.target.value)} />
            <TextField label="Transfer date" type="date" required value={transferDate} onChange={e => setTransferDate(e.target.value)} />
            <TextField label="Billing cycle code" placeholder="e.g. CYC-2026-10" required value={billingCycleCode} onChange={e => setBillingCycleCode(e.target.value)} />
            <TextField label="Deposit (PHP)" type="number" min="0" step="0.01" required value={depositPesos} onChange={e => setDepositPesos(e.target.value)} />
            <div className="flex justify-end gap-8 pt-8">
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" variant="primary" loading={transfer.isPending} loadingLabel="Transferring">Confirm transfer</Button>
            </div>
          </Form>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

export function CloseStayDialog({ tenancyCode, tenantName, open, onOpenChange }: { tenancyCode: string; tenantName: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const qc = useQueryClient();
  const keyRef = useRef(newIdempotencyKey());
  const [moveOutDate, setMoveOutDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [billingCycleCode, setBillingCycleCode] = useState('');
  const [error, setError] = useState('');

  const closeStay = useMutation<Schemas['MutationResult'], ApiProblem, Schemas['CloseTenancy']>({
    mutationFn: body => api.post(`/v1/tenancies/${encodeURIComponent(tenancyCode)}/close`, 'MutationResult', body, keyRef.current),
    onSuccess: async () => {
      keyRef.current = newIdempotencyKey();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['tenancies'] }),
        qc.invalidateQueries({ queryKey: ledgerKeys.tenancy(tenancyCode) }),
        qc.invalidateQueries({ queryKey: ledgerKeys.stayBills(tenancyCode) }),
        qc.invalidateQueries({ queryKey: ledgerKeys.deposits(tenancyCode) }),
        qc.invalidateQueries({ queryKey: ['bills'] }),
        qc.invalidateQueries({ queryKey: ['inspections'] }),
        qc.invalidateQueries({ queryKey: ['occupancy'] }),
        qc.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
      useToasts.getState().push(`Stay ${tenancyCode} closed.`);
      setBillingCycleCode('');
      onOpenChange(false);
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!moveOutDate || !billingCycleCode.trim()) {
      setError('Enter the move-out date and billing cycle code.');
      return;
    }
    setError('');
    closeStay.mutate({ moveOut: moveOutDate, billingCycleCode: billingCycleCode.trim() });
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) { closeStay.reset(); keyRef.current = newIdempotencyKey(); } onOpenChange(v); }}>
      {open ? (
        <DialogContent title="Close stay (move-out)" description={`End ${tenantName}'s active stay (${tenancyCode}).`}>
          <Form onSubmit={submit} className="flex flex-col gap-14" noValidate>
            {closeStay.error ? <ProblemNotice problem={closeStay.error} /> : null}
            {error ? <p role="alert" className="text-sm font-strong text-danger">{error}</p> : null}
            <TextField label="Move-out date" type="date" required value={moveOutDate} onChange={e => setMoveOutDate(e.target.value)} />
            <TextField label="Billing cycle code" placeholder="e.g. CYC-2026-10" required value={billingCycleCode} onChange={e => setBillingCycleCode(e.target.value)} />
            <div className="flex justify-end gap-8 pt-8">
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" variant="danger" loading={closeStay.isPending} loadingLabel="Closing stay">Close stay</Button>
            </div>
          </Form>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
