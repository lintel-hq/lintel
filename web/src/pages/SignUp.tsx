import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router';
import { api, type ApiProblem } from '../api/client';
import type { Schemas } from '../api/types';
import { BrandMark } from '../components/BrandMark';
import { Button, ProblemNotice, Select, TextField } from '../components/ui';
import { Form } from '../components/ui/Form';
import { useSession } from '../session/session';
import { homeFor } from '../shell/nav';

type RequestedRole = 'tenant' | 'landlord';

interface SignUpErrors {
  fullName: string;
  email: string;
  password: string;
  confirmPassword: string;
}

const EMPTY_ERRORS: SignUpErrors = {
  fullName: '',
  email: '',
  password: '',
  confirmPassword: '',
};

export function SignUp() {
  const { status, me } = useSession();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<RequestedRole>('tenant');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errors, setErrors] = useState<SignUpErrors>(EMPTY_ERRORS);
  const [result, setResult] = useState<Schemas['RegisterResult'] | null>(null);

  const register = useMutation<Schemas['RegisterResult'], ApiProblem, { fullName: string; email: string; role: RequestedRole; password: string; confirmPassword: string }>({
    mutationFn: payload => api.post('/v1/auth/register', 'RegisterResult', payload),
    onSuccess: data => {
      setResult(data);
    },
    onError: problem => {
      if (problem.code === 'DUPLICATE_RESOURCE' && problem.details.some(d => d.path === 'email')) {
        setErrors(prev => ({ ...prev, email: 'An account with this email already exists.' }));
      }
    },
  });

  if (status === 'signed-in' && me) return <Navigate to={homeFor(me.user.role)} replace />;

  function submit(event: FormEvent) {
    event.preventDefault();
    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim();
    const next: SignUpErrors = {
      fullName: !trimmedName ? 'Enter your full name.' : trimmedName.length > 160 ? 'Full name must be 160 characters or fewer.' : '',
      email: !trimmedEmail
        ? 'Enter your email address.'
        : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)
          ? 'Enter a valid email address.'
          : '',
      password: !password
        ? 'Enter a password.'
        : password.length < 12 || password.length > 128
          ? 'Use between 12 and 128 characters.'
          : trimmedEmail && password.toLowerCase() === trimmedEmail.toLowerCase()
            ? 'Password cannot be the same as your email.'
            : '',
      confirmPassword: !confirmPassword
        ? 'Confirm your password.'
        : confirmPassword !== password
          ? 'Passwords do not match.'
          : '',
    };
    setErrors(next);
    if (next.fullName || next.email || next.password || next.confirmPassword) return;
    register.mutate({ fullName: trimmedName, email: trimmedEmail, role, password, confirmPassword });
  }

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
                  <p className="text-sm font-strong text-on-beam">Landlord accounts</p>
                  <p className="mt-2 text-xs text-on-beam-2">Active right away; an administrator grants property access.</p>
                </div>
                <div className="rounded-control border border-on-beam/15 bg-on-beam/10 p-12">
                  <p className="text-sm font-strong text-on-beam">Tenant accounts</p>
                  <p className="mt-2 text-xs text-on-beam-2">An administrator links your tenant record and activates sign-in.</p>
                </div>
              </div>
            </div>
            <div className="flex flex-col justify-center bg-surface p-24 md:col-span-7 md:p-36">
              <div className="h-3 w-28 rounded-control bg-brick md:hidden" aria-hidden />
              <h1 className="lt-display mt-12 font-display text-2xl leading-[36px] text-ink md:mt-0">Create account</h1>
              <p className="mt-8 text-md text-ink-2">
                Register as a landlord or tenant to get started with Lintel.
              </p>

              {result ? (
                <div className="mt-24 flex flex-col gap-16">
                  <div role="status" className="rounded-panel border border-concrete bg-plaster/70 p-16">
                    <p className="text-md font-strong text-ink">
                      {result.activationRequired ? 'Account created (activation pending)' : 'Account created and active'}
                    </p>
                    <p className="mt-6 text-sm text-ink-2">{result.message}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-12">
                    <Link
                      to="/sign-in"
                      className="inline-flex h-40 items-center justify-center rounded-control bg-beam px-16 text-md font-strong text-on-beam hover:bg-beam-hover"
                    >
                      Go to sign in
                    </Link>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        setResult(null);
                        setPassword('');
                        setConfirmPassword('');
                        register.reset();
                      }}
                    >
                      Register another
                    </Button>
                  </div>
                </div>
              ) : (
                <Form onSubmit={submit} className="mt-24 flex flex-col gap-16" noValidate>
                  {register.error ? <ProblemNotice problem={register.error} /> : null}
                  <TextField
                    label="Full name"
                    autoComplete="name"
                    required
                    error={errors.fullName || undefined}
                    value={fullName}
                    onChange={e => setFullName(e.target.value)}
                  />
                  <TextField
                    label="Email"
                    type="email"
                    autoComplete="email"
                    required
                    error={errors.email || undefined}
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                  />
                  <Select
                    label="Account type"
                    value={role}
                    options={[
                      { value: 'tenant', label: 'Tenant (requires admin linking and activation)' },
                      { value: 'landlord', label: 'Landlord (active now, needs property grant)' },
                    ]}
                    onChange={value => setRole(value as RequestedRole)}
                    fullWidth
                  />
                  <TextField
                    label="Password"
                    type="password"
                    autoComplete="new-password"
                    hint="12 to 128 characters. Cannot match your email or a common password."
                    required
                    error={errors.password || undefined}
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                  />
                  <TextField
                    label="Confirm password"
                    type="password"
                    autoComplete="new-password"
                    required
                    error={errors.confirmPassword || undefined}
                    value={confirmPassword}
                    onChange={e => setConfirmPassword(e.target.value)}
                  />
                  <div className="pt-8">
                    <Button type="submit" variant="primary" className="h-40 w-full" loading={register.isPending} loadingLabel="Creating account">
                      Create account
                    </Button>
                  </div>
                </Form>
              )}

              <p className="mt-20 text-sm text-ink-2">
                Already have an account?{' '}
                <Link to="/sign-in" className="font-strong text-beam underline underline-offset-2 hover:text-beam-hover">
                  Sign in
                </Link>
              </p>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
