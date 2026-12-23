import { Pencil } from "lucide-react";
import type { ReactNode } from "react";
import { IconButton } from "./IconButton";

/** What an item says, with its details in a quiet column beside it, or below it without the room. */
export function ItemColumns({ main, aside }: { main: ReactNode; aside: ReactNode }) {
  return (
    <div className="grid gap-x-12 gap-y-5 @3xl:grid-cols-[minmax(0,1fr)_14rem]">
      <div className="flex max-w-215 min-w-0 flex-col gap-4">{main}</div>
      <aside
        aria-label="Details"
        className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] content-start gap-x-6 gap-y-3 border-t border-line pt-3 @3xl:grid-cols-1 @3xl:border-t-0 @3xl:pt-0"
      >
        {aside}
      </aside>
    </div>
  );
}

/** One of the `aside` details of an `ItemColumns`. */
export function DetailSection({
  title,
  empty = false,
  edit,
  children,
}: {
  title: string;
  /** Says "None" beside the title in place of the content. */
  empty?: boolean;
  edit?: { label: string; run?: () => void; disabled?: boolean; icon?: ReactNode };
  children?: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-1">
      <h3 className="flex min-h-7 items-center gap-2 text-small text-muted">
        {title}
        {empty && <span>None</span>}
        {edit?.run && (
          <IconButton
            label={edit.label}
            className="ml-auto"
            icon={edit.icon ?? <Pencil />}
            disabled={edit.disabled}
            onClick={edit.run}
          />
        )}
      </h3>
      {!empty && children}
    </section>
  );
}
