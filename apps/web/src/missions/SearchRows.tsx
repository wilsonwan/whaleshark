import type { ReactNode } from "react";
import { Dot, newSessionTitle, sinceText } from "../sessions";
import { cx } from "../ui/classes";
import { FoundName } from "../ui/FoundName";
import { MissionIcon } from "./Icon";
import type { KnownMission, KnownThread } from "./search";
import { ThreadSign } from "./ThreadSign";
import { threadWords } from "./threads";

const ageClass = "w-12 shrink-0 text-right text-meta text-muted";

function Reason({ text }: { text: string | undefined }) {
  return text ? (
    <span className="line-clamp-2 wrap-anywhere text-small text-muted">
      <FoundName text={text} />
    </span>
  ) : null;
}

/** What a search shows of a project. */
export function MissionFound({
  mission,
  words,
  reason,
  now,
  computer,
}: {
  mission: KnownMission;
  words: readonly string[];
  /** What has the words when its name does not. */
  reason: string | undefined;
  now: number;
  /** Where it is, when that has to be said. */
  computer: ReactNode;
}) {
  const { name, icon, color, needsYou, archivedAt, active } = mission;
  const isArchived = archivedAt !== null;
  return (
    <>
      <MissionIcon icon={icon} color={color} className={isArchived ? "opacity-70" : ""} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cx("truncate", isArchived && "text-muted")}>
          <FoundName text={name} words={words} />
        </span>
        <Reason text={reason} />
      </span>
      {computer}
      {isArchived ? (
        <span className="shrink-0 text-meta text-muted">Archived</span>
      ) : (
        needsYou > 0 && (
          <span className="shrink-0 text-small text-highlight-icon">{needsYou} for you</span>
        )
      )}
      <span className={ageClass}>{sinceText(archivedAt ?? active, now)}</span>
    </>
  );
}

function Sign({ thread: { look, session, archivedAt } }: { thread: KnownThread }) {
  if (look) return <ThreadSign {...look} />;
  if (archivedAt !== null) return <ThreadSign state="archived" failed={false} looks={false} />;
  const isWorking = session?.state === "working" || !!session?.hold;
  return (
    <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
      {session?.request ? <Dot look="asks" /> : isWorking ? <Dot look="working" /> : null}
    </span>
  );
}

/** What a search shows of a thread. In a search of one project its state stands for the project. */
export function ThreadFound({
  thread,
  words,
  reason,
  now,
  isWithin,
}: {
  thread: KnownThread;
  words: readonly string[];
  /** What has the words when neither its name nor that of its project does. */
  reason: string | undefined;
  now: number;
  isWithin: boolean;
}) {
  const { name, mission, look, opens, unread, archivedAt, active } = thread;
  const state = look && threadWords(look);
  const quiet = archivedAt !== null || look?.state === "resolved";
  return (
    <>
      <Sign thread={thread} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline">
          <span className={cx("min-w-0 truncate", (quiet || !name) && "text-muted")}>
            <FoundName text={name || newSessionTitle} words={words} />
          </span>
          {!isWithin && (
            <>
              <span className="shrink-0 whitespace-pre text-muted"> · </span>
              <span className="max-w-[40%] shrink-0 truncate text-muted">
                <FoundName text={mission.name} />
              </span>
            </>
          )}
        </span>
        <Reason text={reason} />
      </span>
      {unread && <Dot look="unread" title="New" />}
      {unread && <span className="sr-only">unread</span>}
      {state && (
        <span className={isWithin || opens === null ? "shrink-0 text-meta text-muted" : "sr-only"}>
          {state}
        </span>
      )}
      {opens !== null && (
        <span className={ageClass}>{active > 0 && sinceText(archivedAt ?? active, now)}</span>
      )}
    </>
  );
}
