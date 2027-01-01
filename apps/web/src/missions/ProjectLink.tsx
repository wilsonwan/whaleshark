import { createContext, type ReactNode, useContext, useState } from "react";
import type { ProjectLinkProps } from "../markdown";
import { openMission, type SessionSource, SourceProvider } from "../sessions";
import { plainText } from "../git";
import { FoundName } from "../ui/FoundName";
import { MissionIcon } from "./Icon";
import { useKnownProject } from "./use";

/** What knows the projects of every computer. A conversation itself knows only those of its own. */
const EveryComputer = createContext<SessionSource | null>(null);

export function ProjectLinks({ source, children }: { source: SessionSource; children: ReactNode }) {
  return <EveryComputer.Provider value={source}>{children}</EveryComputer.Provider>;
}

/** Words that open a project, wherever it is. */
export function ProjectLink(props: ProjectLinkProps) {
  const source = useContext(EveryComputer);
  if (!source) return props.children;
  return (
    <SourceProvider source={source}>
      <Leading {...props} />
    </SourceProvider>
  );
}

function Leading({ id, isBare, addressLength, children }: ProjectLinkProps) {
  const project = useKnownProject(id);
  const [missed, setMissed] = useState(0);
  if (project && missed) setMissed(0);
  const { title, icon = "", color } = project?.row.data ?? {};
  return (
    <>
      <button
        type="button"
        data-reading-length={addressLength}
        title={title === undefined ? undefined : `Open the project “${plainText(title)}”`}
        onClick={() =>
          project ? openMission(project.machine, id) : setMissed((count) => count + 1)
        }
        className="inline cursor-pointer text-left text-accent underline decoration-accent/40 underline-offset-2 select-text wrap-anywhere hover:decoration-accent"
      >
        {project && (
          <span className="mr-1 inline-block align-[-0.15em]">
            <MissionIcon icon={icon} {...(color && { color })} className="size-[1em]" />
          </span>
        )}
        {isBare && title !== undefined ? <FoundName text={title} /> : children}
      </button>
      {missed > 0 && (
        <span
          key={missed}
          role="alert"
          data-reading-length={0}
          className="ml-1 text-small text-muted"
        >
          (This project is not on a computer that this app reaches now)
        </span>
      )}
    </>
  );
}
