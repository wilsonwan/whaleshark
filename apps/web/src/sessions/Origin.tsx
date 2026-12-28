import { maxProjectNameLength, readAwaySession } from "@whaleshark/protocol";
import { createContext, useContext } from "react";
import { plainText } from "../git/paths";
import { Button } from "@base-ui/react/button";
import { sessionOn } from "./across";
import { projectName, useSessionReference, type SourceState } from "./data";
import type { Session } from "./model";
import { openSession } from "./open";
import { displayTitle } from "./title";

export const ConversationProject = createContext<string | undefined>(undefined);

const directories = new WeakMap<SourceState, Map<string, Session>>();

function sessionIn(state: SourceState, id: string) {
  let directory = directories.get(state);
  if (!directory) {
    directory = new Map(state.sessions.map((session) => [session.id, session]));
    directories.set(state, directory);
  }
  return directory.get(id);
}

/** A session that the server knows only as one of another computer. */
const awayFrom = (id: string) =>
  readAwaySession(id) ?? readAwaySession(id.slice(id.indexOf("/") + 1));

interface Origin {
  name: string;
  open?: () => void;
}

export function useOrigin(id: string | null | undefined, project?: string): Origin | null {
  const conversation = useContext(ConversationProject);
  const { source, state } = useSessionReference(id);
  if (!id) return null;
  const away = awayFrom(id);
  const session = away ? sessionOn(state, away).session : state && sessionIn(state, id);
  if (!session || !source)
    return { name: away ? "a session on another computer" : "another session" };
  let name = plainText(displayTitle(session.title));
  if (session.project !== (project ?? conversation)) {
    const characters = Array.from(projectName(state, session.project));
    name += ` (${plainText(characters.slice(0, maxProjectNameLength).join(""))})`;
  }
  return { name, open: () => openSession(source, session) };
}

export function OriginLine({ label, origin }: { label: string; origin: Origin }) {
  return (
    <span className="flex min-w-0 items-center gap-1 text-small text-muted">
      <span className="shrink-0">{label} </span>
      {origin.open ? (
        <Button
          aria-label={`Open session ${origin.name}`}
          onClick={origin.open}
          className="min-h-6 min-w-0 truncate rounded-mark font-medium text-primary hover:underline"
        >
          <bdi>{origin.name}</bdi>
        </Button>
      ) : (
        origin.name
      )}
    </span>
  );
}
