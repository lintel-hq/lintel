import type { ApiProblem } from '../../api/client';
import { problemCopy } from '../../api/problems';

/**
 * An API failure: what happened and how to fix it, with the server reason.
 * A screen that knows the route's refusals passes its own copy and fix.
 */
export function ProblemNotice({ problem, action, copy, fix }: { problem: ApiProblem; action?: React.ReactNode; copy?: string; fix?: string }) {
  const message = copy ?? problemCopy(problem);
  return (
    <div role="alert" className="rounded-panel border border-danger/50 bg-danger-tint px-16 py-12">
      <p className="text-md font-strong text-danger">{message}</p>
      {problem.code !== 'NETWORK' && problem.code !== 'CONTRACT' && problem.detail.trim() !== message.trim() ? <p className="mt-2 text-sm text-ink">Server reason: {problem.detail}</p> : null}
      {fix ? <p className="mt-6 text-sm text-ink">{fix}</p> : null}
      {action ? <div className="mt-8">{action}</div> : null}
    </div>
  );
}

export function Loading({ label }: { label: string }) {
  return (
    <div role="status" className="flex flex-col gap-12 px-20 py-24">
      <span className="text-sm text-ink-2">{label}</span>
      <div className="flex flex-col gap-10" aria-hidden>
        <div className="h-14 w-1/3 animate-pulse rounded-control bg-plaster" />
        <div className="h-36 w-full animate-pulse rounded-control bg-plaster/80" />
        <div className="h-36 w-full animate-pulse rounded-control bg-plaster/65" />
        <div className="h-36 w-4/5 animate-pulse rounded-control bg-plaster/50" />
      </div>
    </div>
  );
}

/** Shared query feedback; callers retain their page-specific empty and not-found states. */
export function QueryState({ query, label }: { query: { isPending: boolean; error: unknown }; label: string }) {
  return <>{query.isPending ? <Loading label={label} /> : null}{query.error ? <ProblemNotice problem={query.error as ApiProblem} /> : null}</>;
}
