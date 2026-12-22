import type { LinkedPullRequest, SessionPullLink } from "@whaleshark/protocol";
import { useEffect, useRef, useState } from "react";
import { repositoryKey } from "../forge/navigation";
import { SessionPull } from "../forge/SessionPull";
import type { GitScene } from "../git/MainPullRequest";
import { PullRequestSummary, PullUpdates } from "../git/PullRequestSection";
import { ok } from "../sessions/project-actions";
import type { Session } from "../sessions/model";
import { Revealed } from "../ui/Revealed";
import type { LinksState } from "./use-links";
import { sameRepository } from "./words";

function withoutItems(link: SessionPullLink): LinkedPullRequest {
  const { number, state, url, title, head, base, checks, linkedBy, checkedAt } = link;
  return {
    number,
    state,
    url,
    title,
    head,
    base,
    linkedBy,
    checkedAt,
    headCommit: "",
    checks: { ...checks, items: [], truncated: false },
  };
}

/** One of a session's pull requests, as the tab shows the only one. */
export function LinkDetail({
  session,
  link,
  links,
  git,
}: {
  session: Session;
  link: SessionPullLink;
  links: LinksState;
  git: GitScene;
}) {
  const { get, connected, refresh, reload } = links;
  const { repository, number, checkedAt } = link;
  const [full, setFull] = useState<LinkedPullRequest>();
  const [failure, setFailure] = useState<string>();
  const [inForge, setInForge] = useState(false);
  const shown = useRef(true);
  const identity = useRef({}).current;
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const place = useRef(repository).current;
  useEffect(() => {
    if (!connected) return;
    let current = true;
    void get({ repository: place, number }).then((outcome) => {
      if (!current) return;
      setFailure(outcome.ok ? undefined : outcome.failure.message);
      if (outcome.ok) setFull(outcome.value.pullRequest);
    });
    return () => {
      current = false;
    };
  }, [connected, get, place, number, checkedAt]);
  const home = git.snapshot.reading?.repository;
  const reachable = !home || sameRepository(repository, home);
  const force = () => void refresh(true);
  const updates = (
    <PullUpdates
      link={link}
      store={git.store}
      repository={git.repository}
      moment={git.moment}
      session={session}
      own={reachable}
      target={{
        repository: { ...repository, forge: "github" },
        link,
        number,
        state: link.state,
        identity,
        offline: !connected,
        current: () => shown.current,
        verify: async () => {
          const outcome = await get({ repository, number });
          if (!outcome.ok) return outcome;
          const { state } = outcome.value.pullRequest;
          return ok(state === "open" || state === "draft");
        },
        refresh: force,
        changed: () => void reload(),
      }}
    />
  );
  return (
    <>
      {!inForge && (
        <section
          aria-label="Pull request"
          className="mx-3 mt-1 flex flex-col items-start gap-1.5 rounded-lg bg-surface px-2 py-2 text-small wrap-anywhere"
        >
          <PullRequestSummary
            link={full ? { ...full, ...freshFields(link) } : withoutItems(link)}
            session={session}
            moment={{ connected, running: git.moment.running }}
            repository={reachable ? repository : null}
            updates={updates}
            onRefresh={force}
          />
          {failure && (
            <p role="alert" className="text-error">
              <Revealed controls text={failure} />
            </p>
          )}
        </section>
      )}
      {reachable && (
        <SessionPull
          session={session}
          link={{
            number,
            url: link.url,
            repository: repositoryKey(repository),
            linked: () => shown.current,
          }}
          onShown={setInForge}
          onRefresh={force}
          extras={updates}
        />
      )}
    </>
  );
}

function freshFields({ state, title, head, base }: SessionPullLink) {
  return { state, title, head, base };
}
