import type { ReactNode, ThHTMLAttributes, TdHTMLAttributes, HTMLAttributes } from 'react';
import { cx } from './cx';

/** A data table. Square inside its panel; hairline rows; numbers right aligned. */
export function Table({ caption, children, className }: { caption: string; children: ReactNode; className?: string }) {
  return (
    <div role="region" aria-label={`${caption} scroll area`} tabIndex={0} className="w-full overflow-x-auto">
      <table className={cx('w-full border-collapse text-sm', className)}>
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}

export function Th({ numeric, className, ...rest }: ThHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean }) {
  return (
    <th
      scope="col"
      className={cx('h-40 whitespace-nowrap border-b border-concrete/70 bg-plaster/35 px-14 text-left align-middle text-sm font-label text-ink-2', numeric && 'text-right', className)}
      {...rest}
    />
  );
}

export function Td({ numeric, size = 'sm', className, ...rest }: TdHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean; size?: 'sm' | 'md' }) {
  return (
    <td
      className={cx('border-b border-concrete/55 px-14 py-10 align-middle text-ink', size === 'md' ? 'text-md' : 'text-sm', numeric && 'text-right tabular-nums', className)}
      {...rest}
    />
  );
}

export function Tr({ className, interactive, ...rest }: HTMLAttributes<HTMLTableRowElement> & { interactive?: boolean }) {
  return <tr className={cx(interactive && 'transition-[background-color] duration-100 hover:bg-beam-tint/45', className)} {...rest} />;
}
