import type { SessionLinks } from "@whaleshark/protocol";
import { useEffect } from "react";
import { linkKey, openPull, pullState, tones, useLinks } from "../links";
import { linkedPullColor, pullRequestIcons, useSource, type Session } from "../sessions";
import { useToolsPaneBeside } from "../shell";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { pullKey, type OpenedPullsRow } from "./opened-pulls";

/** Reads the session's links, and keeps them up to date, for all the cards of a conversation. */
export function PullsReader({
  session,
  onRead,
}: {
  session: Session;
  onRead: (links: SessionLinks | null) => void;
}) {
  const { links } = useLinks(session);
  useEffect(() => onRead(links), [links, onRead]);
  return null;
}

/** The pull requests an agent opened in one turn, as they stand now. */
export function OpenedPulls({
  session,
  row,
  links,
}: {
  session: Session;
  row: OpenedPullsRow;
  links: SessionLinks | null;
}) {
  const source = useSource();
  const beside = useToolsPaneBeside();
  const shown = row.pulls.flatMap(
    (opened) =>
      links?.pulls.find(
        ({ repository, number }) => pullKey({ ...repository, number }) === pullKey(opened),
      ) ?? [],
  );
  if (shown.length === 0) return null;
  return (
    <ul
      data-pulls-at={row.seq}
      aria-label={shown.length === 1 ? "Pull request opened" : "Pull requests opened"}
      className="min-w-0 overflow-hidden rounded-card border border-line"
    >
      {shown.map((pull) => {
        const Icon = pullRequestIcons[pull.state];
        const { text, tone } = pullState(pull);
        const words = (
          <>
            <Icon
              aria-hidden
              data-icon={pull.state}
              className={cx("size-4 shrink-0 stroke-[1.75]", linkedPullColor(pull))}
            />
            <span className="min-w-0 truncate" title={pull.title}>
              <Revealed controls text={pull.title} />
            </span>
            <span className="shrink-0 text-muted">#{pull.number}</span>
            <span className={cx("ml-auto shrink-0 text-small", tones[tone])}>{text}</span>
          </>
        );
        const line = "flex min-h-10 w-full min-w-0 items-center gap-2.5 px-3.5 py-2 text-left";
        return (
          <li key={linkKey("pullRequest", pull)} className="border-line not-first:border-t">
            {beside ? (
              <button
                type="button"
                aria-label={`#${pull.number} ${pull.title}, ${text}`}
                onClick={() => openPull(source, session, pull)}
                className={cx(line, "outline-offset-[-2px] transition-colors hover:bg-hover")}
              >
                {words}
              </button>
            ) : (
              <div className={line}>{words}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
