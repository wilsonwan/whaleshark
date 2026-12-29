import { Fragment, useContext, useMemo } from "react";
import type { EventData } from "@whaleshark/protocol";
import { quickReplyPieces } from "./quick-reply-pieces";
import { ThreadLinks } from "./thread-links";

/** The words of a quick reply. Names of threads are links where the page has these. */
export function QuickReplyText({ reply }: { reply: EventData<"quickReplies.changed"> }) {
  const Link = useContext(ThreadLinks)?.Link;
  const pieces = useMemo(() => quickReplyPieces(reply), [reply]);
  return pieces.map(({ text, thread }, index) =>
    Link && thread !== null ? (
      <Link key={index} id={thread}>
        {text}
      </Link>
    ) : (
      <Fragment key={index}>{text}</Fragment>
    ),
  );
}
