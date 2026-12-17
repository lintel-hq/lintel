import { useState, type FormEvent } from 'react';
import { Button, Dialog, DialogContent, Form, TextField, useToasts } from './ui';

export function AssignStayDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [tenantName, setTenantName] = useState('');
  const [email, setEmail] = useState('');
  const [spaceCode, setSpaceCode] = useState('');
  const [moveIn, setMoveIn] = useState(() => new Date().toISOString().slice(0, 10));
  const [error, setError] = useState('');

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!tenantName.trim() || !spaceCode.trim() || !moveIn) {
      setError('Enter the tenant name, space code and move-in date.');
      return;
    }
    setError('');
    useToasts.getState().push(`Stay prepared for ${tenantName.trim()} in ${spaceCode.trim()} (frontend preview).`);
    setTenantName('');
    setEmail('');
    setSpaceCode('');
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent title="Assign new tenant" description="Create a new stay for a bed, room or whole unit.">
          <Form onSubmit={submit} className="flex flex-col gap-16" noValidate>
            {error ? <p role="alert" className="text-sm font-strong text-danger">{error}</p> : null}
            <TextField label="Tenant full name" required value={tenantName} onChange={e => setTenantName(e.target.value)} />
            <TextField label="Tenant email" type="email" value={email} onChange={e => setEmail(e.target.value)} />
            <TextField label="Space code" placeholder="e.g. U-1205-BR1-B2" required value={spaceCode} onChange={e => setSpaceCode(e.target.value)} />
            <TextField label="Move-in date" type="date" required value={moveIn} onChange={e => setMoveIn(e.target.value)} />
            <div className="flex justify-end gap-8 pt-8">
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" variant="primary">Assign tenant</Button>
            </div>
          </Form>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

export function TransferStayDialog({ tenancyCode, tenantName, open, onOpenChange }: { tenancyCode: string; tenantName: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [newSpace, setNewSpace] = useState('');
  const [transferDate, setTransferDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!newSpace.trim() || !transferDate) {
      setError('Enter the destination space code and transfer date.');
      return;
    }
    setError('');
    useToasts.getState().push(`Transfer prepared for ${tenantName} (${tenancyCode}) to ${newSpace.trim()} (frontend preview).`);
    setNewSpace('');
    setReason('');
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent title="Transfer stay" description={`Move ${tenantName} (${tenancyCode}) to another room or bed.`}>
          <Form onSubmit={submit} className="flex flex-col gap-16" noValidate>
            {error ? <p role="alert" className="text-sm font-strong text-danger">{error}</p> : null}
            <TextField label="Destination space code" placeholder="e.g. U-1205-BR2-B1" required value={newSpace} onChange={e => setNewSpace(e.target.value)} />
            <TextField label="Transfer date" type="date" required value={transferDate} onChange={e => setTransferDate(e.target.value)} />
            <TextField label="Reason" placeholder="Optional note for the transfer" value={reason} onChange={e => setReason(e.target.value)} />
            <div className="flex justify-end gap-8 pt-8">
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" variant="primary">Confirm transfer</Button>
            </div>
          </Form>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

export function CloseStayDialog({ tenancyCode, tenantName, open, onOpenChange }: { tenancyCode: string; tenantName: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [moveOutDate, setMoveOutDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!moveOutDate) {
      setError('Choose the move-out date.');
      return;
    }
    setError('');
    useToasts.getState().push(`Move-out prepared for ${tenantName} (${tenancyCode}) on ${moveOutDate} (frontend preview).`);
    setNote('');
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent title="Close stay (move-out)" description={`End ${tenantName}'s active stay (${tenancyCode}).`}>
          <Form onSubmit={submit} className="flex flex-col gap-16" noValidate>
            {error ? <p role="alert" className="text-sm font-strong text-danger">{error}</p> : null}
            <TextField label="Move-out date" type="date" required value={moveOutDate} onChange={e => setMoveOutDate(e.target.value)} />
            <TextField label="Closing note" placeholder="Optional handover note" value={note} onChange={e => setNote(e.target.value)} />
            <div className="flex justify-end gap-8 pt-8">
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" variant="danger">Close stay</Button>
            </div>
          </Form>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
