import { useSession } from '../session/session';
import { PasswordChange } from '../components/PasswordChange';
import { Panel } from '../components/ui';
import { formatDateTime } from '../lib/format';
import { PageHeader } from '../shell/PageHeader';

const ROLE = { admin: 'Administrator', landlord: 'Landlord', tenant: 'Tenant' } as const;

export function AccountPage() {
  const me = useSession(s => s.me);
  if (!me) return null;
  const { user, propertyScope } = me;
  const access =
    propertyScope.kind === 'all'
      ? 'Every property'
      : propertyScope.kind === 'properties'
        ? propertyScope.propertyCodes.length
          ? propertyScope.propertyCodes.join(', ')
          : 'No property grants yet'
        : `Own records of tenant ${propertyScope.tenantCode}`;
  return (
    <div className="mx-auto max-w-[720px]">
      <PageHeader title="Account" summary="Your sign-in, what it can see, and your password." />
      <Panel>
        <dl className="grid grid-cols-1 gap-x-32 text-md md:grid-cols-[max-content_1fr] md:gap-y-12 [&>dd]:mb-12 md:[&>dd]:mb-0 [&>dt]:text-sm md:[&>dt]:text-md">
          <dt className="text-ink-2">Email</dt>
          <dd className="break-all">{user.email}</dd>
          <dt className="text-ink-2">Role</dt>
          <dd>{ROLE[user.role]}</dd>
          {user.tenantCode ? (
            <>
              <dt className="text-ink-2">Tenant code</dt>
              <dd className="font-label">{user.tenantCode}</dd>
            </>
          ) : null}
          <dt className="text-ink-2">Access</dt>
          <dd>{access}</dd>
          <dt className="text-ink-2">Account created</dt>
          <dd className="tabular-nums">{formatDateTime(user.createdAt)}</dd>
        </dl>
      </Panel>
      <div className="mt-24">
        <PasswordChange />
      </div>
    </div>
  );
}
