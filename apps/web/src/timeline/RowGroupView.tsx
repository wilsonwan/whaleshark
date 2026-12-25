import { Fragment, memo, type ComponentProps, type ReactNode } from "react";
import type { SessionLinks } from "@whaleshark/protocol";
import { Suggestion } from "../composer";
import { RequestCard } from "../requests";
import type { Session } from "../sessions";
import { EditCards } from "./EditCards";
import { rowKey } from "./keep-rows";
import type { RequestItem } from "./model";
import { NewsLine, NewsText } from "./NewsLine";
import { OpenedPulls } from "./OpenedPulls";
import { placeOf, type RowGroup } from "./row-groups";
import { StepView, WorkView, type RowLook } from "./Rows";
import type { StepRow, TimelineRow } from "./work";

/** What only cards show. It can change with every part of an answer. */
export interface CardFacts {
  session: Session;
  links: SessionLinks | null;
  /** The open request as the conversation tells it, when it holds its item. */
  known: RequestItem["details"] | undefined;
  waiting: ComponentProps<typeof RequestCard>["waiting"];
}

export const hasCard = ({ rows }: RowGroup) =>
  rows.some((row) => row.kind === "request" || row.kind === "pulls");

export const RowGroupView = memo(function RowGroupView({
  group,
  cards,
  newest,
  target,
  written,
  session,
  machine,
  working,
  since,
  toggled,
  onToggle,
  ...look
}: RowLook & {
  group: RowGroup;
  /** Null for a group without a card, so that it is not drawn again for them. */
  cards: CardFacts | null;
  /** The row the conversation ends with, when it is in this group. */
  newest: TimelineRow | null;
  /** The place the person asked to go to, when it is in this group. */
  target: number | null;
  /** The id of the last message the person wrote, when it is in this group. */
  written: string | null;
  session: string;
  machine: string;
  working: boolean;
  since: number | undefined;
  toggled: ReadonlyMap<string, boolean>;
  onToggle: (steps: readonly StepRow[], open: boolean) => void;
}) {
  function show(row: TimelineRow): ReactNode {
    switch (row.kind) {
      case "request": {
        const request = cards?.session.state === "needs-you" ? cards.session.request : null;
        return (
          cards &&
          request && (
            <div key={`request:${request.id}:${row.seq}`} data-seq={row.seq} className="min-w-0">
              <RequestCard
                session={cards.session}
                request={request}
                known={cards.known}
                waiting={cards.waiting}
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
          <WorkView
            key={rowKey(row)}
            row={row}
            {...look}
            working={working}
            newest={row === newest}
            since={since}
            toggled={toggled}
            onToggle={onToggle}
          />
        );
      case "news":
        return (
          <div
            key={rowKey(row)}
            data-seq={placeOf(row) ?? undefined}
            className="flex min-w-0 flex-col gap-3"
          >
            <NewsLine news={row.news}>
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
        );
      case "pulls":
        return (
          cards && (
            <OpenedPulls key={rowKey(row)} session={cards.session} row={row} links={cards.links} />
          )
        );
      case "files":
        return <StepView key={rowKey(row)} row={row} {...look} />;
      case "entry":
        return (
          <Fragment key={rowKey(row)}>
            <StepView row={row} {...look} target={row.item.seq === target} />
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
