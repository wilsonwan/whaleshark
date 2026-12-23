import { GitMerge, Play, SquareTerminal, Tag, UserRound, UserRoundPlus } from "lucide-react";
import { ProjectIcon } from "../projects";
import { displayTitle, useSessionReference, type Project } from "../sessions";
import type { ShownCard } from "../ui/hover-card";
import { HoverCard, HoverFact } from "../ui/HoverCard";
import { Revealed } from "../ui/Revealed";
import type { Row } from "./navigation";
import { RowIcon } from "./Rows";
import { rowFacts, rowMarks, stateWords, waitingWords } from "./row-words";

const maxSessions = 3;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function SessionFact({ id }: { id: string }) {
  const { state } = useSessionReference(id);
  const session = state?.sessions.find((candidate) => candidate.id === id);
  return (
    <HoverFact icon={<SquareTerminal aria-hidden />}>
      {session ? (
        <Revealed controls text={displayTitle(session.title)} />
      ) : (
        <span className="text-muted">Session not available here</span>
      )}
    </HoverFact>
  );
}

/** Everything a list has read about a row, beside it. */
export function RowCard({
  shown,
  row,
  project,
  asked,
  onStay,
  onLeave,
}: {
  shown: ShownCard;
  row: Row;
  project: Project;
  asked: boolean;
  onStay: () => void;
  onLeave: () => void;
}) {
  const { by, people, labels, run } = rowFacts(row);
  const sessions = "sessions" in row ? row.sessions : [];
  return (
    <HoverCard shown={shown} onStay={onStay} onLeave={onLeave}>
      <span className="text-ui font-semibold wrap-anywhere">
        <Revealed controls text={row.title} />
      </span>
      <HoverFact icon={<RowIcon row={row} asked={asked} />}>
        {capital(stateWords(row, asked))}
      </HoverFact>
      {rowMarks(row, asked).map(({ Icon, words, color }) => (
        <HoverFact key={words} icon={<Icon aria-hidden className={color} />}>
          {capital(words)}
        </HoverFact>
      ))}
      {waitingWords(row, asked).map((words) => (
        <HoverFact key={words} icon={<GitMerge aria-hidden />}>
          {capital(words)}
        </HoverFact>
      ))}
      <HoverFact
        icon={<ProjectIcon project={project.id} name={project.name} size="size-3.5" quiet awake />}
      >
        <Revealed controls text={project.name} />
      </HoverFact>
      {run && (
        <HoverFact icon={<Play aria-hidden />}>
          <Revealed controls text={run} />
        </HoverFact>
      )}
      <HoverFact icon={<UserRound aria-hidden />}>
        <Revealed controls text={by} />
      </HoverFact>
      {people && (
        <HoverFact icon={<UserRoundPlus aria-hidden />}>
          <Revealed controls text={people} />
        </HoverFact>
      )}
      {labels && (
        <HoverFact icon={<Tag aria-hidden />}>
          <Revealed controls text={labels} />
        </HoverFact>
      )}
      {sessions.length > 0 && (
        <span className="mt-1 flex flex-col gap-1.5 border-t border-line pt-2">
          {sessions.slice(0, maxSessions).map((id) => (
            <SessionFact key={id} id={id} />
          ))}
          {sessions.length > maxSessions && (
            <span className="pl-6 text-muted">and {sessions.length - maxSessions} more</span>
          )}
        </span>
      )}
    </HoverCard>
  );
}
