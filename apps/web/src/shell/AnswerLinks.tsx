import {
  conversationGitLink,
  gitCommitsFeature,
  gitCommitLookupFeature,
} from "@whaleshark/protocol";
import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { showInChanges } from "../changes";
import { repositoryKey } from "../forge";
import { useGitSource } from "../git";
import { showView, viewVisit } from "../history";
import { FollowAnswerLink } from "../markdown";
import { readSavedSetting } from "../saved-settings";
import { hasFeature, useSource, type Session } from "../sessions";

let cancelPending: (() => void) | undefined;

export function AnswerLinks({
  session,
  visible,
  children,
}: {
  session: Session;
  visible: boolean;
  children: ReactNode;
}) {
  const { machine, id, project } = session;
  const git = useGitSource(machine);
  const root = useSource();
  const source = root.forMachine?.(machine) ?? root;
  const pending = useRef<symbol | null>(null);
  const [notice, setNotice] = useState<ReactNode>(null);
  useEffect(() => {
    setNotice(null);
    return () => {
      if (pending.current) cancelPending?.();
    };
  }, [git, id, source, visible]);
  const follow = useCallback(
    (event: MouseEvent<HTMLAnchorElement>, href: string) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      cancelPending?.();
      setNotice(null);
      if (readSavedSetting("reader.gitLinks") !== "app") return;
      const link = conversationGitLink(href);
      if (!link) return;
      const connection = source.getConnection();
      if (
        link.kind === "commit" &&
        (!hasFeature(connection, gitCommitsFeature) ||
          !hasFeature(connection, gitCommitLookupFeature))
      )
        return;
      event.preventDefault();
      const token = Symbol();
      const visit = viewVisit();
      pending.current = token;
      cancelPending = () => {
        pending.current = null;
        cancelPending = undefined;
        setNotice(null);
      };
      const current = () =>
        pending.current === token && viewVisit() === visit && source.getConnection() === connection;
      function external(missing = false) {
        let fallback = missing;
        try {
          if (window.open(href, "_blank", "noopener,noreferrer")) return;
        } catch {
          fallback = true;
        }
        if (fallback)
          setNotice(
            <span role="alert">
              {missing ? "This commit is unavailable here. " : ""}
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
                className="text-accent underline"
              >
                Open on GitHub
              </a>
            </span>,
          );
      }
      const progress = (
        <span role="status">
          {link.kind === "commit"
            ? "Looking up commit…"
            : "Opening pull request #" + link.number + "…"}
        </span>
      );
      setNotice(progress);
      async function resolve() {
        if (!link) return;
        const reading = await git.getPullRequest(id);
        if (!current()) return;
        const repository = reading.ok && reading.value.repository;
        if (!repository || repositoryKey(repository) !== repositoryKey(link.repository))
          return external();
        if (link.kind === "pull") {
          showView({
            kind: "forge",
            machine,
            project,
            tab: "pullRequests",
            item: String(link.number),
            repository: repositoryKey(repository),
            answerUrl: href,
          });
          return;
        }
        const result = await git.commits(id, 0, undefined, link.lookup);
        if (!current()) return;
        const commit = result.ok && result.value.commits[0];
        if (!commit || !commit.id.startsWith(link.lookup)) return external(true);
        showView({ kind: "session", id }, () => showInChanges("", "commits", commit));
      }
      void resolve()
        .catch(() => {
          if (current()) external(link.kind === "commit");
        })
        .finally(() => {
          if (pending.current !== token) return;
          pending.current = null;
          cancelPending = undefined;
          setNotice((value) => (value === progress ? null : value));
        });
    },
    [source, git, machine, project, id],
  );
  return (
    <FollowAnswerLink.Provider value={follow}>
      {children}
      {notice && <div className="mx-auto py-1 text-small">{notice}</div>}
    </FollowAnswerLink.Provider>
  );
}
