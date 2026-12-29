import { useSyncExternalStore } from "react";
import { missionsOf, openMission, useSource } from "../sessions";
import { Revealed } from "../ui/Revealed";
import type { ApprovalDetails } from "./model";

const nothing = () => () => {};

/**
 * The title of a request to write to another project. The name of that leads to it. It is no
 * button, because browsers do not break the lines of a button as those of the words around it.
 */
export function MessageTitle({
  title,
  machine,
  to: { mission, title: name },
}: {
  title: string;
  machine: string;
  to: NonNullable<ApprovalDetails["message"]>;
}) {
  const store = missionsOf(useSource(), machine);
  const isHere = useSyncExternalStore(
    store?.subscribe ?? nothing,
    () => store?.missions().rows.has(mission) ?? false,
    () => false,
  );
  const open = () => openMission(machine, mission);
  const at = title.lastIndexOf(name);
  if (!isHere || at < 0) return <Revealed text={title} />;
  return (
    <>
      <Revealed text={title.slice(0, at)} />
      <span
        role="link"
        tabIndex={0}
        className="relative cursor-pointer rounded-mark text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent"
        onClick={open}
        onKeyDown={(event) => {
          if (event.key === "Enter") open();
        }}
      >
        <Revealed text={name} />
      </span>
      <Revealed text={title.slice(at + name.length)} />
    </>
  );
}

/** The message that a yes sends, to the letter. */
export function MessageAsked({ details: { subject } }: { details: ApprovalDetails }) {
  if (subject.kind !== "tool" || subject.input === null) return null;
  return (
    <figure className="flex min-h-20 min-w-0 flex-col rounded-row bg-control px-3 py-2">
      <figcaption className="text-small text-muted">Message</figcaption>
      <p className="-mx-3 mt-0.5 min-h-0 overflow-y-auto px-3 whitespace-pre-wrap text-primary wrap-anywhere select-text">
        <Revealed text={subject.input} />
      </p>
    </figure>
  );
}
