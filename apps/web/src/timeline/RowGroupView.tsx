import { Fragment, memo, type ReactNode } from "react";
import type { SessionLinks } from "@whaleshark/protocol";
import { Suggestion } from "../composer";
import { CardSlot, MadeFiles, lineButton } from "../missions";
import { arrivalWords, requestTitle } from "../requests";
import type { Session } from "../sessions";
import { EditCards } from "./EditCards";
import { FailureLine } from "./FailureLine";
import { CleanupNotice, WorktreeSetupCard } from "./WorktreeSetupCard";
import { rowKey } from "./keep-rows";
import { RequestButton } from "./RequestButton";
import { RowMarks } from "./RowMarks";
import { mayHaveMore } from "./news";
import { Chevron, NewsLine, NewsText } from "./NewsLine";
import { OpenedPulls } from "./OpenedPulls";
import { placeOf, type DisplayRow, type RowGroup } from "./row-groups";
import { StepView, TurnDivider, WorkView, type RowLook } from "./Rows";
import { useKeepInPlace } from "../ui/keep-in-place";
import type { StepRow } from "./work";

export interface CardFacts {
  session: Session;
  links: SessionLinks | null;
}

/** The lines of what may be the first threads of a project. */
export interface FirstLines {
  /** The id of the item that they stand at. */
  item: string;
  /** When the person wrote last before them, in milliseconds since the epoch. */
  since: number;
}

export const hasCard = ({ rows }: RowGroup) =>
  rows.some((row) => row.kind === "request" || row.kind === "pulls");

export const RowGroupView = memo(function RowGroupView({
  group,
  cards,
  target,
  written,
  setupAfter,
  first,
  session,
  machine,
  toggled,
  onToggle,
  toggleReports,
  ...look
}: RowLook & {
  group: RowGroup;
  /** Null for a group without a card, so that it is not drawn again for them. */
  cards: CardFacts | null;
  /** The place the person asked to go to, when it is in this group. */
  target: number | null;
  /** The id of the last message the person wrote, when it is in this group. */
  written: string | null;
  setupAfter?: string;
  /** The lines of what may be the first threads of the project, when they are in this group. */
  first: FirstLines | null;
  session: string;
  machine: string;
  toggled: ReadonlyMap<string, boolean>;
  toggleReports: (id: string) => void;
  onToggle: (steps: readonly StepRow[], open: boolean) => void;
}) {
  const keep = useKeepInPlace();
  function show(row: DisplayRow): ReactNode {
    switch (row.kind) {
      case "reports":
        return (
          <button
            key={rowKey(row)}
            type="button"
            aria-expanded={row.open}
            data-reports=""
            data-seq={row.open ? undefined : row.seq}
            className={lineButton + " self-start text-small text-muted"}
            onClick={() => keep(() => toggleReports(row.id))}
          >
            {row.count === 1 ? "1 earlier report" : row.count + " earlier reports"}
            <Chevron open={row.open} />
          </button>
        );
      case "request": {
        const request = cards?.session.state === "needs-you" ? cards.session.request : null;
        return (
          cards &&
          request && (
            <div key={`request:${request.id}:${row.seq}`} data-seq={row.seq} className="min-w-0">
              <RequestButton
                id={request.id}
                title={
                  row.item?.kind === "request"
                    ? requestTitle(row.item.details, cards.session.agentName)
                    : arrivalWords[request.kind]
                }
              />
            </div>
          )
        );
      }
      case "changes":
        return (
          <EditCards
            key={rowKey(row) + ":" + look.mode}
            edits={row.edits}
            full={look.mode === "Full"}
          />
        );
      case "work":
        return (
          <WorkView key={rowKey(row)} row={row} {...look} toggled={toggled} onToggle={onToggle} />
        );
      case "news":
        return (
          <Fragment key={rowKey(row)}>
            {row.mark && <RowMarks mark={row.mark} now={look.now} />}
            {row.divider && <TurnDivider words={row.divider} />}
            <div data-seq={placeOf(row) ?? undefined} className="flex min-w-0 flex-col gap-3">
              <NewsLine
                news={row.news}
                notes={row.notes}
                leads={row.leads}
                isMore={mayHaveMore(row)}
              >
                {() =>
                  row.rows.map((inner) =>
                    inner.kind === "entry" && inner.item.kind === "user" ? (
                      <NewsText key={rowKey(inner)} text={inner.item.text} />
                    ) : (
                      show(inner)
                    ),
                  )
                }
              </NewsLine>
            </div>
          </Fragment>
        );
      case "pulls":
        return (
          cards && (
            <OpenedPulls key={rowKey(row)} session={cards.session} row={row} links={cards.links} />
          )
        );
      case "made":
        return <MadeFiles key={rowKey(row)} files={row.files} more={row.more} />;
      case "card":
        return <CardSlot key={rowKey(row)} card={row.card.key} />;
      case "failures":
        return <FailureLine key={rowKey(row)} row={row} now={look.now} />;
      case "files":
        return <StepView key={rowKey(row)} row={row} {...look} />;
      case "entry":
        return (
          <Fragment key={rowKey(row)}>
            {row.mark && <RowMarks mark={row.mark} now={look.now} />}
            {row.item.kind === "notice" && row.item.cacheCleanup ? (
              <CleanupNotice
                session={session}
                cleanup={row.item.cacheCleanup}
                text={row.item.text}
                seq={row.item.seq}
              />
            ) : (
              <StepView
                row={row}
                {...look}
                target={row.item.seq === target}
                firstSince={row.item.id === first?.item ? first.since : null}
              />
            )}
            {row.item.id === setupAfter && <WorktreeSetupCard session={session} />}
            {row.item.id === written && (
              <Suggestion
                key={JSON.stringify([machine, session])}
                session={session}
                machine={machine}
              />
            )}
          </Fragment>
        );
    }
  }
  return (
    <div
      data-rows=""
      // Contained, so that a change in one group costs the browser no work in the others. The wide
      // margin is for what stands out of the column, which would be cut otherwise.
      className="flex min-w-0 flex-col gap-[16px] contain-content [overflow-clip-margin:100vw] empty:hidden"
    >
      {group.rows.map(show)}
    </div>
  );
});
