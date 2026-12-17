import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router';
import { BrandMark } from '../components/BrandMark';
import { Button, TextField } from '../components/ui';
import { Form } from '../components/ui/Form';
import { useSession } from '../session/session';
import { homeFor } from '../shell/nav';

export function ForgotPassword() {
  const { status, me } = useSession();
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);

  if (status === 'signed-in' && me) return <Navigate to={homeFor(me.user.role)} replace />;

  function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) {
      setError('Enter the email address of your account.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setError('Enter a valid email address.');
      return;
    }
    setError('');
    setSentTo(trimmed);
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
                  Enter the email linked to your landlord, administrator or tenant account to request a password reset link.
                </p>
              </div>
              <div className="relative z-10 mt-32 rounded-control border border-on-beam/15 bg-on-beam/10 p-12">
                <p className="text-sm font-strong text-on-beam">Need immediate access?</p>
                <p className="mt-2 text-xs text-on-beam-2">Your building administrator can also reset credentials directly from Users and access.</p>
              </div>
            </div>
            <div className="flex flex-col justify-center bg-surface p-24 md:col-span-7 md:p-36">
              <div className="h-3 w-28 rounded-control bg-brick md:hidden" aria-hidden />
              <h1 className="lt-display mt-12 font-display text-2xl leading-[36px] text-ink md:mt-0">Reset password</h1>
              <p className="mt-8 text-md text-ink-2">
                We will send password reset instructions if an account matches your email.
              </p>

              {sentTo ? (
                <div className="mt-24 flex flex-col gap-16">
                  <div role="status" className="rounded-panel border border-concrete bg-plaster/70 p-16">
                    <p className="text-md font-strong text-ink">Reset instructions prepared</p>
                    <p className="mt-6 text-sm text-ink-2">
                      If {sentTo} is registered, a password reset link will arrive shortly.
                    </p>
                    <p className="mt-8 text-xs text-ink-2">
                      Frontend preview only: no email was dispatched.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-12">
                    <Link
                      to="/sign-in"
                      className="inline-flex h-40 items-center justify-center rounded-control bg-beam px-16 text-md font-strong text-on-beam hover:bg-beam-hover"
                    >
                      Back to sign in
                    </Link>
                    <Button type="button" variant="secondary" onClick={() => setSentTo(null)}>
                      Try another email
                    </Button>
                  </div>
                </div>
              ) : (
                <Form onSubmit={submit} className="mt-24 flex flex-col gap-16" noValidate>
                  <TextField
                    label="Email"
                    type="email"
                    autoComplete="email"
                    required
                    error={error || undefined}
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                  />
                  <div className="pt-8">
                    <Button type="submit" variant="primary" className="h-40 w-full">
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
