import { useState } from "react";
import { useSource } from "../sessions";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { Tabs } from "../ui/Tabs";
import { beginMessage, openById, useCall } from "./act";
import { Decisions } from "./Decisions";
import { Now } from "./Now";
import { Failure, ItemRow } from "./rows";
import { Rules } from "./Rules";
import type { MissionDetail, Missions } from "../sessions";
import type { ShownMission, useSessionsOf, WaitingSession } from "./use";
import { partWords, progressWords } from "./words";

type Tab = "now" | "decisions" | "done" | "rules";

export function Pane({
  shown,
  sessions,
  away,
  needsYou,
  toChat,
}: {
  shown: ShownMission;
  sessions: ReturnType<typeof useSessionsOf>;
  away: readonly WaitingSession[];
  /** How many things wait for the person, on every computer. */
  needsYou: number;
  toChat: () => void;
}) {
  const source = useSource();
  const [tab, setTab] = useState<Tab>("now");
  const { store, row, detail, failure, offline } = shown;
  if (!detail)
    return failure ? (
      <div role="alert" className="flex flex-col items-start gap-2 p-5 text-small">
        {failure}
        <Button size="small" onClick={() => store.retry(row.id)}>
          Try again
        </Button>
      </div>
    ) : (
      <p className="p-5 text-small text-muted">{offline ? "Disconnected." : "Loading…"}</p>
    );
  const { session, archivedAt } = detail.mission;
  const disabled = offline || archivedAt !== null;
  const write =
    session === null || disabled
      ? undefined
      : (text: string) => {
          toChat();
          beginMessage(source, sessions.whole(session), text);
        };
  const { newDecisions } = row.data;
  return (
    <div className="flex min-w-0 flex-col gap-4 p-5">
      <Goal store={store} detail={detail} data={row.data} offline={offline} write={write} />
      <Tabs
        aria-label="Project"
        value={tab}
        onValueChange={setTab}
        tabs={[
          {
            value: "now",
            label: (
              <>Now{needsYou > 0 && <span className="text-highlight-icon"> {needsYou}</span>}</>
            ),
            name: needsYou ? `Now, ${needsYou} for you` : "Now",
            panel: (
              <Now
                store={store}
                detail={detail}
                sessions={sessions}
                away={away}
                disabled={disabled}
                toChat={toChat}
              />
            ),
          },
          {
            value: "decisions",
            label: (
              <>
                Decisions{newDecisions > 0 && <span className="text-working"> {newDecisions}</span>}
              </>
            ),
            name: newDecisions ? `Decisions, ${newDecisions} new` : "Decisions",
            panel: (
              <Decisions
                store={store}
                detail={detail}
                disabled={disabled}
                onChange={write && (({ what }) => write(`About your decision “${what}”: `))}
              />
            ),
          },
          {
            value: "done",
            label: "Done",
            panel: <Done detail={detail} sessions={sessions} />,
          },
          {
            value: "rules",
            label: "Rules",
            panel: <Rules store={store} detail={detail} offline={offline} disabled={disabled} />,
          },
        ]}
      />
    </div>
  );
}

function Goal({
  store,
  detail: { mission },
  data,
  offline,
  write,
}: {
  store: Missions;
  detail: MissionDetail;
  data: ShownMission["row"]["data"];
  offline: boolean;
  write: ((text: string) => void) | undefined;
}) {
  const { failure, busy, call } = useCall(store);
  const { goal, reached, endless, archivedAt, id } = mission;
  const { done, total } = data;
  return (
    <section aria-label="Goal" className="flex min-w-0 flex-col gap-2">
      {archivedAt !== null && (
        <div className="flex flex-wrap items-center gap-2 text-small text-muted">
          This project is archived.
          <Button
            size="small"
            disabled={offline || busy}
            onClick={() => void call("missions.archive", { id, archived: false })}
          >
            Bring back
          </Button>
          <Failure>{failure}</Failure>
        </div>
      )}
      <h2 className="text-small text-muted">Goal</h2>
      <p className="max-h-40 overflow-y-auto whitespace-pre-wrap wrap-anywhere">
        <Revealed text={goal} controls />
      </p>
      {reached ? (
        <div className="flex min-w-0 flex-col gap-2">
          <p className="flex items-center gap-2.5 font-medium">
            <span aria-hidden data-mark="done" className="size-2 rounded-full bg-done" />
            Goal reached
          </p>
          <p className="max-h-60 overflow-y-auto text-small whitespace-pre-wrap text-muted wrap-anywhere">
            <Revealed text={reached.how} controls />
          </p>
          {write && reached.next.length > 0 && (
            <ul aria-label="What could come next" className="flex flex-col gap-1">
              {reached.next.map((next) => (
                <ItemRow
                  key={next}
                  tone="next"
                  title={next}
                  onOpen={() => write(`Go on with this: ${next}`)}
                />
              ))}
            </ul>
          )}
        </div>
      ) : (
        <>
          {!endless && total > 0 && (
            <div aria-hidden className="mt-1 h-1 overflow-hidden rounded-full bg-line-strong">
              <div
                className="h-full rounded-full bg-done transition-[width]"
                style={{ width: `${(done / total) * 100}%` }}
              />
            </div>
          )}
          <p className="text-small text-muted">{progressWords(data)}</p>
        </>
      )}
    </section>
  );
}

function Done({
  detail: { parts },
  sessions,
}: {
  detail: MissionDetail;
  sessions: ReturnType<typeof useSessionsOf>;
}) {
  const source = useSource();
  const done = parts
    .filter(({ state }) => state === "done")
    .sort((a, b) => b.updatedAt - a.updatedAt);
  if (!done.length) return <p className="text-small text-muted">No part is done yet.</p>;
  return (
    <ul aria-label="Done" className="flex flex-col gap-1.5">
      {done.map((part) => (
        <ItemRow
          key={part.id}
          tone="done"
          title={part.title}
          detail={partWords(part, undefined, 0)}
          onOpen={
            part.session === null
              ? undefined
              : () => openById(source, sessions.whole(part.session!))
          }
        />
      ))}
    </ul>
  );
}
