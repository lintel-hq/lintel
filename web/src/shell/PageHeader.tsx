import type { ReactNode } from 'react';
import { Link } from 'react-router';

export interface Crumb {
  to: string;
  label: string;
}

/** Parents only in the trail; the page title names the current place once. */
export function PageHeader({ title, crumbs, summary, actions }: { title: string; crumbs?: Crumb[]; summary?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-28 flex flex-wrap items-end justify-between gap-16 border-b border-concrete/70 pb-20">
      <div className="min-w-0">
        {crumbs?.length ? (
          <nav aria-label="Breadcrumb" className="mb-8 text-sm text-ink-2">
            <ol className="flex flex-wrap items-center gap-6">
              {crumbs.map((c, i) => (
                <li key={c.to} className="flex items-center gap-6">
                  {i > 0 ? <span aria-hidden>/</span> : null}
                  <Link to={c.to} className="lt-link font-regular text-ink-2">
                    {c.label}
                  </Link>
                </li>
              ))}
            </ol>
          </nav>
        ) : null}
        <h1 className="lt-display text-2xl leading-[34px] text-ink">{title}</h1>
        {summary ? <p className="mt-8 max-w-[72ch] text-md text-ink-2">{summary}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-8">{actions}</div> : null}
    </div>
  );
}
