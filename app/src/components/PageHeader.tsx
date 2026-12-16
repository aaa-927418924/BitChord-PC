import type { ReactNode } from 'react';
import { BackButton } from './BackButton';

/** The page title row (report §1, `.header-nav`), with a way back on sub-pages. */
export function PageHeader({
  title,
  back = false,
  fallback,
  actions,
}: {
  title: string;
  back?: boolean;
  fallback?: string;
  /** Optional controls aligned to the trailing edge of the title row. */
  actions?: ReactNode;
}) {
  return (
    <div className="mx-(--body-gutter) pt-8">
      <div className="flex items-center gap-3">
        {back && <BackButton fallback={fallback} />}
        <h1 className="min-w-0 type-header-emphasized">{title}</h1>
        {actions && <div className="ms-auto flex flex-none items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}
