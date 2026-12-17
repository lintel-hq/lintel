import { useMemo, useState, type FormEvent } from 'react';
import { Button, Dialog, DialogContent, Form, Panel, Select, TabBody, Table, TabList, Tabs, Td, TextField, Th, Tr, useToasts } from '../components/ui';
import { PageHeader } from '../shell/PageHeader';

interface UserRow {
  email: string;
  fullName: string;
  role: 'admin' | 'landlord' | 'tenant';
  grant: string;
  status: 'Active' | 'Locked';
}

interface AuditRow {
  id: string;
  at: string;
  actor: string;
  action: string;
  target: string;
  detail: string;
}

const INITIAL_USERS: UserRow[] = [
  { email: 'admin@lintel.example.test', fullName: 'Carl Kristian Ortiz', role: 'admin', grant: 'All properties', status: 'Active' },
  { email: 'demo.landlord@example.test', fullName: 'Narra Residences Landlord', role: 'landlord', grant: 'PROP-DEMO-01', status: 'Active' },
  { email: 'maria.santos@example.test', fullName: 'Maria Santos', role: 'tenant', grant: 'TEN-DEMO-07', status: 'Active' },
];

const INITIAL_AUDIT: AuditRow[] = [
  { id: 'AUD-1042', at: '2026-10-21 14:22', actor: 'demo.landlord@example.test', action: 'PAYMENT_POST', target: 'BILL-2026-09-TEN-DEMO-07', detail: 'Recorded GCash payment' },
  { id: 'AUD-1041', at: '2026-10-21 11:05', actor: 'admin@lintel.example.test', action: 'BILLING_RUN_POST', target: 'CYC-2026-09', detail: 'Posted 8 regular bills for PROP-DEMO-01' },
  { id: 'AUD-1040', at: '2026-10-20 17:48', actor: 'demo.landlord@example.test', action: 'INSPECTION_PERFORM', target: 'INSP-DEMO-01', detail: 'Completed move-in condition checklist' },
];

export function AdminAccessPage() {
  const [tab, setTab] = useState<'users' | 'audit'>('users');
  const [users, setUsers] = useState<UserRow[]>(INITIAL_USERS);
  const [audit, setAudit] = useState<AuditRow[]>(INITIAL_AUDIT);
  const [auditFilter, setAuditFilter] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'landlord' | 'tenant'>('landlord');
  const [grant, setGrant] = useState('PROP-DEMO-01');
  const [error, setError] = useState('');

  const filteredAudit = useMemo(() => {
    const q = auditFilter.trim().toLowerCase();
    if (!q) return audit;
    return audit.filter(
      a => a.actor.toLowerCase().includes(q) || a.action.toLowerCase().includes(q) || a.target.toLowerCase().includes(q) || a.detail.toLowerCase().includes(q),
    );
  }, [audit, auditFilter]);

  function submitUser(event: FormEvent) {
    event.preventDefault();
    if (!fullName.trim() || !email.trim()) {
      setError('Enter both full name and email.');
      return;
    }
    setError('');
    const nextUser: UserRow = {
      fullName: fullName.trim(),
      email: email.trim(),
      role,
      grant: role === 'admin' ? 'All properties' : grant.trim() || 'PROP-DEMO-01',
      status: 'Active',
    };
    setUsers(prev => [nextUser, ...prev]);
    setAudit(prev => [
      {
        id: `AUD-${1043 + prev.length}`,
        at: new Date().toISOString().slice(0, 16).replace('T', ' '),
        actor: 'current-admin',
        action: 'USER_PROVISION',
        target: nextUser.email,
        detail: `Provisioned ${nextUser.role} account (${nextUser.grant})`,
      },
      ...prev,
    ]);
    useToasts.getState().push(`Account provisioned for ${nextUser.email} (frontend preview).`);
    setFullName('');
    setEmail('');
    setCreateOpen(false);
  }

  return (
    <>
      <PageHeader
        title="Users and audit"
        summary="Provision staff and tenant accounts, manage property grants and review the append-only audit trail."
        actions={
          <Button type="button" variant="primary" onClick={() => { setError(''); setCreateOpen(true); }}>
            Provision account
          </Button>
        }
      />

      <Tabs value={tab} onValueChange={v => setTab(v as 'users' | 'audit')} activationMode="manual">
        <TabList
          label="Admin sections"
          tabs={[
            { value: 'users', label: 'Users and property grants' },
            { value: 'audit', label: 'Audit log' },
          ]}
        />

        <TabBody value="users">
          <Panel title="Accounts" flush>
            <Table caption="Provisioned accounts">
              <thead>
                <tr>
                  <Th>Name</Th>
                  <Th>Email</Th>
                  <Th>Role</Th>
                  <Th>Scope / Grant</Th>
                  <Th>Status</Th>
                </tr>
              </thead>
              <tbody>
                {users.map(u => (
                  <Tr key={u.email} interactive>
                    <Td className="font-strong">{u.fullName}</Td>
                    <Td>{u.email}</Td>
                    <Td className="capitalize">{u.role}</Td>
                    <Td>{u.grant}</Td>
                    <Td className="font-label text-sage-ink">{u.status}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Panel>
        </TabBody>

        <TabBody value="audit">
          <div className="mb-16 max-w-[360px]">
            <TextField
              label="Filter audit trail"
              placeholder="Search actor, action or target"
              value={auditFilter}
              onChange={e => setAuditFilter(e.target.value)}
            />
          </div>
          <Panel title="Audit trail" flush>
            <Table caption="Audit trail">
              <thead>
                <tr>
                  <Th>ID</Th>
                  <Th>Time</Th>
                  <Th>Actor</Th>
                  <Th>Action</Th>
                  <Th>Target</Th>
                  <Th>Detail</Th>
                </tr>
              </thead>
              <tbody>
                {filteredAudit.map(a => (
                  <Tr key={a.id} interactive>
                    <Td className="font-strong">{a.id}</Td>
                    <Td className="whitespace-nowrap">{a.at}</Td>
                    <Td>{a.actor}</Td>
                    <Td>{a.action}</Td>
                    <Td>{a.target}</Td>
                    <Td>{a.detail}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Panel>
        </TabBody>
      </Tabs>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        {createOpen ? (
          <DialogContent title="Provision account" description="Create an account and assign its role and property or stay scope.">
            <Form onSubmit={submitUser} className="flex flex-col gap-16" noValidate>
              {error ? <p role="alert" className="text-sm font-strong text-danger">{error}</p> : null}
              <TextField label="Full name" required value={fullName} onChange={e => setFullName(e.target.value)} />
              <TextField label="Email" type="email" required value={email} onChange={e => setEmail(e.target.value)} />
              <Select
                label="Role"
                value={role}
                options={[
                  { value: 'landlord', label: 'Landlord' },
                  { value: 'tenant', label: 'Tenant' },
                  { value: 'admin', label: 'Administrator' },
                ]}
                onChange={v => setRole(v as 'admin' | 'landlord' | 'tenant')}
                fullWidth
              />
              {role !== 'admin' ? (
                <TextField
                  label={role === 'landlord' ? 'Property grant code' : 'Tenancy code'}
                  value={grant}
                  onChange={e => setGrant(e.target.value)}
                />
              ) : null}
              <div className="flex justify-end gap-8 pt-8">
                <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>Cancel</Button>
                <Button type="submit" variant="primary">Create account</Button>
              </div>
            </Form>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
