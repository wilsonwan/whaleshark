import type { ReactNode } from "react";
import { ConnectionIcon } from "../machines";
import { type JoinedProject, type Project, projectOn, SourceProvider } from "../sessions";
import { Button } from "../ui/Button";
import { bringTo, useBringing, wayToBring } from "./bringing";
import { BringingState } from "./BringingState";
import { type Computer, useComputers } from "./computers";

const rowClass = "flex min-h-11 items-center gap-4 px-3.5 py-1.5";

/** The computers of a project, and those it can come to. */
export function ProjectComputers({
  entry,
  row,
}: {
  entry: JoinedProject;
  /** What stands for a computer that has the project. */
  row: (project: Project, computer: Computer) => ReactNode;
}) {
  const computers = useComputers();
  const list = useBringing();
  const way = wayToBring(entry);
  const inOrder = computers.toSorted(
    (a, b) => Number(!projectOn(entry, a.id)) - Number(!projectOn(entry, b.id)),
  );
  const comingTo = (machine: string) =>
    way && list.find((one) => one.machine === machine && one.key === way.key);
  const missing = way
    ? computers.filter(({ id }) => !projectOn(entry, id) && !comingTo(id)).map(({ id }) => id)
    : [];
  return (
    <div role="group" aria-label={`Computers with ${entry.name}`} className="flex flex-col">
      {entry.address !== undefined && (
        <p className="px-3.5 py-1 font-code text-code text-muted wrap-anywhere">{entry.address}</p>
      )}
      {inOrder.map((computer) => {
        const { id, name, isReady, source } = computer;
        const project = projectOn(entry, id);
        const coming = comingTo(id);
        if (!project && !way) return null;
        return (
          <SourceProvider key={id} source={source}>
            {project ? (
              row(project, computer)
            ) : (
              <div className={rowClass}>
                <ConnectionIcon machine={id} className="size-4 text-muted" />
                <span className="min-w-0 truncate text-ui">{name}</span>
                {coming ? (
                  <BringingState entry={coming} isReady={isReady} />
                ) : (
                  <Button
                    size="small"
                    className="ml-auto"
                    aria-label={`Add ${entry.name} on ${name}`}
                    onClick={() => bringTo([id], entry)}
                  >
                    Add
                  </Button>
                )}
              </div>
            )}
          </SourceProvider>
        );
      })}
      {missing.length > 1 && (
        <Button
          size="small"
          className="mx-3.5 my-1 self-end"
          onClick={() => bringTo(missing, entry)}
        >
          Add everywhere
        </Button>
      )}
    </div>
  );
}

/** The other computers that a repository is on its way to. */
export function ComingTo({ address }: { address: string }) {
  const key = wayToBring({ address })?.key;
  const list = useBringing().filter((one) => one.key === key);
  return useComputers().flatMap(({ id, name, isReady, source }) => {
    const entry = list.find(({ machine }) => machine === id);
    return entry ? (
      <SourceProvider key={id} source={source}>
        <div className={rowClass}>
          <ConnectionIcon machine={id} className="size-4 text-muted" />
          <span className="min-w-0 truncate text-ui">{name}</span>
          <BringingState entry={entry} isReady={isReady} />
        </div>
      </SourceProvider>
    ) : (
      []
    );
  });
}
