import { useId, type ReactNode } from "react";

/** One line of the form: what it is on the left, its control on the right or below. */
export function Line({
  label,
  hint,
  error,
  below,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | undefined;
  /** What takes the whole width under the line. */
  below?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-h-8.5 flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <span aria-hidden className="flex flex-col">
          {label}
          {hint && <span className="text-small text-muted">{hint}</span>}
        </span>
        <div className="flex max-w-full min-w-0 flex-wrap items-center justify-end gap-1.5">
          {children}
        </div>
      </div>
      {below}
      <FieldError error={error} />
    </div>
  );
}

export function Part({
  title,
  note,
  children,
}: {
  title: string;
  note?: string | undefined;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 id={id} className="font-semibold">
          {title}
        </h3>
        <span role="status" className="text-small text-primary">
          {note}
        </span>
      </div>
      {children}
    </section>
  );
}

export function FieldError({ id, error }: { id?: string; error?: string | undefined }) {
  return error ? (
    <p id={id} role="alert" className="text-small text-error">
      {error}
    </p>
  ) : null;
}
