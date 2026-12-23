import type { SessionLinks } from "@whaleshark/protocol";
import { CircleDot } from "lucide-react";
import { useEffect, useState } from "react";
import { useConnection, useSource, type SessionSource } from "./data";
import { useIssueLink } from "./issue-link";
import type { Session } from "./model";
import { linkedPullColor, pullRequestIcons, pullRequestLook } from "./pull-request-look";
import { ready } from "./ready";

export interface LinkedItem {
  kind: "issue" | keyof typeof pullRequestIcons;
  number: number;
  title: string;
  color: string;
  state: string;
}

export const linkedItemIcons = { issue: CircleDot, ...pullRequestIcons };

export function linkedItems({ pulls, issues }: SessionLinks): LinkedItem[] {
  return [
    ...pulls.map((pull) => ({
      kind: pull.state,
      number: pull.number,
      title: pull.title,
      color: linkedPullColor(pull),
      state: pull.state,
    })),
    ...issues.map(({ number, title, state }) => ({
      kind: "issue" as const,
      number,
      title,
      color: "text-muted",
      state,
    })),
  ];
}

/**
  The pull requests and issues of a session, as its list row shows them. The title is empty for a
  server that lists no links.
*/
export function useLinkedItems(session: Session): readonly LinkedItem[] {
  const source = useSource();
  const connected = ready(useConnection());
  const started = useIssueLink(session);
  const { id, links, pullRequest } = session;
  const some = !!links && links.pulls + links.issues > 0;
  const summary = JSON.stringify([links, pullRequest]);
  const [held, setHeld] = useState<{
    source: SessionSource;
    session: string;
    items: readonly LinkedItem[];
  }>();
  useEffect(() => {
    if (!some || !connected) return;
    let live = true;
    void source.links("links.list", { session: id }).then((outcome) => {
      if (live && outcome.ok) setHeld({ source, session: id, items: linkedItems(outcome.value) });
    });
    return () => {
      live = false;
    };
  }, [source, id, some, connected, summary]);
  if (some && held?.source === source && held.session === id) return held.items;
  const look = pullRequest && pullRequestLook({ pullRequest });
  return [
    ...(look
      ? [
          {
            kind: pullRequest.state,
            number: pullRequest.number,
            title: "",
            color: look.color,
            state: pullRequest.state,
          },
        ]
      : []),
    ...(!links && started
      ? [
          {
            kind: "issue" as const,
            number: started.number,
            title: "",
            color: "text-muted",
            state: started.state,
          },
        ]
      : []),
  ];
}
