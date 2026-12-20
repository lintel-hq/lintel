import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { api, newIdempotencyKey, type ApiProblem } from '../api/client';
import { allPages, LIMIT } from '../api/queries';
import type { Schemas } from '../api/types';
import { Button, Dialog, DialogContent, EmptyState, Form, Loading, Panel, ProblemNotice, Select, TabBody, Table, TabList, Tabs, Td, TextField, Th, Tr, useToasts } from '../components/ui';
import { formatDateTime } from '../lib/format';
import { PageHeader } from '../shell/PageHeader';

type UserRow = Schemas['User'];
type Role = Schemas['Role'];

function GrantsDialog({ user, open, onOpenChange }: { user: UserRow | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const qc = useQueryClient();
  const [propertyCode, setPropertyCode] = useState('');
  const [error, setError] = useState('');
  const grantKey = useRef(newIdempotencyKey());
  const revokeKey = useRef(newIdempotencyKey());

  const grantsQuery = useQuery<Schemas['PropertyGrantPage'], ApiProblem>({
    queryKey: ['user-grants', user?.id],
    queryFn: () => api.get(`/v1/auth/users/${encodeURIComponent(user!.id)}/property-grants`, 'PropertyGrantPage', { page: 1, limit: 100 }),
    enabled: open && !!user,
  });

  const addGrant = useMutation<Schemas['MutationResult'], ApiProblem, { propertyCode: string }>({
    mutationFn: body => api.post(`/v1/auth/users/${encodeURIComponent(user!.id)}/property-grants`, 'MutationResult', body, grantKey.current),
    onSuccess: async (_res, vars) => {
      grantKey.current = newIdempotencyKey();
      await qc.invalidateQueries({ queryKey: ['user-grants', user?.id] });
      useToasts.getState().push(`Granted ${vars.propertyCode} to ${user?.email}.`);
      setPropertyCode('');
    },
  });

  const revokeGrant = useMutation<Schemas['MutationResult'], ApiProblem, string>({
    mutationFn: code => api.delete(`/v1/auth/users/${encodeURIComponent(user!.id)}/property-grants/${encodeURIComponent(code)}`, 'MutationResult', revokeKey.current),
    onSuccess: async (_res, code) => {
      revokeKey.current = newIdempotencyKey();
      await qc.invalidateQueries({ queryKey: ['user-grants', user?.id] });
      useToasts.getState().push(`Revoked ${code} from ${user?.email}.`);
    },
  });

  function submitGrant(event: FormEvent) {
    event.preventDefault();
    if (!propertyCode.trim()) {
      setError('Enter a property code.');
      return;
    }
    setError('');
    addGrant.mutate({ propertyCode: propertyCode.trim() });
  }

  const grants = grantsQuery.data?.items ?? [];

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) { addGrant.reset(); revokeGrant.reset(); } onOpenChange(v); }}>
      {open && user ? (
        <DialogContent title={`Property grants for ${user.email}`} description="Granting or revoking property access revokes the user's live sessions.">
          <div className="flex flex-col gap-16">
            {grantsQuery.error ? <ProblemNotice problem={grantsQuery.error} /> : null}
            {addGrant.error ? <ProblemNotice problem={addGrant.error} /> : null}
            {revokeGrant.error ? <ProblemNotice problem={revokeGrant.error} /> : null}
            {grantsQuery.isPending ? <Loading label="Loading property grants" /> : null}
            {grantsQuery.data ? (
              grants.length === 0 ? (
                <p className="text-sm text-ink-2">No property grants assigned yet.</p>
              ) : (
                <ul className="divide-y divide-concrete/60 rounded-control border border-concrete/70">
                  {grants.map(g => (
                    <li key={g.propertyCode} className="flex items-center justify-between gap-12 px-14 py-10">
                      <div>
                        <p className="text-sm font-strong text-ink">{g.propertyCode}</p>
                        <p className="text-xs text-ink-2">Granted {formatDateTime(g.grantedAt)}</p>
                      </div>
                      <Button
                        type="button"
                        variant="quiet"
                        loading={revokeGrant.isPending}
                        onClick={() => {
                          revokeKey.current = newIdempotencyKey();
                          revokeGrant.mutate(g.propertyCode);
                        }}
                      >
                        Revoke
                      </Button>
                    </li>
                  ))}
                </ul>
              )
            ) : null}
            <Form onSubmit={submitGrant} className="flex flex-col gap-12 border-t border-concrete/60 pt-16" noValidate>
              {error ? <p role="alert" className="text-sm font-strong text-danger">{error}</p> : null}
              <TextField label="Add property code" placeholder="e.g. PROP-001" value={propertyCode} onChange={e => setPropertyCode(e.target.value)} />
              <div className="flex justify-end gap-8">
                <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Close</Button>
                <Button type="submit" variant="primary" loading={addGrant.isPending} loadingLabel="Granting">Grant property</Button>
              </div>
            </Form>
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

export function AdminAccessPage() {
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<'users' | 'audit'>('users');
  const [userPage, setUserPage] = useState(1);
  const [userSearch, setUserSearch] = useState(() => searchParams.get('q') ?? '');
  const [userRoleFilter, setUserRoleFilter] = useState<'all' | Role>('all');
  const [userStatusFilter, setUserStatusFilter] = useState<'all' | 'active' | 'disabled'>('all');

  const queryParam = searchParams.get('q');
  useEffect(() => {
    if (queryParam !== null) {
      setUserSearch(queryParam);
      setUserPage(1);
      setTab('users');
    }
  }, [queryParam]);

  const [createOpen, setCreateOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('landlord');
  const [tenantCode, setTenantCode] = useState('');
  const [formError, setFormError] = useState('');

  const [editUser, setEditUser] = useState<UserRow | null>(null);
  const [editRole, setEditRole] = useState<Role>('tenant');
  const [editStatus, setEditStatus] = useState<'active' | 'disabled'>('active');
  const [editTenantCode, setEditTenantCode] = useState('');
  const [editError, setEditError] = useState('');
  const patchKey = useRef(newIdempotencyKey());

  const [grantsUser, setGrantsUser] = useState<UserRow | null>(null);
  const [resetResult, setResetResult] = useState<{ email: string; data: Schemas['PasswordResetResult'] } | null>(null);

  const [auditPage, setAuditPage] = useState(1);
  const [actorId, setActorId] = useState('');
  const [auditFrom, setAuditFrom] = useState('');
  const [auditTo, setAuditTo] = useState('');
  const [auditSearch, setAuditSearch] = useState('');

  const usersQuery = useQuery<UserRow[], ApiProblem>({
    queryKey: ['admin-users'],
    queryFn: () => allPages<UserRow>(page => api.get('/v1/auth/users', 'UserPage', { page, limit: LIMIT })),
  });

  const auditQuery = useQuery<Schemas['AuditEntryPage'], ApiProblem>({
    queryKey: ['admin-audit', auditPage, actorId, auditFrom, auditTo],
    queryFn: () =>
      api.get('/v1/audit-log', 'AuditEntryPage', {
        page: auditPage,
        limit: 20,
        ...(actorId.trim() ? { actorId: actorId.trim() } : {}),
        ...(auditFrom ? { from: `${auditFrom}T00:00:00Z` } : {}),
        ...(auditTo ? { to: `${auditTo}T23:59:59Z` } : {}),
      }),
    enabled: tab === 'audit',
  });

  const adminResetPassword = useMutation<Schemas['PasswordResetResult'], ApiProblem, UserRow>({
    mutationFn: u => api.post(`/v1/auth/users/${encodeURIComponent(u.id)}/password-reset`, 'PasswordResetResult'),
    onSuccess: (data, u) => {
      setResetResult({ email: u.email, data });
      useToasts.getState().push(`Password reset token generated for ${u.email}.`);
    },
  });

  const createUser = useMutation<Schemas['MutationResult'], ApiProblem, Record<string, unknown>>({
    mutationFn: body => api.post('/v1/auth/users', 'MutationResult', body),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['admin-users'] });
      useToasts.getState().push(`Account provisioned for ${email.trim()}.`);
      setEmail('');
      setPassword('');
      setTenantCode('');
      setCreateOpen(false);
    },
  });

  const patchUser = useMutation<Schemas['MutationResult'], ApiProblem, { id: string; body: Record<string, unknown> }>({
    mutationFn: ({ id, body }) => api.patch(`/v1/auth/users/${encodeURIComponent(id)}`, 'MutationResult', body, patchKey.current),
    onSuccess: async () => {
      patchKey.current = newIdempotencyKey();
      await qc.invalidateQueries({ queryKey: ['admin-users'] });
      useToasts.getState().push(`Updated account ${editUser?.email}.`);
      setEditUser(null);
    },
  });

  const allUsers = usersQuery.data ?? [];
  const hasUserFilter = Boolean(userSearch.trim()) || userRoleFilter !== 'all' || userStatusFilter !== 'all';
  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return allUsers.filter(u => {
      if (userRoleFilter !== 'all' && u.role !== userRoleFilter) return false;
      if (userStatusFilter !== 'all' && u.status !== userStatusFilter) return false;
      if (!q) return true;
      return (
        u.email.toLowerCase().includes(q) ||
        (u.tenantCode ?? '').toLowerCase().includes(q) ||
        u.id.toLowerCase().includes(q) ||
        u.role.toLowerCase().includes(q)
      );
    });
  }, [allUsers, userSearch, userRoleFilter, userStatusFilter]);
  const totalUsers = filteredUsers.length;
  const totalUserPages = Math.max(1, Math.ceil(totalUsers / 20));
  const safeUserPage = Math.min(userPage, totalUserPages);
  const users = filteredUsers.slice((safeUserPage - 1) * 20, safeUserPage * 20);

  function clearUserFilters() {
    setUserSearch('');
    setUserRoleFilter('all');
    setUserStatusFilter('all');
    setUserPage(1);
    if (searchParams.has('q')) {
      const next = new URLSearchParams(searchParams);
      next.delete('q');
      setSearchParams(next, { replace: true });
    }
  }

  const auditItems = auditQuery.data?.items ?? [];
  const totalAudit = auditQuery.data?.total ?? 0;
  const filteredAudit = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    if (!q) return auditItems;
    return auditItems.filter(
      a =>
        a.action.toLowerCase().includes(q) ||
        (a.actorId ?? '').toLowerCase().includes(q) ||
        (a.targetCode ?? '').toLowerCase().includes(q) ||
        (a.propertyCode ?? '').toLowerCase().includes(q),
    );
  }, [auditItems, auditSearch]);

  function submitCreate(event: FormEvent) {
    event.preventDefault();
    if (!email.trim() || password.length < 12) {
      setFormError('Enter a valid email and a password of at least 12 characters.');
      return;
    }
    if (role === 'tenant' && !tenantCode.trim()) {
      setFormError('Tenant accounts require a tenant code.');
      return;
    }
    setFormError('');
    const body =
      role === 'tenant'
        ? { email: email.trim(), password, role, tenantCode: tenantCode.trim() }
        : { email: email.trim(), password, role };
    createUser.mutate(body);
  }

  function openEdit(u: UserRow) {
    setEditUser(u);
    setEditRole(u.role);
    setEditStatus(u.status);
    setEditTenantCode(u.tenantCode ?? '');
    setEditError('');
    patchUser.reset();
    patchKey.current = newIdempotencyKey();
  }

  function submitEdit(event: FormEvent) {
    event.preventDefault();
    if (!editUser) return;
    if (editRole === 'tenant' && !editTenantCode.trim()) {
      setEditError('Linking or activating a tenant account requires a tenant code.');
      return;
    }
    setEditError('');
    const body =
      editRole === 'tenant'
        ? { role: editRole, tenantCode: editTenantCode.trim(), status: editStatus }
        : { role: editRole, status: editStatus };
    patchUser.mutate({ id: editUser.id, body });
  }

  return (
    <>
      <PageHeader
        title="Users and audit"
        summary="Provision accounts, link and activate tenants, manage property grants and inspect the audit trail."
        actions={
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              setFormError('');
              createUser.reset();
              setCreateOpen(true);
            }}
          >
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
          <div className="mb-16 grid grid-cols-1 gap-12 md:grid-cols-3">
            <TextField
              label="Search users"
              placeholder="Email, tenant code or ID"
              value={userSearch}
              onChange={e => {
                setUserSearch(e.target.value);
                setUserPage(1);
              }}
            />
            <Select
              label="Role"
              value={userRoleFilter}
              options={[
                { value: 'all', label: 'All roles' },
                { value: 'admin', label: 'Administrator' },
                { value: 'landlord', label: 'Landlord' },
                { value: 'tenant', label: 'Tenant' },
              ]}
              onChange={v => {
                setUserRoleFilter(v as 'all' | Role);
                setUserPage(1);
              }}
              fullWidth
            />
            <Select
              label="Status"
              value={userStatusFilter}
              options={[
                { value: 'all', label: 'All statuses' },
                { value: 'active', label: 'Active' },
                { value: 'disabled', label: 'Disabled' },
              ]}
              onChange={v => {
                setUserStatusFilter(v as 'all' | 'active' | 'disabled');
                setUserPage(1);
              }}
              fullWidth
            />
          </div>
          {usersQuery.error ? <ProblemNotice problem={usersQuery.error} /> : null}
          {usersQuery.isPending ? <Loading label="Loading users" /> : null}
          {usersQuery.data ? (
            <Panel title={hasUserFilter ? `Accounts (${filteredUsers.length} of ${allUsers.length})` : `Accounts (${allUsers.length})`} flush>
              {users.length === 0 ? (
                hasUserFilter ? (
                  <EmptyState
                    title="No matching accounts"
                    body="No accounts match the current search and filters."
                    action={
                      <Button type="button" variant="secondary" onClick={clearUserFilters}>
                        Clear filters
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState title="No accounts found" body="Provisioned accounts appear here." />
                )
              ) : (
                <>
                  <Table caption="Provisioned accounts">
                    <thead>
                      <tr>
                        <Th>Email</Th>
                        <Th>Role</Th>
                        <Th>Tenant code</Th>
                        <Th>Status</Th>
                        <Th>Created</Th>
                        <Th numeric>Actions</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {users.map(u => (
                        <Tr key={u.id} interactive>
                          <Td className="font-strong">{u.email}</Td>
                          <Td className="capitalize">{u.role}</Td>
                          <Td>{u.tenantCode ?? <span className="text-ink-2">None</span>}</Td>
                          <Td className={u.status === 'active' ? 'font-label text-sage-ink' : 'font-label text-amber-ink'}>
                            {u.status === 'active' ? 'Active' : 'Disabled'}
                          </Td>
                          <Td className="whitespace-nowrap">{formatDateTime(u.createdAt)}</Td>
                          <Td numeric>
                            <div className="flex justify-end gap-6">
                              {u.role === 'landlord' ? (
                                <Button type="button" variant="secondary" onClick={() => setGrantsUser(u)}>
                                  Grants
                                </Button>
                              ) : null}
                              <Button
                                type="button"
                                variant="quiet"
                                loading={adminResetPassword.isPending}
                                onClick={() => adminResetPassword.mutate(u)}
                              >
                                Reset password
                              </Button>
                              <Button type="button" variant="quiet" onClick={() => openEdit(u)}>
                                Edit
                              </Button>
                            </div>
                          </Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                  {totalUsers > 20 ? (
                    <div className="flex items-center justify-between border-t border-concrete/60 px-20 py-12 text-sm">
                      <span className="text-ink-2">
                        Page {safeUserPage} of {totalUserPages}
                      </span>
                      <div className="flex gap-8">
                        <Button type="button" variant="secondary" disabled={safeUserPage <= 1} onClick={() => setUserPage(p => Math.max(1, p - 1))}>
                          Previous
                        </Button>
                        <Button type="button" variant="secondary" disabled={safeUserPage >= totalUserPages} onClick={() => setUserPage(p => p + 1)}>
                          Next
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </Panel>
          ) : null}
        </TabBody>

        <TabBody value="audit">
          <div className="mb-16 grid grid-cols-1 gap-12 md:grid-cols-2 lg:grid-cols-4">
            <TextField
              label="From date (server)"
              type="date"
              value={auditFrom}
              onChange={e => {
                setAuditFrom(e.target.value);
                setAuditPage(1);
              }}
            />
            <TextField
              label="To date (server)"
              type="date"
              value={auditTo}
              onChange={e => {
                setAuditTo(e.target.value);
                setAuditPage(1);
              }}
            />
            <TextField
              label="Filter by actor UUID (server)"
              placeholder="Optional actor UUID"
              value={actorId}
              onChange={e => {
                setActorId(e.target.value);
                setAuditPage(1);
              }}
            />
            <TextField
              label="Quick search current page"
              placeholder="Search action, target or property"
              value={auditSearch}
              onChange={e => setAuditSearch(e.target.value)}
            />
          </div>
          {auditQuery.error ? <ProblemNotice problem={auditQuery.error} /> : null}
          {auditQuery.isPending ? <Loading label="Loading audit log" /> : null}
          {auditQuery.data ? (
            <Panel title={`Audit trail (${totalAudit})`} flush>
              {filteredAudit.length === 0 ? (
                <EmptyState title="No audit entries" body="Matching audit entries will appear here." />
              ) : (
                <>
                  <Table caption="Audit trail">
                    <thead>
                      <tr>
                        <Th>Time</Th>
                        <Th>Action</Th>
                        <Th>Actor</Th>
                        <Th>Property</Th>
                        <Th>Target</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredAudit.map((a, idx) => (
                        <Tr key={`${a.createdAt}-${a.action}-${idx}`} interactive>
                          <Td className="whitespace-nowrap">{formatDateTime(a.createdAt)}</Td>
                          <Td className="font-strong">{a.action}</Td>
                          <Td>{a.actorId ?? a.actorType}</Td>
                          <Td>{a.propertyCode ?? <span className="text-ink-2">None</span>}</Td>
                          <Td>{a.targetCode ?? a.targetType ?? <span className="text-ink-2">None</span>}</Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                  <div className="flex items-center justify-between border-t border-concrete/60 px-20 py-12 text-sm">
                    <span className="text-ink-2">
                      Page {auditPage} of {Math.max(1, Math.ceil(totalAudit / 20))}
                    </span>
                    <div className="flex gap-8">
                      <Button type="button" variant="secondary" disabled={auditPage <= 1} onClick={() => setAuditPage(p => Math.max(1, p - 1))}>
                        Previous
                      </Button>
                      <Button type="button" variant="secondary" disabled={auditPage * 20 >= totalAudit} onClick={() => setAuditPage(p => p + 1)}>
                        Next
                      </Button>
                    </div>
                  </div>
                </>
              )}
            </Panel>
          ) : null}
        </TabBody>
      </Tabs>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        {createOpen ? (
          <DialogContent title="Provision account" description="Create an active account with its role and optional tenant link.">
            <Form onSubmit={submitCreate} className="flex flex-col gap-14" noValidate>
              {createUser.error ? <ProblemNotice problem={createUser.error} /> : null}
              {formError ? <p role="alert" className="text-sm font-strong text-danger">{formError}</p> : null}
              <TextField label="Email" type="email" required value={email} onChange={e => setEmail(e.target.value)} />
              <TextField label="Temporary password" type="password" hint="At least 12 characters." required value={password} onChange={e => setPassword(e.target.value)} />
              <Select
                label="Role"
                value={role}
                options={[
                  { value: 'landlord', label: 'Landlord' },
                  { value: 'tenant', label: 'Tenant' },
                  { value: 'admin', label: 'Administrator' },
                ]}
                onChange={v => setRole(v as Role)}
                fullWidth
              />
              {role === 'tenant' ? (
                <TextField label="Tenant code" placeholder="e.g. T-0001" required value={tenantCode} onChange={e => setTenantCode(e.target.value)} />
              ) : null}
              <div className="flex justify-end gap-8 pt-8">
                <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>Cancel</Button>
                <Button type="submit" variant="primary" loading={createUser.isPending} loadingLabel="Provisioning">Create account</Button>
              </div>
            </Form>
          </DialogContent>
        ) : null}
      </Dialog>

      <Dialog open={!!editUser} onOpenChange={v => { if (!v) setEditUser(null); }}>
        {editUser ? (
          <DialogContent title={`Manage ${editUser.email}`} description="Update role, link a tenant code or activate/disable sign-in.">
            <Form onSubmit={submitEdit} className="flex flex-col gap-14" noValidate>
              <dl className="grid grid-cols-1 gap-8 rounded-control border border-concrete/70 bg-plaster/45 p-12 text-xs">
                <div>
                  <dt className="text-ink-2">User ID</dt>
                  <dd className="break-all font-strong text-ink">{editUser.id}</dd>
                </div>
                <div>
                  <dt className="text-ink-2">Created</dt>
                  <dd className="font-strong text-ink">{formatDateTime(editUser.createdAt)}</dd>
                </div>
              </dl>
              {patchUser.error ? <ProblemNotice problem={patchUser.error} /> : null}
              {editError ? <p role="alert" className="text-sm font-strong text-danger">{editError}</p> : null}
              <Select
                label="Role"
                value={editRole}
                options={[
                  { value: 'tenant', label: 'Tenant' },
                  { value: 'landlord', label: 'Landlord' },
                  { value: 'admin', label: 'Administrator' },
                ]}
                onChange={v => setEditRole(v as Role)}
                fullWidth
              />
              {editRole === 'tenant' ? (
                <TextField label="Tenant code" placeholder="e.g. T-0001" required value={editTenantCode} onChange={e => setEditTenantCode(e.target.value)} />
              ) : null}
              <Select
                label="Account status"
                value={editStatus}
                options={[
                  { value: 'active', label: 'Active' },
                  { value: 'disabled', label: 'Disabled' },
                ]}
                onChange={v => setEditStatus(v as 'active' | 'disabled')}
                fullWidth
              />
              <div className="flex justify-end gap-8 pt-8">
                <Button type="button" variant="secondary" onClick={() => setEditUser(null)}>Cancel</Button>
                <Button type="submit" variant="primary" loading={patchUser.isPending} loadingLabel="Saving">Save changes</Button>
              </div>
            </Form>
          </DialogContent>
        ) : null}
      </Dialog>

      <GrantsDialog user={grantsUser} open={!!grantsUser} onOpenChange={v => { if (!v) setGrantsUser(null); }} />

      <Dialog open={!!resetResult} onOpenChange={v => { if (!v) setResetResult(null); }}>
        {resetResult ? (
          <DialogContent title={`Password reset link for ${resetResult.email}`} description="Share this one-time reset link directly with the user. Their active sessions have been revoked.">
            <div className="flex flex-col gap-14">
              <div className="rounded-control border border-concrete/70 bg-plaster/60 p-12 text-sm">
                <p className="font-strong text-ink">Reset URL</p>
                <p className="mt-4 break-all text-xs text-ink-2">
                  {`${window.location.origin}/forgot-password?token=${encodeURIComponent(resetResult.data.resetToken)}`}
                </p>
                <p className="mt-8 text-xs text-ink-2">Expires: {formatDateTime(resetResult.data.expiresAt)}</p>
              </div>
              <div className="flex justify-end gap-8">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    const url = `${window.location.origin}/forgot-password?token=${encodeURIComponent(resetResult.data.resetToken)}`;
                    void navigator.clipboard?.writeText(url);
                    useToasts.getState().push('Reset link copied.');
                  }}
                >
                  Copy link
                </Button>
                <Button type="button" variant="primary" onClick={() => setResetResult(null)}>
                  Done
                </Button>
              </div>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
