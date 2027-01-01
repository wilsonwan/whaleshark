import { useRef } from "react";
import { openSession, ready, sessionOn, useSource, useFromSource } from "../sessions";
import { cut } from "../ui/cut";
import { Revealed } from "../ui/Revealed";
import type { SubagentItem } from "./model";
import { StepIcon } from "./Step";
import { StopSubagent } from "./StopSubagent";
import { LineEnd, statusLooks } from "./SubagentEnd";

/** A subagent on another computer. It opens the session there, where all that it did can be read. */
export function AwaySubagentLine({
  item,
  on,
}: {
  item: SubagentItem;
  on: NonNullable<SubagentItem["on"]>;
}) {
  const source = useSource();
  const machine = useFromSource((state) => sessionOn(state, on).machine);
  const session = useFromSource((state) => sessionOn(state, on).session || undefined);
  const place = useRef<HTMLElement>(null);
  const name = item.name ?? "Subagent";
  const runs = item.status === "running";
  const isAway = runs && machine !== undefined && !ready(machine.connection);
  const preview = item.result || session?.line?.text || item.progress?.summary;
  const content = (
    <>
      <StepIcon kind="subagent" status={statusLooks[item.status].icon} />
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="min-w-0 truncate">
          <Revealed text={name} controls />
        </span>{" "}
        <span className="min-w-0 flex-1 truncate text-muted">
          <Revealed text={on.name} controls />
          {isAway && " is away"}
        </span>{" "}
        <LineEnd item={item} />
      </span>
    </>
  );
  const look = "flex w-full min-w-0 items-start gap-2 px-1.5 py-1.5 text-left text-small";
  return (
    <article
      ref={place}
      tabIndex={-1}
      className="-mx-1.5 grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-y-1 outline-none"
    >
      {session ? (
        <button
          type="button"
          onClick={() => openSession(source, session)}
          className={`${look} rounded-row hover:bg-hover`}
        >
          {content}
        </button>
      ) : (
        <div className={look}>{content}</div>
      )}
      {runs && session && !isAway && (
        <StopSubagent
          confirm
          name={name}
          enabled
          stop={() => source.stop(session.id)}
          fallbackFocus={place}
        />
      )}
      {(session || preview) && (
        <div className="col-span-full truncate px-1.5 text-small text-muted">
          <Revealed
            text={[
              session?.agentName ?? item.description,
              session?.model ?? item.model,
              preview && cut(preview, 160),
            ]
              .filter(Boolean)
              .join(" · ")}
            controls
          />
        </div>
      )}
      {item.error !== undefined && (
        <p className="col-span-full px-1.5 text-small whitespace-pre-wrap text-error wrap-anywhere">
          <Revealed text={item.error} controls />
        </p>
      )}
    </article>
  );
}
