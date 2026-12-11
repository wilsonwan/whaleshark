import { useId, type ReactNode } from "react";

/** A group of settings: a title and a card of rows. Every settings page is made of these. */
export function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-micro text-subtle uppercase">
        {title}
      </h3>
      <div className="flex flex-col divide-y divide-line rounded-lg border border-line bg-elevated">
        {children}
      </div>
    </section>
  );
}

/** One setting: its name, an optional description, and its control at the right end. */
export function SettingsRow({
  name,
  description,
  control,
  failure,
}: {
  name: string;
  description?: ReactNode;
  /** Receives the id of the name, to label the control with. */
  control: (nameId: string) => ReactNode;
  failure?: string | null;
}) {
  const id = useId();
  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-4 px-3.5 py-2.5">
        <div className="flex min-w-0 flex-1 flex-col">
          <span id={id} className="text-ui font-medium">
            {name}
          </span>
          {description ? (
            <span className="min-w-0 truncate text-small text-muted">{description}</span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center">{control(id)}</div>
      </div>
      {failure ? (
        <p role="alert" className="px-3.5 pb-2.5 text-small text-error wrap-anywhere">
          {failure}
        </p>
      ) : null}
    </div>
  );
}

/** The groups of a page, 20px apart. */
export function SettingsPageBody({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-5">{children}</div>;
}
