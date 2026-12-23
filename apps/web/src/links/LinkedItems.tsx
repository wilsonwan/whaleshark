import { ArrowLeft, Link2 } from "lucide-react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { MainPullRequest } from "../git/MainPullRequest";
import { useSource, type Session } from "../sessions";
import { Button } from "../ui/Button";
import { choiceOf, setChoice, subscribeChoices, type Choice } from "./choices";
import { LinkDetail } from "./LinkDetail";
import { LinksList } from "./LinksList";
import { useLinks } from "./use-links";
import { counted, linkKey, type LinkCounts } from "./words";

function Bar({
  label,
  back = false,
  focus = false,
  onClick,
}: {
  label: string;
  back?: boolean;
  focus?: boolean;
  onClick: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [takesFocus] = useState(focus);
  useLayoutEffect(() => {
    if (takesFocus) button.current?.focus();
  }, [takesFocus]);
  return (
    <div className="flex px-3 pt-2">
      <Button ref={button} icon={back ? <ArrowLeft /> : <Link2 />} onClick={onClick}>
        {label}
      </Button>
    </div>
  );
}

function listLabel({ pulls, issues }: LinkCounts) {
  if (issues) return counted(issues, "issue");
  return pulls ? "Link another" : "Link a pull request or issue";
}

/** The tab for a session whose server keeps several pull requests and issues. */
export function LinkedItems({
  session,
  counts,
  branch,
}: {
  session: Session;
  counts: LinkCounts;
  branch?: string;
}) {
  const state = useLinks(session);
  const source = useSource();
  const choice = useSyncExternalStore(subscribeChoices, () => choiceOf(source, session));
  const [staysOnList, setStaysOnList] = useState(false);
  const moved = useRef(false);
  const choose = (next: Choice) => {
    moved.current = true;
    setStaysOnList(false);
    setChoice(source, session, next);
  };
  const stayOnList = () => {
    moved.current = false;
    setStaysOnList(true);
    setChoice(source, session, "opening");
  };
  const several = counts.pulls > 1;
  const link =
    choice !== "opening" && "key" in choice
      ? state.links?.pulls.find((pull) => linkKey("pullRequest", pull) === choice.key)
      : undefined;
  if (link)
    return (
      <MainPullRequest
        session={session}
        branch={branch}
        top={
          <Bar
            key="back"
            back
            focus={moved.current}
            label="All pull requests and issues"
            onClick={() => choose({ list: true, from: linkKey("pullRequest", link) })}
          />
        }
        content={(git) => (
          <LinkDetail
            key={linkKey("pullRequest", link)}
            session={session}
            link={link}
            links={state}
            git={git}
          />
        )}
      />
    );
  const listed: Extract<Choice, { list: true }> | null =
    choice === "opening" ? (staysOnList ? { list: true } : null) : "list" in choice ? choice : null;
  if (!several && !listed)
    return (
      <MainPullRequest
        session={session}
        branch={branch}
        top={
          <Bar
            key="list"
            focus={moved.current}
            label={listLabel(counts)}
            onClick={() => choose({ list: true })}
          />
        }
      />
    );
  return (
    <MainPullRequest
      session={session}
      branch={branch}
      publishes
      top={
        several ? null : (
          <Bar
            key="only"
            back
            focus={moved.current}
            label={counts.pulls ? "Back to the pull request" : "Back"}
            onClick={() => choose("opening")}
          />
        )
      }
      content={(git) => (
        <LinksList
          session={session}
          state={state}
          home={git.snapshot.reading?.repository ?? null}
          focused={several ? listed?.from : undefined}
          onOpen={(key) => choose({ key })}
          onUnlink={stayOnList}
        />
      )}
    />
  );
}
