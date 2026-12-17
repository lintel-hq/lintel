import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { api, type ApiProblem } from '../api/client';
import { BrandMark } from '../components/BrandMark';
import { Button, ProblemNotice, TextField } from '../components/ui';
import { Form } from '../components/ui/Form';
import { formatDateTime } from '../lib/format';
import { useSession } from '../session/session';
import { homeFor } from '../shell/nav';

export function SignIn() {
  const { status, me, signedIn } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [missing, setMissing] = useState({ email: '', password: '' });
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const login = useMutation<Awaited<ReturnType<typeof api.post<'LoginResult'>>>, ApiProblem>({
    mutationFn: () => api.post('/v1/auth/login', 'LoginResult', { email, password }),
    onSuccess: result => {
      signedIn(result);
      const next = params.get('next');
      navigate(next && next.startsWith('/') && !next.startsWith('//') ? next : homeFor(result.user.role), { replace: true });
    },
  });

  if (status === 'signed-in' && me) return <Navigate to={homeFor(me.user.role)} replace />;

  function submit(event: FormEvent) {
    event.preventDefault();
    const missing = { email: email.trim() ? '' : 'Enter the email of your account.', password: password ? '' : 'Enter your password.' };
    setMissing(missing);
    if (missing.email || missing.password) return;
    login.mutate();
  }

  const problem = login.error;
  const lockedUntil = problem?.code === 'ACCOUNT_LOCKED' && problem.retryAfter ? retryClock(problem.retryAfter) : null;

  return (
    <div className="lt-auth-backdrop flex min-h-screen flex-col">
      <header className="border-b-2 border-brick/65 bg-beam shadow-card">
        <div className="mx-auto flex h-56 w-full max-w-[1248px] items-center justify-between px-16 lg:px-24">
          <BrandMark />
          <span className="hidden rounded-control border border-on-beam/20 bg-on-beam/10 px-10 py-4 text-xs text-on-beam-2 md:inline-block">
            Shared-condominium rental and upkeep
          </span>
        </div>
      </header>
      <div className="lt-shell-band flex flex-1 flex-col">
        <main id="main" className="relative z-10 flex flex-1 items-center justify-center px-16 py-32">
          <div className="w-full max-w-[860px] overflow-hidden rounded-panel border border-concrete bg-surface shadow-float md:grid md:grid-cols-12">
            <div className="lt-brand-pattern hidden flex-col justify-between border-r border-concrete bg-beam p-32 text-on-beam md:col-span-5 md:flex">
              <div className="relative z-10">
                <div className="h-3 w-36 rounded-control bg-brick" aria-hidden />
                <p className="lt-display mt-16 text-xl font-heavy leading-[28px] text-on-beam">
                  Every door in the building, in order.
                </p>
                <p className="mt-10 text-sm leading-[20px] text-on-beam-2">
                  One system carrying occupancy, monthly statements, room condition and maintenance across shared units.
                </p>
              </div>
              <div className="relative z-10 mt-32 flex flex-col gap-10">
                <div className="rounded-control border border-on-beam/15 bg-on-beam/10 p-12">
                  <p className="text-sm font-strong text-on-beam">Lintel Ledger</p>
                  <p className="mt-2 text-xs text-on-beam-2">Stays, rent, utility shares, payments and deposits.</p>
                </div>
                <div className="rounded-control border border-on-beam/15 bg-on-beam/10 p-12">
                  <p className="text-sm font-strong text-on-beam">Lintel Upkeep</p>
                  <p className="mt-2 text-xs text-on-beam-2">Inspections, baseline checks, repairs and schedules.</p>
                </div>
              </div>
            </div>
            <div className="flex flex-col justify-center bg-surface p-24 md:col-span-7 md:p-36">
              <div className="h-3 w-28 rounded-control bg-brick md:hidden" aria-hidden />
              <h1 className="lt-display mt-12 font-display text-2xl leading-[36px] text-ink md:mt-0">Sign in</h1>
              <p className="mt-8 text-md text-ink-2">
                Landlords and administrators see the properties they hold. Tenants see their own statements.
              </p>
              <Form onSubmit={submit} className="mt-24 flex flex-col gap-16" noValidate>
                {problem ? <ProblemNotice problem={problem} /> : null}
                {lockedUntil ? <p className="text-sm text-ink">You can try again after {lockedUntil}.</p> : null}
                <TextField label="Email" type="email" autoComplete="username" required error={missing.email || undefined} value={email} onChange={e => setEmail(e.target.value)} />
                <TextField label="Password" type="password" autoComplete="current-password" required error={missing.password || undefined} value={password} onChange={e => setPassword(e.target.value)} />
                <div className="flex justify-end">
                  <Link to="/forgot-password" className="text-sm font-strong text-beam underline underline-offset-2 hover:text-beam-hover">
                    Forgot password?
                  </Link>
                </div>
                <div className="pt-4">
                  <Button type="submit" variant="primary" className="h-40 w-full" loading={login.isPending} loadingLabel="Signing in">
                    Sign in
                  </Button>
                </div>
              </Form>
              <p className="mt-20 text-sm text-ink-2">
                Need an account?{' '}
                <Link to="/sign-up" className="font-strong text-beam underline underline-offset-2 hover:text-beam-hover">
                  Create account
                </Link>
              </p>
              <div className="mt-16 rounded-control border border-concrete/80 bg-plaster/70 px-12 py-10 text-xs text-ink-2">
                Scoped session access per property grant or active tenant record.
              </div>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}

function retryClock(retryAfter: string): string | null {
  const seconds = Number(retryAfter);
  if (!Number.isFinite(seconds)) return null;
  return formatDateTime(new Date(Date.now() + seconds * 1000).toISOString());
}
