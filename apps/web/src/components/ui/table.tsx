import { ArrowRight } from "lucide-react";
import Link from "next/link";
import {
  Children,
  cloneElement,
  isValidElement,
  useId,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import { cn } from "@authometry/ui";

type CellRole = "cell" | "columnheader";
type CellProps = { role?: string; id?: string; "aria-label"?: string; children?: ReactNode };

/**
 * Gives each direct child a table-cell role. Plain elements take the role themselves so the
 * grid layout is untouched; anything else is wrapped in a box that does not affect layout.
 */
function asCells(children: ReactNode, role: CellRole, firstCellId?: string): ReactNode {
  return Children.toArray(children).map((child, index) => {
    const id = index === 0 ? firstCellId : undefined;
    if (isValidElement(child) && typeof child.type === "string") {
      const element = child as ReactElement<CellProps>;
      if (element.props.role) return element;
      const empty = role === "columnheader" && Children.count(element.props.children) === 0;
      return cloneElement(element, {
        role,
        ...(id && !element.props.id ? { id } : {}),
        ...(empty && !element.props["aria-label"] ? { "aria-label": "Actions" } : {}),
      });
    }
    return (
      <span className="contents" id={id} key={index} role={role}>
        {child}
      </span>
    );
  });
}

/**
 * Dense, Geist-style data list. Columns are a CSS grid template applied to the header and
 * every row, so cells stay aligned without `<table>` layout constraints on small screens.
 * ARIA table roles keep it navigable as a table for assistive technology.
 */
export function Table({
  children,
  className,
  columns,
  label,
}: {
  children: ReactNode;
  className?: string;
  columns: string;
  label?: string;
}) {
  return (
    <div
      aria-label={label}
      className={cn(
        "overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-raised)]",
        className,
      )}
      role="table"
      style={{ "--table-columns": columns } as CSSProperties}
    >
      {children}
    </div>
  );
}

export function TableHeader({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "hidden h-10 items-center gap-4 border-b border-[var(--border)] bg-[var(--surface-subtle)] px-4 text-xs font-medium text-[var(--text-secondary)] lg:grid lg:[grid-template-columns:var(--table-columns)] lg:pr-9",
        className,
      )}
      role="row"
    >
      {asCells(children, "columnheader")}
    </div>
  );
}

const rowClass =
  "group virtualized-row row-link relative grid min-h-14 items-center gap-x-4 gap-y-1 border-b border-[var(--border)] px-4 py-2.5 last:border-0 lg:pr-9 lg:[grid-template-columns:var(--table-columns)]";

export function TableRow({
  children,
  className,
  href,
  mobileColumns = "minmax(0,1fr) auto",
  arrow = true,
}: {
  children: ReactNode;
  className?: string;
  href?: string;
  mobileColumns?: string;
  arrow?: boolean;
}) {
  const labelId = useId();
  const style = { "--mobile-columns": mobileColumns } as CSSProperties;
  const classes = cn(
    rowClass,
    "[grid-template-columns:var(--mobile-columns)]",
    href && "has-[a:focus-visible]:bg-[var(--surface-hover)]",
    className,
  );
  if (!href)
    return (
      <div className={classes} role="row" style={style}>
        {asCells(children, "cell")}
      </div>
    );
  // The row stays a row; one link stretched across it keeps the whole row clickable and
  // takes its name from the first cell.
  return (
    <div className={classes} role="row" style={style}>
      {asCells(children, "cell", labelId)}
      <span className="contents" role="cell">
        <Link
          aria-labelledby={labelId}
          className="absolute inset-0 focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:outline-none focus-visible:ring-inset"
          href={href}
        />
        {arrow && (
          <ArrowRight
            aria-hidden="true"
            className="row-arrow pointer-events-none absolute top-1/2 right-3 hidden size-3.5 -translate-y-1/2 text-[var(--text-tertiary)] lg:block"
          />
        )}
      </span>
    </div>
  );
}

/** Results footer showing count and optional pagination/loading state. */
export function TableFooter({ children }: { children: ReactNode }) {
  return (
    <div
      className="flex min-h-10 items-center justify-between gap-3 border-t border-[var(--border)] bg-[var(--surface-subtle)] px-4 py-2 text-xs text-[var(--text-secondary)]"
      role="row"
    >
      <div className="contents" role="cell">
        {children}
      </div>
    </div>
  );
}
