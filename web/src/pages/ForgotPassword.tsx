import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { api, type ApiProblem } from '../api/client';
import type { Schemas } from '../api/types';
import { BrandMark } from '../components/BrandMark';
import { Button, ProblemNotice, TextField } from '../components/ui';
import { Form } from '../components/ui/Form';
import { useSession } from '../session/session';
import { homeFor } from '../shell/nav';

export function ForgotPassword() {
  const { status, me } = useSession();
  const [params] = useSearchParams();
  const token = params.get('token')?.trim() ?? '';

  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState('');
  const [forgotResult, setForgotResult] = useState<Schemas['ForgotPasswordResult'] | null>(null);

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetErrors, setResetErrors] = useState({ newPassword: '', confirmPassword: '' });
  const [resetDone, setResetDone] = useState(false);

  const requestReset = useMutation<Schemas['ForgotPasswordResult'], ApiProblem, { email: string }>({
    mutationFn: payload => api.post('/v1/auth/forgot-password', 'ForgotPasswordResult', payload),
    onSuccess: data => setForgotResult(data),
  });

  const confirmReset = useMutation<Schemas['MutationResult'], ApiProblem, { token: string; newPassword: string }>({
    mutationFn: payload => api.post('/v1/auth/password-reset', 'MutationResult', payload),
    onSuccess: () => setResetDone(true),
  });

  if (status === 'signed-in' && me) return <Navigate to={homeFor(me.user.role)} replace />;

  function submitEmail(event: FormEvent) {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) {
      setEmailError('Enter the email address of your account.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setEmailError('Enter a valid email address.');
      return;
    }
    setEmailError('');
    requestReset.mutate({ email: trimmed });
  }

  function submitNewPassword(event: FormEvent) {
    event.preventDefault();
    const next = {
      newPassword: !newPassword
        ? 'Enter a new password.'
        : newPassword.length < 12 || newPassword.length > 128
          ? 'Use between 12 and 128 characters.'
          : '',
      confirmPassword: !confirmPassword
        ? 'Confirm your new password.'
        : confirmPassword !== newPassword
          ? 'Passwords do not match.'
          : '',
    };
    setResetErrors(next);
    if (next.newPassword || next.confirmPassword) return;
    confirmReset.mutate({ token, newPassword });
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
                  Account recovery
                </p>
                <p className="mt-10 text-sm leading-[20px] text-on-beam-2">
                  {token
                    ? 'Choose a new 12-character passphrase. All existing sessions will be signed out once updated.'
                    : 'Enter the email linked to your landlord, administrator or tenant account to request a password reset link.'}
                </p>
              </div>
              <div className="relative z-10 mt-32 rounded-control border border-on-beam/15 bg-on-beam/10 p-12">
                <p className="text-sm font-strong text-on-beam">Need immediate access?</p>
                <p className="mt-2 text-xs text-on-beam-2">Your building administrator can also generate a reset token from Users and audit.</p>
              </div>
            </div>
            <div className="flex flex-col justify-center bg-surface p-24 md:col-span-7 md:p-36">
              <div className="h-3 w-28 rounded-control bg-brick md:hidden" aria-hidden />
              <h1 className="lt-display mt-12 font-display text-2xl leading-[36px] text-ink md:mt-0">
                {token ? 'Set a new password' : 'Reset password'}
              </h1>
              <p className="mt-8 text-md text-ink-2">
                {token
                  ? 'Enter your new password below to complete account recovery.'
                  : 'We will send password reset instructions if an account matches your email.'}
              </p>

              {token ? (
                resetDone ? (
                  <div className="mt-24 flex flex-col gap-16">
                    <div role="status" className="rounded-panel border border-concrete bg-plaster/70 p-16">
                      <p className="text-md font-strong text-ink">Password updated</p>
                      <p className="mt-6 text-sm text-ink-2">
                        Your password has been reset and previous sessions have been cleared. You can now sign in.
                      </p>
                    </div>
                    <div>
                      <Link
                        to="/sign-in"
                        className="inline-flex h-40 items-center justify-center rounded-control bg-beam px-16 text-md font-strong text-on-beam hover:bg-beam-hover"
                      >
                        Go to sign in
                      </Link>
                    </div>
                  </div>
                ) : (
                  <Form onSubmit={submitNewPassword} className="mt-24 flex flex-col gap-16" noValidate>
                    {confirmReset.error ? (
                      <ProblemNotice
                        problem={confirmReset.error}
                        copy={confirmReset.error.code === 'INVALID_CREDENTIALS' ? 'This reset link is invalid, expired or already used.' : undefined}
                        fix={confirmReset.error.code === 'INVALID_CREDENTIALS' ? 'Request a new reset link below.' : undefined}
                      />
                    ) : null}
                    <TextField
                      label="New password"
                      type="password"
                      autoComplete="new-password"
                      hint="12 to 128 characters."
                      required
                      error={resetErrors.newPassword || undefined}
                      value={newPassword}
                      onChange={e => setNewPassword(e.target.value)}
                    />
                    <TextField
                      label="Confirm new password"
                      type="password"
                      autoComplete="new-password"
                      required
                      error={resetErrors.confirmPassword || undefined}
                      value={confirmPassword}
                      onChange={e => setConfirmPassword(e.target.value)}
                    />
                    <div className="pt-8">
                      <Button type="submit" variant="primary" className="h-40 w-full" loading={confirmReset.isPending} loadingLabel="Updating password">
                        Update password
                      </Button>
                    </div>
                  </Form>
                )
              ) : forgotResult ? (
                <div className="mt-24 flex flex-col gap-16">
                  <div role="status" className="rounded-panel border border-concrete bg-plaster/70 p-16">
                    <p className="text-md font-strong text-ink">Check your email</p>
                    <p className="mt-6 text-sm text-ink-2">{forgotResult.message}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-12">
                    <Link
                      to="/sign-in"
                      className="inline-flex h-40 items-center justify-center rounded-control bg-beam px-16 text-md font-strong text-on-beam hover:bg-beam-hover"
                    >
                      Back to sign in
                    </Link>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        setForgotResult(null);
                        requestReset.reset();
                      }}
                    >
                      Try another email
                    </Button>
                  </div>
                </div>
              ) : (
                <Form onSubmit={submitEmail} className="mt-24 flex flex-col gap-16" noValidate>
                  {requestReset.error ? <ProblemNotice problem={requestReset.error} /> : null}
                  <TextField
                    label="Email"
                    type="email"
                    autoComplete="email"
                    required
                    error={emailError || undefined}
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                  />
                  <div className="pt-8">
                    <Button type="submit" variant="primary" className="h-40 w-full" loading={requestReset.isPending} loadingLabel="Sending reset link">
                      Send reset link
                    </Button>
                  </div>
                </Form>
              )}

              <p className="mt-20 text-sm text-ink-2">
                Remembered your password?{' '}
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
